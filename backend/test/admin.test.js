import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let admin;
let auth;

before(async () => {
  pool = await setupTestDb('poker_test_admin');
  admin = await import('../src/services/admin.js');
  auth = await import('../src/services/auth.js');
});

after(async () => {
  await pool.end();
});

test('the first account on an empty database becomes the admin and a member', async () => {
  const { user } = await auth.registerUser('host', 'password-host', undefined);
  assert.equal(user.is_admin, true);
  assert.equal(user.is_member, true);
});

test('everyone after that needs a valid single-use invite', async () => {
  await assert.rejects(auth.registerUser('friend1', 'password-1', undefined), /invite code .* required/);
  await assert.rejects(auth.registerUser('friend1', 'password-1', 'WRONGCOD'), /invalid or already used/);

  const hostId = (await pool.query(`SELECT id FROM users WHERE username = 'host'`)).rows[0].id;
  const code = await admin.createInvite(hostId);
  const { user: friend } = await auth.registerUser('friend1', 'password-1', code.toLowerCase());
  assert.equal(friend.is_admin, false);
  assert.equal(friend.is_member, false);

  await assert.rejects(auth.registerUser('friend2', 'password-2', code), /invalid or already used/);

  const invites = await admin.listInvites();
  assert.equal(invites.find((i) => i.code === code).used_by, 'friend1');
});

test('a failed registration does not burn the invite', async () => {
  const hostId = (await pool.query(`SELECT id FROM users WHERE username = 'host'`)).rows[0].id;
  const code = await admin.createInvite(hostId);
  await assert.rejects(auth.registerUser('friend1', 'password-x', code), /.*/, 'duplicate username');
  const { user } = await auth.registerUser('friend2', 'password-2', code);
  assert.equal(user.username, 'friend2');
});

test('membership gate: only members may sit', async () => {
  const friendId = (await pool.query(`SELECT id FROM users WHERE username = 'friend1'`)).rows[0].id;
  await assert.rejects(admin.assertMember(friendId), /ask the host/);
  await admin.setMember(friendId, true);
  await admin.assertMember(friendId);
  await admin.setMember(friendId, false);
  await assert.rejects(admin.assertMember(friendId), /ask the host/);
});

test('balance adjustments go through the ledger and floor at zero', async () => {
  const friendId = (await pool.query(`SELECT id FROM users WHERE username = 'friend1'`)).rows[0].id;

  assert.equal(await admin.adjustBalance(friendId, 50, 'paid me $50 cash'), '50.00');
  assert.equal(await admin.adjustBalance(friendId, -20.5, null), '29.50');
  await assert.rejects(admin.adjustBalance(friendId, -100, ''), /below zero/);
  await assert.rejects(admin.adjustBalance(friendId, 0), /non-zero/);
  await assert.rejects(admin.adjustBalance(friendId, 'abc'), /non-zero/);
  assert.equal(await getBalance(pool, friendId), '29.50');

  const { rows } = await pool.query(
    `SELECT amount, note FROM token_transactions WHERE user_id = $1 AND type = 'admin' ORDER BY id`,
    [friendId]
  );
  assert.deepEqual(rows, [
    { amount: '50.00', note: 'paid me $50 cash' },
    { amount: '-20.50', note: null },
  ]);

  const adjustments = await admin.recentAdjustments();
  assert.equal(adjustments[0].username, 'friend1');
});

test('supply accounting: balances plus table chips equal admin grants', async () => {
  const s = await admin.supply();
  const { rows } = await pool.query(`SELECT coalesce(sum(token_balance),0) AS b FROM users`);
  assert.equal(Number(s.inBalances), Number(rows[0].b));
  assert.equal(Number(s.granted), 29.5);
});

test('admin gate requires the flag (and 2FA in production)', async () => {
  const friendId = (await pool.query(`SELECT id FROM users WHERE username = 'friend1'`)).rows[0].id;
  await assert.rejects(admin.assertAdmin(friendId), /Admin only/);
  const hostId = (await pool.query(`SELECT id FROM users WHERE username = 'host'`)).rows[0].id;
  await admin.assertAdmin(hostId);
});
