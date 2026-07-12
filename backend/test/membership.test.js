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

const ledgerOf = async (id) =>
  (
    await pool.query(
      `SELECT amount, type FROM token_transactions WHERE user_id = $1 ORDER BY id`,
      [id]
    )
  ).rows;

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

test('a comped month costs nothing but still lands in the ledger', async () => {
  const id = await createUser(pool, 'gus', '20.00');
  await admin.setMember(id, true);

  assert.deepEqual(await ledgerOf(id), [{ amount: '0.00', type: 'membership_grant' }]);
  assert.equal(await getBalance(pool, id), '20.00', 'a grant moves no tokens');
});

test('renewing buys a month for 5 tokens, through the ledger', async () => {
  const id = await createUser(pool, 'noah', '12.00');

  const m = await membership.renewMembership(id);
  assert.equal(m.is_member, true);
  assert.ok(new Date(m.member_until) > new Date());
  assert.equal(await getBalance(pool, id), '7.00');
  assert.deepEqual(await ledgerOf(id), [{ amount: '-5.00', type: 'membership' }]);
});

test('a member cannot renew early — no paying for time you are not using', async () => {
  const id = await createUser(pool, 'eli', '50.00');
  await admin.setMember(id, true);

  await assert.rejects(membership.renewMembership(id), /still active/);
  assert.equal(await getBalance(pool, id), '50.00', 'the refusal charges nothing');

  await expire(id);
  await membership.renewMembership(id);
  assert.equal(await getBalance(pool, id), '45.00', 'once lapsed it goes through');
});

test('no renewal without the balance to cover it', async () => {
  const broke = await createUser(pool, 'liv', '3.00');

  await assert.rejects(membership.renewMembership(broke), /need 5.00 tokens/);
  assert.equal(await getBalance(pool, broke), '3.00');
  assert.equal((await membership.membershipOf(broke)).is_member, false);
  assert.deepEqual(await ledgerOf(broke), [], 'a refused renewal writes nothing');
});

test('revoking ends the term immediately and leaves a trace', async () => {
  const id = await createUser(pool, 'zed', '30.00');
  await admin.setMember(id, true);

  await admin.setMember(id, false);
  const m = await membership.membershipOf(id);
  assert.equal(m.is_member, false);
  assert.equal(m.member_until, null);
  assert.equal(await getBalance(pool, id), '30.00', 'a revoke moves no tokens');
  assert.deepEqual(await ledgerOf(id), [
    { amount: '0.00', type: 'membership_grant' },
    { amount: '0.00', type: 'membership_revoke' },
  ]);
});

// The revoke is what explains a player buying two months the same day — the
// books would otherwise show a double charge with no cause.
test('a revoke lets the player buy a fresh month, and the ledger explains it', async () => {
  const id = await createUser(pool, 'rex', '30.00');
  await membership.renewMembership(id);
  await assert.rejects(membership.renewMembership(id), /still active/);

  await admin.setMember(id, false);
  await membership.renewMembership(id);

  assert.equal(await getBalance(pool, id), '20.00', 'two months, two charges');
  assert.deepEqual(await ledgerOf(id), [
    { amount: '-5.00', type: 'membership' },
    { amount: '0.00', type: 'membership_revoke' },
    { amount: '-5.00', type: 'membership' },
  ]);
});

test('revoking an already-lapsed player writes nothing', async () => {
  const id = await createUser(pool, 'ida', '30.00');

  await admin.setMember(id, false);
  assert.deepEqual(await ledgerOf(id), [], 'a no-op revoke is not worth recording');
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
