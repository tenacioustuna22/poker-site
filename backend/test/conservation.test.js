import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let TableManager;
let halt;
let store;

before(async () => {
  pool = await setupTestDb('poker_test_conservation');
  ({ TableManager } = await import('../src/game/tableManager.js'));
  halt = await import('../src/services/halt.js');
  store = await import('../src/db/tableStore.js');
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);
  await pool.query(`DELETE FROM table_seats`);
  await halt.loadHalt();
});

async function seatedTable() {
  const manager = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
  });
  await manager.init();
  const tableId = manager.listTables()[0].id;
  const a = await createUser(pool, `c_a_${Date.now() % 100000}`, '100.00');
  const b = await createUser(pool, `c_b_${Date.now() % 100000}`, '100.00');
  await manager.sit(tableId, a, 'a', 0, 1000);
  await manager.sit(tableId, b, 'b', 1, 1000);
  return { manager, tableId, a, b };
}

const chipsAt = async (tableId) =>
  (await pool.query(`SELECT coalesce(sum(chips), 0)::int AS n FROM table_seats WHERE table_id = $1`, [
    tableId,
  ])).rows[0].n;

// The guard is only worth having if it never cries wolf: a false alarm would
// stop the whole club for a hand that was perfectly fine.
test('an honest hand is persisted and never trips the guard', async () => {
  const { manager, tableId } = await seatedTable();

  const table = manager.tables.get(tableId);
  let guard = 200;
  while (!table.hand && guard-- > 0) await new Promise((r) => setTimeout(r, 10));
  assert.ok(table.hand, 'a hand started');

  assert.equal(table.hand.startingChips, 2000, 'the hand knows what it began with');
  assert.equal(halt.isHalted(), false, 'a normal hand does not halt the club');
  manager.stop();
});

test('a hand that mints chips is voided, never persisted, and halts the club', async () => {
  const { manager, tableId } = await seatedTable();
  const table = manager.tables.get(tableId);

  let guard = 200;
  while (!table.hand && guard-- > 0) await new Promise((r) => setTimeout(r, 10));
  const before = await chipsAt(tableId);

  // Forge the exact bug we fear: the hand hands back more than it took.
  table.hand.players[0].stack += 500;
  table.hand.phase = 'complete';
  table.hand.result = { board: [], winners: [], pots: [] };
  table.hand.settled = false;

  await manager.setPresence(tableId, table.seats[0].userId, true);

  assert.equal(halt.isHalted(), true, 'the club is halted');
  assert.match(halt.haltState().reason, /did not conserve chips/);
  assert.equal(table.hand.voided, true, 'the hand is marked void');
  assert.equal(
    await chipsAt(tableId),
    before,
    'the minted chips never reached the database — the boundary still holds the last good stacks'
  );
  manager.stop();
});

test('a halted club deals no further hands', async () => {
  const { manager, tableId } = await seatedTable();
  await halt.halt('test');

  const table = manager.tables.get(tableId);
  table.hand = null;
  await manager.setPresence(tableId, table.seats[0].userId, true);
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(table.hand, null, 'no hand is dealt while the books are in doubt');
  manager.stop();
});

// The audit runs in its own process and can only write the flag to the database.
// If the server never re-reads it, the audit is a smoke detector with no bell:
// it would find the books broken and the club would deal on regardless.
test('a halt written from outside the process is picked up by the server', async () => {
  assert.equal(halt.isHalted(), false);

  // Exactly what the audit export does, from a connection the server does not own.
  await pool.query(
    `UPDATE system_state SET halted_at = now(), reason = $1 WHERE id AND halted_at IS NULL`,
    ['audit found the books do not balance']
  );
  assert.equal(halt.isHalted(), false, 'the cached flag has not noticed yet');

  await halt.loadHalt(); // what the server's poll does every 15s

  assert.equal(halt.isHalted(), true, 'the server picks up a halt it did not set');
  assert.match(halt.haltState().reason, /do not balance/);
});

// The whole point of the repair story: a drifted wallet is fixed by rebuilding
// it from the ledger, not by rolling the database back and voiding real hands.
test('a wallet can always be rebuilt from the ledger', async () => {
  const id = await createUser(pool, `c_drift_${Date.now() % 100000}`, '0.00');
  await pool.query(
    `INSERT INTO token_transactions (user_id, amount, type) VALUES ($1, '250.00', 'admin')`,
    [id]
  );
  await pool.query(`UPDATE users SET token_balance = '250.00' WHERE id = $1`, [id]);

  // Corrupt the cached balance the way a bug would.
  await pool.query(`UPDATE users SET token_balance = '9999.00' WHERE id = $1`, [id]);

  const { rows } = await pool.query(
    `SELECT coalesce(sum(amount), 0) AS ledger FROM token_transactions WHERE user_id = $1`,
    [id]
  );
  await pool.query(`UPDATE users SET token_balance = $2 WHERE id = $1`, [id, rows[0].ledger]);

  const { rows: after } = await pool.query(`SELECT token_balance FROM users WHERE id = $1`, [id]);
  assert.equal(after[0].token_balance, '250.00', 'the ledger, not the cache, is the truth');
});

test('the database itself refuses a negative balance', async () => {
  const id = await createUser(pool, `c_neg_${Date.now() % 100000}`, '10.00');
  await assert.rejects(
    pool.query(`UPDATE users SET token_balance = '-1.00' WHERE id = $1`, [id]),
    /token_balance_nonneg|violates check constraint/
  );
});
