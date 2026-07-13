import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let admin;
let auth;

before(async () => {
  pool = await setupTestDb('poker_test_ban');
  admin = await import('../src/services/admin.js');
  auth = await import('../src/services/auth.js');
});

after(async () => {
  await pool.end();
});

const versionOf = async (id) =>
  (await pool.query(`SELECT token_version FROM users WHERE id = $1`, [id])).rows[0].token_version;

test('a ban ends every live session at once', async () => {
  const id = await createUser(pool, 'mal', '40.00');
  const before = await versionOf(id);
  const token = auth.signToken({ id, username: 'mal', token_version: before });

  await auth.assertTokenCurrent(auth.decodeToken(token));

  await admin.setBanned(id, true);

  assert.equal(await versionOf(id), before + 1, 'token_version is bumped');
  await assert.rejects(
    auth.assertTokenCurrent(auth.decodeToken(token)),
    /Session revoked/,
    'the token they were holding stops verifying'
  );
});

// The one check that has to hold everywhere: HTTP and the socket handshake both
// come through assertTokenCurrent, so a fresh token must not get a banned
// player back in either.
test('a banned player cannot use even a freshly signed token', async () => {
  const id = await createUser(pool, 'nyx', '40.00');
  await admin.setBanned(id, true);

  const fresh = auth.signToken({ id, username: 'nyx', token_version: await versionOf(id) });

  await assert.rejects(
    auth.assertTokenCurrent(auth.decodeToken(fresh)),
    /not active/,
    'the ban is checked, not just the token version'
  );
});

test('a ban does not touch the money', async () => {
  const id = await createUser(pool, 'ora', '123.45');

  await admin.setBanned(id, true);

  assert.equal(await getBalance(pool, id), '123.45', 'their tokens are still owed to them');
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM token_transactions WHERE user_id = $1`,
    [id]
  );
  assert.equal(rows[0].n, 0, 'and nothing moved through the ledger');
});

test('unbanning lets them back in', async () => {
  const id = await createUser(pool, 'pax', '10.00');
  await admin.setBanned(id, true);

  await admin.setBanned(id, false);

  const token = auth.signToken({ id, username: 'pax', token_version: await versionOf(id) });
  await auth.assertTokenCurrent(auth.decodeToken(token));
  assert.equal(await getBalance(pool, id), '10.00');
});

test('the host cannot be banned', async () => {
  const id = await createUser(pool, 'host', '10.00');
  await pool.query(`UPDATE users SET is_admin = true WHERE id = $1`, [id]);

  await assert.rejects(admin.setBanned(id, true), /host cannot be banned/);

  const token = auth.signToken({ id, username: 'host', token_version: await versionOf(id) });
  await auth.assertTokenCurrent(auth.decodeToken(token));
});

test('banning twice is idempotent and keeps the original timestamp', async () => {
  const id = await createUser(pool, 'quinn', '10.00');
  const first = (await admin.setBanned(id, true)).banned_at;

  const second = (await admin.setBanned(id, true)).banned_at;

  assert.deepEqual(second, first, 'the date they lost access does not drift');
});
