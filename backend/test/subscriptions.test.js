import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

let pool;
let subs;
let alice;
let broke;

before(async () => {
  pool = await setupTestDb('poker_test_subs');
  subs = await import('../src/services/subscriptions.js');
  alice = await createUser(pool, 'alice', '200.00');
  broke = await createUser(pool, 'broke', '1.00');
});

after(async () => {
  await pool.end();
});

const lapse = (userId) =>
  pool.query(`UPDATE users SET sub_period_end = now() - interval '1 minute' WHERE id = $1`, [userId]);

test('no membership until the free month is explicitly accepted', async () => {
  const before = await subs.getSubscription(alice);
  assert.equal(before.plan, null);
  assert.equal(before.active, false);
  assert.equal(before.trialAvailable, true);
  await assert.rejects(subs.assertActiveMember(alice), /Start your free month/);

  const sub = await subs.startTrial(alice);
  assert.equal(sub.plan, 'monthly');
  assert.equal(sub.active, true);
  assert.equal(sub.inTrial, true);
  assert.equal(sub.autoRenew, true);
  assert.equal(sub.trialAvailable, false);
  assert.equal(await getBalance(pool, alice), '200.00');

  await assert.rejects(subs.startTrial(alice), /already been used/);
});

test('after the trial, auto-renew charges the balance', async () => {
  await lapse(alice);
  const sub = await subs.getSubscription(alice);
  assert.equal(sub.active, true);
  assert.equal(sub.inTrial, false);
  assert.equal(await getBalance(pool, alice), '190.01');
  const { rows } = await pool.query(
    `SELECT amount FROM token_transactions WHERE user_id = $1 AND type = 'subscription'`,
    [alice]
  );
  assert.deepEqual(rows, [{ amount: '-9.99' }]);
});

test('renewal without funds leaves the membership lapsed and blocks sitting', async () => {
  await subs.startTrial(broke);
  await lapse(broke);
  const sub = await subs.getSubscription(broke);
  assert.equal(sub.active, false);
  assert.equal(await getBalance(pool, broke), '1.00');
  await assert.rejects(subs.assertActiveMember(broke), /membership has ended/);
});

test('purchase renews a lapsed membership from the balance', async () => {
  await pool.query(`UPDATE users SET token_balance = '20.00' WHERE id = $1`, [broke]);
  const sub = await subs.purchaseSubscription(broke, 'monthly');
  assert.equal(sub.active, true);
  assert.equal(await getBalance(pool, broke), '10.01');
  await subs.assertActiveMember(broke);
});

test('purchase with insufficient balance is rejected cleanly', async () => {
  await assert.rejects(subs.purchaseSubscription(broke, 'yearly'), /need 100.00 tokens/);
  assert.equal(await getBalance(pool, broke), '10.01');
});

test('cancel during the free month terminates immediately', async () => {
  const fresh = await createUser(pool, 'fresh', '50.00');
  const trial = await subs.startTrial(fresh);
  assert.equal(trial.inTrial, true);
  const sub = await subs.cancelSubscription(fresh);
  assert.equal(sub.active, false);
  assert.equal(await getBalance(pool, fresh), '50.00');
});

test('cancel after the trial runs to the period end, then does not renew', async () => {
  const sub = await subs.cancelSubscription(alice);
  assert.equal(sub.active, true, 'paid period keeps running');
  assert.equal(sub.autoRenew, false);
  await lapse(alice);
  const later = await subs.getSubscription(alice);
  assert.equal(later.active, false);
  assert.equal(await getBalance(pool, alice), '190.01', 'no further charge');
});

test('resume before the period ends turns auto-renew back on', async () => {
  await pool.query(
    `UPDATE users SET sub_period_end = now() + interval '10 days' WHERE id = $1`,
    [alice]
  );
  const sub = await subs.resumeSubscription(alice);
  assert.equal(sub.autoRenew, true);
});

test('yearly purchase ends the trial and charges 100', async () => {
  const whale = await createUser(pool, 'whale', '150.00');
  await subs.startTrial(whale);
  const sub = await subs.purchaseSubscription(whale, 'yearly');
  assert.equal(sub.plan, 'yearly');
  assert.equal(sub.inTrial, false);
  assert.equal(sub.active, true);
  assert.equal(await getBalance(pool, whale), '50.00');
  const end = new Date(sub.periodEnd);
  const days = (end - Date.now()) / 86400000;
  assert.ok(days > 360 && days < 370, `year-long period, got ${days} days`);
});
