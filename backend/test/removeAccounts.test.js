import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestDb, createUser } from './helpers/testDb.js';

const run = promisify(execFile);

process.env.JWT_SECRET ??= 'test-secret';

// A port nothing in dev or CI listens on, so the server-up probe stays ours.
const PORT = '4978';
const DB = 'poker_test_remove_accounts';

let pool;

before(async () => {
  pool = await setupTestDb(DB);
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE hand_players, hands, token_transactions, table_seats, tables,
              player_notes, password_resets, invite_codes, users
     RESTART IDENTITY CASCADE`
  );
});

// Somewhere disposable for the safety dump. Without this the script defaults
// to C:\poker-backups and the suite quietly files test dumps among the real
// club's backups — which is exactly what it did before this argument existed.
const BACKUPS = mkdtempSync(join(tmpdir(), 'remove-accounts-'));

function removeScript(args = []) {
  return run(process.execPath, ['scripts/remove-accounts.mjs', ...args, '--backup-dir', BACKUPS], {
    env: { ...process.env, PORT },
  }).catch((err) => err); // refusals exit non-zero, which execFile reports as an error
}

const usernames = async () =>
  (await pool.query(`SELECT username FROM users ORDER BY username`)).rows.map((r) => r.username);

// Someone who signed up, was invited, left a note, asked for a password reset
// and made a room — every leftover a departing account can have, and none of
// the money history that would block their removal.
async function seedLeaver(name, host) {
  const id = await createUser(pool, name, '0.00');
  await pool.query(`INSERT INTO invite_codes (code, created_by, used_by) VALUES ($1, $2, $3)`, [
    `CODE${name.toUpperCase()}`,
    host,
    id,
  ]);
  await pool.query(`INSERT INTO player_notes (owner_id, subject_id, note) VALUES ($1, $2, 'plays too many hands')`, [
    host,
    id,
  ]);
  await pool.query(
    `INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, 'hash', now() + interval '1 day')`,
    [id]
  );
  await pool.query(
    `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in, created_by)
     VALUES ($1, 5, 10, 500, 2000, $2)`,
    [`${name}'s room`, id]
  );
  return id;
}

test('the default run is a dry run that removes nobody', async () => {
  const host = await createUser(pool, 'ra_host', '0.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [host]);
  await seedLeaver('ra_gone', host);

  const out = await removeScript(['ra_gone']);
  assert.equal(out.code ?? 0, 0, String(out.stderr));
  assert.match(String(out.stdout), /Dry run\. Nothing was touched\./);
  assert.deepEqual(await usernames(), ['ra_gone', 'ra_host'], 'the dry run removed somebody');
});

test('an admin is never removed', async () => {
  const host = await createUser(pool, 'ra_host', '0.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [host]);

  const out = await removeScript(['--remove', DB, 'ra_host']);
  assert.notEqual(out.code ?? 0, 0, 'removing an admin should have refused');
  assert.match(String(out.stdout) + String(out.stderr), /is an admin/);
  assert.deepEqual(await usernames(), ['ra_host']);
});

// The guard that matters most: an account with ledger rows or hands is a
// record of real play, and deleting it would tear a hole in the history the
// club exists to be able to prove.
test('an account still carrying money history is refused', async () => {
  const host = await createUser(pool, 'ra_host', '0.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [host]);
  const played = await createUser(pool, 'ra_played', '0.00');
  await pool.query(
    `INSERT INTO token_transactions (user_id, amount, type) VALUES ($1, 25.00, 'admin')`,
    [played]
  );

  const out = await removeScript(['--remove', DB, 'ra_played']);
  assert.notEqual(out.code ?? 0, 0, 'an account with a ledger row should have refused');
  assert.match(String(out.stdout) + String(out.stderr), /still carries money history/);
  assert.deepEqual(await usernames(), ['ra_host', 'ra_played']);
});

test('a misspelled username refuses rather than removing the rest', async () => {
  const host = await createUser(pool, 'ra_host', '0.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [host]);
  await seedLeaver('ra_gone', host);

  const out = await removeScript(['--remove', DB, 'ra_gone', 'ra_nosuchperson']);
  assert.notEqual(out.code ?? 0, 0, 'a bad name should have refused the whole run');
  assert.match(String(out.stdout) + String(out.stderr), /does not exist/);
  assert.deepEqual(await usernames(), ['ra_gone', 'ra_host'], 'nobody should have gone');
});

test('--remove without the exact database name refuses', async () => {
  const host = await createUser(pool, 'ra_host', '0.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [host]);
  await seedLeaver('ra_gone', host);

  const out = await removeScript(['--remove', 'some_other_db', 'ra_gone']);
  assert.notEqual(out.code ?? 0, 0);
  assert.match(String(out.stdout) + String(out.stderr), /must name the database/);
  assert.deepEqual(await usernames(), ['ra_gone', 'ra_host']);
});

test('a clean account goes, taking its leftovers and leaving its room standing', async () => {
  const host = await createUser(pool, 'ra_host', '0.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [host]);
  await seedLeaver('ra_gone', host);
  await seedLeaver('ra_alsogone', host);
  await createUser(pool, 'ra_stays', '0.00');

  const out = await removeScript(['--remove', DB, 'ra_gone', 'ra_alsogone']);
  assert.equal(out.code ?? 0, 0, String(out.stderr));
  assert.match(String(out.stdout), /Removed 2/);
  assert.deepEqual(await usernames(), ['ra_host', 'ra_stays']);

  // Every table that pointed at them is clean, and nothing dangles.
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM player_notes n
         LEFT JOIN users u ON u.id IN (n.owner_id, n.subject_id) WHERE u.id IS NULL)      AS notes,
      (SELECT count(*)::int FROM password_resets p
         LEFT JOIN users u ON u.id = p.user_id WHERE u.id IS NULL)                        AS resets,
      (SELECT count(*)::int FROM invite_codes i
         LEFT JOIN users u ON u.id = i.created_by
        WHERE i.created_by IS NOT NULL AND u.id IS NULL)                                  AS invites,
      (SELECT count(*)::int FROM tables t
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.created_by IS NOT NULL AND u.id IS NULL)                                  AS orphan_rooms,
      (SELECT count(*)::int FROM tables)                                                  AS rooms,
      (SELECT count(*)::int FROM tables WHERE created_by IS NULL)                         AS ownerless`);
  const r = rows[0];
  assert.equal(r.notes, 0, 'a note outlived its player');
  assert.equal(r.resets, 0, 'a password reset outlived its player');
  assert.equal(r.invites, 0, 'an invite outlived its creator');
  assert.equal(r.orphan_rooms, 0, 'a room still points at a deleted account');
  assert.equal(r.rooms, 2, 'the rooms themselves should survive their creator');
  assert.equal(r.ownerless, 2, 'and be left ownerless rather than deleted');

  // The safety dump exists, and it landed where it was told to.
  const dumps = readdirSync(BACKUPS).filter((f) => f.startsWith('pre-remove-'));
  assert.equal(dumps.length, 1, `expected one dump in the temp dir, saw ${dumps.length}`);
  assert.ok(statSync(join(BACKUPS, dumps[0])).size > 0, 'the safety dump is empty');
});
