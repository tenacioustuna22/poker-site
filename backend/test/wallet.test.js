import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

process.env.CRYPTO_CONFIRM_MS = '0';

let pool;
let wallet;
let alice;

before(async () => {
  pool = await setupTestDb('poker_test_wallet');
  wallet = await import('../src/services/wallet.js');
  alice = await createUser(pool, 'alice', '10.00');
});

after(async () => {
  await pool.end();
});

test('deposit is pending with a mock address, then confirms and credits once', async () => {
  const transfer = await wallet.requestDeposit(alice, 25);
  assert.equal(transfer.status, 'pending');
  assert.match(transfer.address, /^nrc1q[0-9a-f]{28}$/);
  assert.equal(await getBalance(pool, alice), '10.00', 'not credited until confirmed');

  const w1 = await wallet.getWallet(alice);
  assert.equal(w1.balance, '35.00');
  assert.equal(w1.transfers[0].status, 'confirmed');

  const w2 = await wallet.getWallet(alice);
  assert.equal(w2.balance, '35.00', 'confirmation is idempotent');
});

test('withdrawal debits immediately and records the transfer', async () => {
  const transfer = await wallet.requestWithdrawal(alice, 15, 'bc1qexternaladdress');
  assert.equal(transfer.status, 'pending');
  assert.equal(await getBalance(pool, alice), '20.00');
  const w = await wallet.getWallet(alice);
  assert.equal(w.transfers[0].direction, 'withdrawal');
  assert.equal(w.transfers[0].status, 'confirmed');
  assert.equal(w.balance, '20.00', 'confirming a withdrawal credits nothing');
});

test('withdrawal beyond the balance is rejected and nothing changes', async () => {
  await assert.rejects(
    wallet.requestWithdrawal(alice, 500, 'bc1qexternaladdress'),
    /Insufficient token balance/
  );
  assert.equal(await getBalance(pool, alice), '20.00');
});

test('bad amounts and missing address are rejected', async () => {
  await assert.rejects(wallet.requestDeposit(alice, -5), /between/);
  await assert.rejects(wallet.requestDeposit(alice, 'abc'), /between/);
  await assert.rejects(wallet.requestWithdrawal(alice, 5, 'x'), /address/);
});

test('the transaction ledger records deposits and withdrawals', async () => {
  const { rows } = await pool.query(
    `SELECT amount, type FROM token_transactions WHERE user_id = $1 ORDER BY id`,
    [alice]
  );
  assert.deepEqual(rows, [
    { amount: '25.00', type: 'deposit' },
    { amount: '-15.00', type: 'withdrawal' },
  ]);
});

test('userTransactions lists the ledger newest-first', async () => {
  const rows = await wallet.userTransactions(alice);
  assert.equal(rows[0].type, 'withdrawal');
  assert.equal(rows[0].amount, '-15.00');
  assert.equal(rows[1].type, 'deposit');
  assert.equal(rows[1].amount, '25.00');
});
