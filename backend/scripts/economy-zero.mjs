import 'dotenv/config';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

// Launch-day reset: erase the economy, keep the people.
//
// Everything money is destroyed — the ledger, every balance, every hand ever
// played, every membership term. Every account survives untouched: username,
// password, 2FA, admin flag, bans, notes. The morning after, players log in
// to a club whose books provably start at zero.
//
// This is not a repair tool. Drifted wallets want repair-balances, which fixes
// the books without erasing anyone's history. This script exists for exactly
// one moment: drawing the line between test money and real money.
//
// Guards, in the order they bite:
//   1. Dry run by default — prints what would burn, touches nothing.
//   2. --erase must be followed by the database's own name. Nothing shorter
//      fires, so no habit of typing "--fix" or "--yes" can reach it.
//   3. Refuses while the server is listening.
//   4. Takes its own pg_dump first and refuses to proceed if that fails, so
//      the state it destroys is always one file away from coming back.

const argv = process.argv.slice(2);
const eraseAt = argv.indexOf('--erase');
const ERASE = eraseAt !== -1;
const NAMED = ERASE ? argv[eraseAt + 1] : null;
const dirAt = argv.indexOf('--backup-dir');

const PORT = Number(process.env.PORT || 4000);
const dbName = decodeURIComponent(
  new URL(process.env.DATABASE_URL).pathname.replace(/^\//, '')
);
const BACKUP_DIR =
  dirAt !== -1
    ? argv[dirAt + 1]
    : existsSync('C:\\poker-backups')
      ? 'C:\\poker-backups'
      : process.cwd();

async function serverIsUp() {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(true));
    probe.once('listening', () => probe.close(() => resolve(false)));
    probe.listen(PORT, '127.0.0.1');
  });
}

function dumpDatabase() {
  const known = 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_dump.exe';
  const pgDump = existsSync(known) ? known : 'pg_dump';
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const file = join(BACKUP_DIR, `pre-zero-${dbName}-${stamp}.sql`);
  const res = spawnSync(pgDump, [process.env.DATABASE_URL, '-f', file], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (res.status !== 0 || !existsSync(file) || statSync(file).size === 0) {
    return null;
  }
  return file;
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  if (await serverIsUp()) {
    console.error(
      `The server is still listening on ${PORT}. Stop it first (nssm stop NoRakeClub) —\n` +
        'erasing the economy under a live game would burn chips that are on the felt.'
    );
    process.exitCode = 1;
  } else {
    const { rows } = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM users)                                  AS accounts,
        (SELECT count(*)::int FROM token_transactions)                     AS ledger_rows,
        (SELECT coalesce(sum(token_balance), 0) FROM users)                AS balances,
        (SELECT count(*)::int FROM hands)                                  AS hands,
        (SELECT count(*)::int FROM table_seats)                            AS seats,
        (SELECT count(*)::int FROM users WHERE member_until > now())       AS members,
        (SELECT halted_at FROM system_state WHERE id)                      AS halted_at`);
    const s = rows[0];

    console.log(`Database: ${dbName}`);
    console.log(`  ${s.accounts} account(s)                      KEPT (logins, passwords, 2FA, notes)`);
    console.log(`  ${s.ledger_rows} ledger row(s)                ERASED`);
    console.log(`  ${s.balances} tokens across all balances      ZEROED`);
    console.log(`  ${s.hands} hand(s) of history and stats       ERASED`);
    console.log(`  ${s.seats} seat(s) holding chips              ERASED`);
    console.log(`  ${s.members} active membership(s)             ENDED`);
    if (s.halted_at) {
      console.log(`  halt from ${s.halted_at.toISOString()}      LIFTED (empty books balance by construction)`);
    }
    console.log('');

    if (!ERASE) {
      console.log(`Dry run. Nothing was touched.`);
      console.log(`To erase for real: node scripts/economy-zero.mjs --erase ${dbName}`);
    } else if (NAMED !== dbName) {
      console.error(
        `--erase must name the database it is about to empty: --erase ${dbName}\n` +
          `Got ${NAMED ? `"${NAMED}"` : 'nothing'}. Refusing.`
      );
      process.exitCode = 1;
    } else {
      const backup = dumpDatabase();
      if (!backup) {
        console.error('The pre-erase backup failed, so nothing was erased.');
        process.exitCode = 1;
      } else {
        console.log(`Pre-erase backup: ${backup}`);
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`DELETE FROM hand_players`);
          await client.query(`DELETE FROM hands`);
          await client.query(`DELETE FROM table_seats`);
          await client.query(`DELETE FROM token_transactions`);
          await client.query(`UPDATE users SET token_balance = 0, member_until = NULL`);
          await client.query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);

          // The books must now balance by inspection: no ledger, no chips,
          // every wallet zero, and exactly as many people as before.
          const { rows: after } = await client.query(`
            SELECT
              (SELECT count(*)::int FROM users)                   AS accounts,
              (SELECT count(*)::int FROM token_transactions)      AS ledger_rows,
              (SELECT coalesce(sum(token_balance), 0) FROM users) AS balances,
              (SELECT count(*)::int FROM hands)                   AS hands,
              (SELECT count(*)::int FROM table_seats)             AS seats`);
          const a = after[0];
          if (
            a.accounts !== s.accounts ||
            a.ledger_rows !== 0 ||
            Number(a.balances) !== 0 ||
            a.hands !== 0 ||
            a.seats !== 0
          ) {
            throw new Error(`post-erase state is not clean: ${JSON.stringify(a)}`);
          }
          await client.query('COMMIT');
          console.log(`Economy erased. ${a.accounts} account(s) kept, books at zero.`);
          console.log('Start the server again (nssm start NoRakeClub).');
        } catch (err) {
          await client.query('ROLLBACK');
          console.error('Erase rolled back, nothing changed:', err.message);
          process.exitCode = 1;
        } finally {
          client.release();
        }
      }
    }
  }
} finally {
  await pool.end();
}
