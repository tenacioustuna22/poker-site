import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let membership;
let admin;

before(async () => {
  pool = await setupTestDb('poker_test_membership');
  membership = await import('../src/services/membership.js');
  admin = await import('../src/services/admin.js');
});

after(async () => {
  await pool.end();
});

const expire = (id, ago = '1 hour') =>
  pool.query(`UPDATE users SET member_until = now() - interval '${ago}' WHERE id = $1`, [id]);

test('granting adds a month; the term running out closes the gate by itself', async () => {
  const id = await createUser(pool, 'mia', '20.00');
  await assert.rejects(admin.assertMember(id), /ask the host/);

  await admin.setMember(id, true);
  await admin.assertMember(id);
  const m = await membership.membershipOf(id);
  assert.equal(m.is_member, true);
  assert.ok(new Date(m.member_until) > new Date());

  await expire(id, '1 minute');
  await assert.rejects(admin.assertMember(id), /ask the host/, 'expiry needs no admin action');
});

test('auto-renew: 5 tokens buys the next month at expiry, through the ledger', async () => {
  const id = await createUser(pool, 'noah', '12.00');
  await admin.setMember(id, true);
  await membership.setAutorenew(id, true);
  await expire(id);

  const renewed = await membership.renewDue();
  assert.ok(renewed.includes(id));
  assert.equal(await getBalance(pool, id), '7.00');
  const m = await membership.membershipOf(id);
  assert.equal(m.is_member, true);

  const { rows } = await pool.query(
    `SELECT amount, type FROM token_transactions WHERE user_id = $1`,
    [id]
  );
  assert.deepEqual(rows, [{ amount: '-5.00', type: 'membership' }]);
});

test('no renewal without the opt-in, or without the balance to cover it', async () => {
  const broke = await createUser(pool, 'liv', '3.00');
  await admin.setMember(broke, true);
  await membership.setAutorenew(broke, true);
  await expire(broke);
  assert.ok(!(await membership.renewDue()).includes(broke), 'short balance stays lapsed');
  assert.equal(await getBalance(pool, broke), '3.00');

  const noOptIn = await createUser(pool, 'eli', '50.00');
  await admin.setMember(noOptIn, true);
  await expire(noOptIn);
  assert.ok(!(await membership.renewDue()).includes(noOptIn), 'never charged without consent');
  assert.equal(await getBalance(pool, noOptIn), '50.00');
});

test('opting in while lapsed settles the renewal immediately', async () => {
  const id = await createUser(pool, 'ava', '9.00');
  await admin.setMember(id, true);
  await expire(id);

  const m = await membership.setAutorenew(id, true);
  assert.equal(m.is_member, true);
  assert.equal(await getBalance(pool, id), '4.00');
});

test('revoking ends the term and shuts auto-renew off with it', async () => {
  const id = await createUser(pool, 'zed', '30.00');
  await admin.setMember(id, true);
  await membership.setAutorenew(id, true);

  await admin.setMember(id, false);
  const m = await membership.membershipOf(id);
  assert.equal(m.is_member, false);
  assert.equal(m.member_autorenew, false);
  assert.equal(m.member_until, null);
  assert.ok(!(await membership.renewDue()).includes(id), 'the sweep cannot undo the host');
  assert.equal(await getBalance(pool, id), '30.00');
});

test('seated players get a grace window after expiry before the sweep flags them', async () => {
  const id = await createUser(pool, 'kai', '20.00');
  const { rows } = await pool.query(
    `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in)
     VALUES ('Grace', 10, 20, 1000, 4000) RETURNING id`
  );
  const tableId = rows[0].id;
  await pool.query(
    `INSERT INTO table_seats (table_id, seat_idx, user_id, chips) VALUES ($1, 0, $2, 1000)`,
    [tableId, id]
  );

  await admin.setMember(id, true);
  assert.equal((await membership.lapsedSeated(0)).length, 0, 'active members are never flagged');

  await expire(id, '1 hour');
  assert.equal(
    (await membership.lapsedSeated(6 * 3600 * 1000)).length,
    0,
    'an hour past expiry is inside the six-hour grace'
  );
  assert.deepEqual(await membership.lapsedSeated(30 * 60 * 1000), [
    { table_id: tableId, user_id: id },
  ]);

  await admin.setMember(id, false);
  assert.deepEqual(
    await membership.lapsedSeated(6 * 3600 * 1000),
    [{ table_id: tableId, user_id: id }],
    'a revoked seat gets no grace'
  );
});
