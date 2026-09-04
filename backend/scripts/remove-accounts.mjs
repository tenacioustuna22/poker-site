import 'dotenv/config';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

// Retire accounts that are not coming back — the test and early sign-ups that
// otherwise clutter the admin roster forever.
//
// There is no delete in the admin panel on purpose: nine tables reference
// users and none of them cascade, so removing somebody is a considered act,
// not a button. This does it carefully.
//
// It refuses to touch an account that still holds money history. That is the
// guard that matters: an account with ledger rows, hands, or chips on a table
// is a record of real play, and deleting it would tear a hole in exactly the
// history the club is supposed to be able to prove. Run this AFTER
// economy-zero, when those are gone by design.
//
// Guards, in the order they bite:
//   1. Dry run by default — prints what would go, touches nothing.
//   2. --remove must be followed by the database's own name.
//   3. Refuses while the server is listening.
//   4. Refuses to remove an admin, ever.
//   5. Refuses any account still carrying ledger rows, hands, or a seat.
//   6. Takes its own pg_dump first and stops if that fails.
//   7. One transaction: every account goes, or none does.

const argv = process.argv.slice(2);
const at = argv.indexOf('--remove');
const REMOVE = at !== -1;
const NAMED = REMOVE ? argv[at + 1] : null;
const dirAt = argv.indexOf('--backup-dir');
// Walk the arguments rather than filtering them: --backup-dir's path does not
// start with -- and would otherwise be read as somebody's username, refusing
// the run over a name that was never a name.
const names = [];
{
  const rest = REMOVE ? argv.slice(at + 2) : argv;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--backup-dir') { i++; continue; }
    if (rest[i].startsWith('--')) continue;
    names.push(rest[i]);
  }
}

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
  const file = join(BACKUP_DIR, `pre-remove-${dbName}-${stamp}.sql`);
  const res = spawnSync(pgDump, [process.env.DATABASE_URL, '-f', file], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (res.status !== 0 || !existsSync(file) || statSync(file).size === 0) return null;
  return file;
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

try {
  if (names.length === 0) {
    console.error('Name the accounts to remove, e.g.:');
    console.error(`  node scripts/remove-accounts.mjs alice bob            # dry run`);
    console.error(`  (--backup-dir <path> sends the safety dump elsewhere)`);
    console.error(`  node scripts/remove-accounts.mjs --remove ${dbName} alice bob`);
    process.exitCode = 1;
  } else if (await serverIsUp()) {
    console.error(
      `The server is still listening on ${PORT}. Stop it first (nssm stop NoRakeClub) —\n` +
        'removing an account under a live session would strand whoever is using it.'
    );
    process.exitCode = 1;
  } else {
    const { rows } = await pool.query(
      `SELECT u.id, u.username, u.is_admin,
              (SELECT count(*)::int FROM token_transactions t WHERE t.user_id = u.id) AS ledger,
              (SELECT count(*)::int FROM hand_players h WHERE h.user_id = u.id)       AS hands,
              (SELECT count(*)::int FROM table_seats s WHERE s.user_id = u.id)        AS seats,
              (SELECT count(*)::int FROM player_notes n
                 WHERE n.owner_id = u.id OR n.subject_id = u.id)                      AS notes,
              (SELECT count(*)::int FROM invite_codes i
                 WHERE i.used_by = u.id OR i.created_by = u.id)                       AS invites,
              (SELECT count(*)::int FROM password_resets p WHERE p.user_id = u.id)    AS resets,
              (SELECT count(*)::int FROM tables tb WHERE tb.created_by = u.id)        AS rooms
         FROM users u
        WHERE u.username = ANY($1::text[])
        ORDER BY u.username`,
      [names]
    );

    const found = rows.map((r) => r.username);
    const missing = names.filter((n) => !found.includes(n));
    const admins = rows.filter((r) => r.is_admin);
    const moneyed = rows.filter((r) => r.ledger > 0 || r.hands > 0 || r.seats > 0);

    console.log(`Database: ${dbName}\n`);
    for (const r of rows) {
      const blockers = [];
      if (r.ledger) blockers.push(`${r.ledger} ledger row(s)`);
      if (r.hands) blockers.push(`${r.hands} hand(s)`);
      if (r.seats) blockers.push(`${r.seats} seat(s)`);
      const tidy = [];
      if (r.notes) tidy.push(`${r.notes} note(s)`);
      if (r.invites) tidy.push(`${r.invites} invite(s)`);
      if (r.resets) tidy.push(`${r.resets} reset(s)`);
      if (r.rooms) tidy.push(`${r.rooms} room(s) disowned`);
      const state = r.is_admin
        ? 'ADMIN — REFUSED'
        : blockers.length
          ? `HAS HISTORY — REFUSED (${blockers.join(', ')})`
          : 'REMOVED';
      console.log(`  ${r.username.padEnd(18)} ${state}${tidy.length ? `   [${tidy.join(', ')}]` : ''}`);
    }
    for (const n of missing) console.log(`  ${n.padEnd(18)} NO SUCH ACCOUNT`);
    console.log('');

    if (admins.length) {
      console.error(`Refusing: ${admins.map((a) => a.username).join(', ')} is an admin.`);
      process.exitCode = 1;
    } else if (moneyed.length) {
      console.error(
        `Refusing: ${moneyed.map((m) => m.username).join(', ')} still carries money history.\n` +
          'Run this after economy-zero, which clears the ledger, hands and seats by design.'
      );
      process.exitCode = 1;
    } else if (missing.length) {
      console.error(`Refusing: ${missing.join(', ')} does not exist. Check the spelling.`);
      process.exitCode = 1;
    } else if (!REMOVE) {
      console.log('Dry run. Nothing was touched.');
      console.log(`To remove for real: node scripts/remove-accounts.mjs --remove ${dbName} ${names.join(' ')}`);
    } else if (NAMED !== dbName) {
      console.error(
        `--remove must name the database it is about to change: --remove ${dbName}\n` +
          `Got ${NAMED ? `"${NAMED}"` : 'nothing'}. Refusing.`
      );
      process.exitCode = 1;
    } else {
      const backup = dumpDatabase();
      if (!backup) {
        console.error('Could not take a backup first. Refusing to remove anything.');
        process.exitCode = 1;
      } else {
        console.log(`Backed up to ${backup}`);
        const ids = rows.map((r) => r.id);
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          // The room outlives its creator: a table nobody owns is still a
          // table, and closing it is a separate decision from retiring a
          // person. created_by is nullable exactly for this.
          await client.query(`UPDATE tables SET created_by = NULL WHERE created_by = ANY($1::int[])`, [ids]);
          await client.query(
            `DELETE FROM player_notes WHERE owner_id = ANY($1::int[]) OR subject_id = ANY($1::int[])`,
            [ids]
          );
          await client.query(`DELETE FROM password_resets WHERE user_id = ANY($1::int[])`, [ids]);
          await client.query(
            `DELETE FROM invite_codes WHERE used_by = ANY($1::int[]) OR created_by = ANY($1::int[])`,
            [ids]
          );
          const gone = await client.query(`DELETE FROM users WHERE id = ANY($1::int[]) RETURNING username`, [ids]);
          await client.query('COMMIT');
          console.log(`\nRemoved ${gone.rowCount}: ${gone.rows.map((r) => r.username).join(', ')}`);
          const left = await pool.query(`SELECT count(*)::int AS n FROM users`);
          console.log(`${left.rows[0].n} account(s) remain.`);
        } catch (err) {
          await client.query('ROLLBACK');
          console.error(`\nRolled back, nothing removed: ${err.message}`);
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
