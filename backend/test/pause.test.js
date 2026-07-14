import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let TableManager;
let halt;

before(async () => {
  pool = await setupTestDb('poker_test_pause');
  ({ TableManager } = await import('../src/game/tableManager.js'));
  halt = await import('../src/services/halt.js');
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query(`UPDATE system_state SET paused_at = NULL WHERE id`);
  await pool.query(`DELETE FROM table_seats`);
  await halt.loadHalt();
});

async function seated() {
  const manager = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
  });
  await manager.init();
  const tableId = manager.listTables()[0].id;
  const a = await createUser(pool, `p_a_${Date.now() % 100000}`, '100.00');
  const b = await createUser(pool, `p_b_${Date.now() % 100000}`, '100.00');
  return { manager, tableId, a, b };
}

const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));

test('a paused club deals no hands, and resume shuffles up on its own', async () => {
  const { manager, tableId, a, b } = await seated();
  await halt.setPaused(true);

  await manager.sit(tableId, a, 'a', 0, 1000);
  await manager.sit(tableId, b, 'b', 1, 1000);
  await settle();

  const table = manager.tables.get(tableId);
  assert.equal(table.hand, null, 'two seated players, and still no deal');

  // Resume exactly as the admin route does: flag first, then wake the tables —
  // nothing else would deal until a player happened to act.
  await halt.setPaused(false);
  manager.nudgeAll();
  await settle();

  assert.ok(table.hand, 'play resumes without anyone touching anything');
  manager.stop();
});

// A pause must never trap anyone's chips: the books are not in doubt, so the
// way home — chips back to wallet — stays open the whole time.
test('leaving a paused table still cashes out to the wallet', async () => {
  const { manager, tableId, a } = await seated();
  await manager.sit(tableId, a, 'a', 0, 1000);
  await settle(50);
  await halt.setPaused(true);

  await manager.leave(tableId, a);

  assert.equal(await getBalance(pool, a), '100.00', 'buy-in came home in full');
  const { rows } = await pool.query(
    `SELECT type FROM token_transactions WHERE user_id = $1 ORDER BY id`,
    [a]
  );
  assert.deepEqual(rows.map((r) => r.type), ['buy_in', 'cash_out'], 'both legs in the ledger');
  manager.stop();
});

test('the pause survives a restart until the host lifts it', async () => {
  await halt.setPaused(true);

  // A fresh process's first act is loadHalt — same row, same read.
  await halt.loadHalt();

  assert.equal(halt.isPaused(), true, 'a reboot does not resume play behind the host\'s back');
  await halt.setPaused(false);
});
