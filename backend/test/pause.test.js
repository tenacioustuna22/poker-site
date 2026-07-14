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

// Nobody pays a blind for having stepped away during the break: resume sits
// everyone out, and the deal waits until two players have proven they're back.
test('resume deals nothing until players sit back in by hand', async () => {
  const { manager, tableId, a, b } = await seated();
  await halt.setPaused(true);
  await manager.sit(tableId, a, 'a', 0, 1000);
  await manager.sit(tableId, b, 'b', 1, 1000);
  await settle();

  // The exact sequence the admin route runs on resume.
  await halt.setPaused(false);
  manager.sitOutAll();
  await settle();

  const table = manager.tables.get(tableId);
  assert.ok(table.seats[0].sittingOut && table.seats[1].sittingOut, 'everyone is sat out');
  assert.equal(table.hand, null, 'no deal on resume');

  await manager.sitIn(tableId, a);
  await settle();
  assert.equal(table.hand, null, 'one returner is not a game');

  await manager.sitIn(tableId, b);
  await settle();
  assert.ok(table.hand, 'the second click back starts the deal');
  manager.stop();
});

async function creatorTable(tablePauseMs = 60000) {
  const manager = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
    tablePauseMs,
  });
  await manager.init();
  const creator = await createUser(pool, `p_c_${Date.now() % 100000}`, '100.00');
  const guest = await createUser(pool, `p_g_${Date.now() % 100000}`, '100.00');
  const { id: tableId } = await manager.createTable({
    name: 'break room',
    smallBlind: 10,
    isPrivate: true,
    minBuyIn: 1000,
    maxBuyIn: 4000,
    createdBy: creator,
  });
  return { manager, tableId, creator, guest };
}

test('only the creator can pause their table, and it holds the next deal', async () => {
  const { manager, tableId, creator, guest } = await creatorTable();

  await assert.rejects(manager.pauseTable(tableId, guest), /Only the table creator/);
  // House tables have no creator, so nobody holds this lever there.
  const houseId = manager.listTables().find((t) => t.id !== tableId).id;
  await assert.rejects(manager.pauseTable(houseId, creator), /Only the table creator/);

  await manager.pauseTable(tableId, creator);
  await manager.sit(tableId, creator, 'c', 0, 1000);
  await manager.sit(tableId, guest, 'g', 1, 1000);
  await settle();

  assert.equal(manager.tables.get(tableId).hand, null, 'no new cards while on break');

  // The creator resumes by hand: same rule as the club — presence is proven.
  await manager.resumeTable(tableId, creator);
  await settle();
  const table = manager.tables.get(tableId);
  assert.ok(table.seats[0].sittingOut && table.seats[1].sittingOut, 'resume sits everyone out');

  await manager.sitIn(tableId, creator);
  await manager.sitIn(tableId, guest);
  await settle();
  assert.ok(table.hand, 'two returners and the deal starts');
  manager.stop();
});

test('a table pause ends on its own after the break window', async () => {
  const { manager, tableId, creator, guest } = await creatorTable(150);
  await manager.sit(tableId, creator, 'c', 0, 1000);
  await manager.sit(tableId, guest, 'g', 1, 1000);
  await manager.pauseTable(tableId, creator);

  const table = manager.tables.get(tableId);
  assert.ok(table.pausedAt, 'on break');

  await settle(400);
  assert.equal(table.pausedAt, null, 'the break ended without the creator lifting a finger');
  assert.ok(table.seats[0].sittingOut && table.seats[1].sittingOut, 'and everyone sat out');
  manager.stop();
});

// The actor's clock belongs to the actor. Before this was pinned down, any
// table activity — a reconnect, a leave retry, a spectator joining — re-armed
// the action timer with a fresh full delay, so enough chatter could keep a
// timeout from ever landing and stall the hand indefinitely.
test('table chatter does not reset the actor\'s clock', async () => {
  const { manager, tableId, a, b } = await seated();
  await manager.sit(tableId, a, 'a', 0, 1000);
  await manager.sit(tableId, b, 'b', 1, 1000);
  const table = manager.tables.get(tableId);
  let guard = 300;
  while (!table.hand && guard-- > 0) await settle(10);

  const before = manager.actionDeadlines.get(tableId)?.deadline;
  assert.ok(before, 'someone is on the clock');

  // The noisiest things a table hears that are not an action.
  for (let i = 0; i < 4; i++) {
    await manager.setPresence(tableId, a, true);
    await manager.setPresence(tableId, b, true);
  }
  await settle(60);

  assert.equal(
    manager.actionDeadlines.get(tableId)?.deadline,
    before,
    'the countdown never flinched'
  );
  manager.stop();
});

test('the pause survives a restart until the host lifts it', async () => {
  await halt.setPaused(true);

  // A fresh process's first act is loadHalt — same row, same read.
  await halt.loadHalt();

  assert.equal(halt.isPaused(), true, 'a reboot does not resume play behind the host\'s back');
  await halt.setPaused(false);
});
