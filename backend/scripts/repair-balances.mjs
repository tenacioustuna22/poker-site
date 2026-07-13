import 'dotenv/config';
import { createServer } from 'node:http';
import pg from 'pg';

// Rebuilds every wallet from the ledger, and lifts a halt once the books agree.
//
// The ledger is append-only and is the only record of money moving, so a wallet
// is really just a cached sum of it. When the two disagree it is the cache that
// is wrong — which is why the fix is to recompute the balance, never to write a
// correcting transaction. A correcting row would move the ledger to meet the
// bad balance and quietly bless the error.
//
// This is also why a restore is almost never the answer: rolling the database
// back would void real hands that real people played. Recomputing costs nobody
// their pot.

const FIX = process.argv.includes('--fix');
const PORT = Number(process.env.PORT || 4000);

// Rewriting balances underneath a live table would race the hand it is settling.
async function serverIsUp() {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(true));
    probe.once('listening', () => probe.close(() => resolve(false)));
    probe.listen(PORT, '127.0.0.1');
  });
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  if (await serverIsUp()) {
    console.error(
      `The server is still listening on ${PORT}. Stop it first (nssm stop NoRakeClub) —\n` +
        'repairing balances under a live hand would race whatever it is settling.'
    );
    process.exitCode = 1;
  } else {
    const { rows: drift } = await pool.query(`
      SELECT u.id, u.username, u.token_balance AS stored,
             coalesce(sum(t.amount), 0) AS ledger,
             u.token_balance - coalesce(sum(t.amount), 0) AS diff
        FROM users u
        LEFT JOIN token_transactions t ON t.user_id = u.id
       GROUP BY u.id
      HAVING u.token_balance <> coalesce(sum(t.amount), 0)
       ORDER BY abs(u.token_balance - coalesce(sum(t.amount), 0)) DESC`);

    const { rows: halted } = await pool.query(
      `SELECT halted_at, reason FROM system_state WHERE id`
    );
    const isHalted = Boolean(halted[0]?.halted_at);

    if (isHalted) {
      console.log(`HALTED since ${halted[0].halted_at.toISOString()}`);
      console.log(`  reason: ${halted[0].reason}\n`);
    }

    if (drift.length === 0) {
      console.log('Every wallet already matches the ledger. Nothing to repair.');
    } else {
      console.log(`${drift.length} wallet(s) do not match the ledger:\n`);
      for (const r of drift) {
        const sign = Number(r.diff) > 0 ? '+' : '';
        console.log(
          `  ${r.username.padEnd(20)} stored ${String(r.stored).padStart(10)}  ` +
            `ledger ${String(r.ledger).padStart(10)}  off by ${sign}${r.diff}`
        );
      }
      console.log('');
    }

    // A wallet whose ledger sums below zero cannot be rebuilt from it: the
    // account holds money that never came through the ledger, so the ledger is
    // not a complete record of it and rebuilding would wipe the difference.
    // That is a bigger problem than drift, and it wants a human, not a script.
    const unbacked = drift.filter((r) => Number(r.ledger) < 0);
    if (unbacked.length > 0) {
      console.log(`${unbacked.length} wallet(s) cannot be rebuilt — their ledger sums below zero:`);
      for (const r of unbacked) {
        console.log(`  ${r.username.padEnd(20)} ledger ${r.ledger}`);
      }
      console.log(
        '\nThese hold tokens that never passed through the ledger, so it is not a\n' +
          'complete record of them and a rebuild would destroy the difference.\n' +
          'Refusing to touch anything. Work out where those tokens came from first.'
      );
      process.exitCode = 1;
    } else if (!FIX) {
      console.log('Dry run. Re-run with --fix to rebuild these wallets from the ledger.');
      if (isHalted) console.log('--fix will also lift the halt and let the club deal again.');
    } else {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const r of drift) {
          await client.query(`UPDATE users SET token_balance = $2 WHERE id = $1`, [r.id, r.ledger]);
        }
        // Only lift the halt once the books actually agree — clearing it while a
        // wallet is still adrift would put the club back on a broken ledger.
        const { rows: left } = await client.query(`
          SELECT count(*)::int AS n FROM (
            SELECT u.id FROM users u
            LEFT JOIN token_transactions t ON t.user_id = u.id
            GROUP BY u.id
            HAVING u.token_balance <> coalesce(sum(t.amount), 0)
          ) x`);
        if (left[0].n > 0) throw new Error(`${left[0].n} wallet(s) still adrift after the rebuild`);

        await client.query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);
        await client.query('COMMIT');
        console.log(`Rebuilt ${drift.length} wallet(s) from the ledger.`);
        console.log('Halt lifted. Start the server again (nssm start NoRakeClub).');
      } catch (err) {
        await client.query('ROLLBACK');
        console.error('Repair rolled back:', err.message);
        process.exitCode = 1;
      } finally {
        client.release();
      }
    }
  }
} finally {
  await pool.end();
}
