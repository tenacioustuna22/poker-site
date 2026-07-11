import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance, getSeat } from './helpers/testDb.js';

let pool;
let TableManager;
let alice;
let bob;
let tableId;
const managers = [];

async function newManager() {
  const m = new TableManager({ nextHandDelayMs: 25, actionTimeoutMs: 5000, disconnectedTimeoutMs: 5000 });
  await m.init();
  managers.push(m);
  return m;
}

async function until(fn, timeout = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for condition');
}

before(async () => {
  pool = await setupTestDb('poker_test_manager');
  ({ TableManager } = await import('../src/game/tableManager.js'));
  alice = await createUser(pool, 'alice', '50.00');
  bob = await createUser(pool, 'bob', '50.00');
  const { rows } = await pool.query(
    `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in)
     VALUES ('Test', 10, 20, 1000, 4000) RETURNING id`
  );
  tableId = rows[0].id;
});

after(async () => {
  for (const m of managers) m.stop();
  await pool.end();
});

test('buy-ins debit tokens, a hand plays, and stacks sync to the DB at the boundary', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);

  assert.equal(await m.sit(tableId, alice, 'alice', 0, 2000), '30.00');
  assert.equal(await m.sit(tableId, bob, 'bob', 1, 2000), '30.00');

  await until(() => table.hand !== null);
  const actor = table.hand.currentActorId();
  await m.act(tableId, actor, { type: 'fold' });
  m.stop();

  assert.equal(table.handComplete(), true);
  assert.equal(actor, alice);
  assert.equal((await getSeat(pool, tableId, alice)).chips, 1990);
  assert.equal((await getSeat(pool, tableId, bob)).chips, 2010);
  assert.equal(await getBalance(pool, alice), '30.00');
  assert.equal(await getBalance(pool, bob), '30.00');
});

test('restart restores seats from the boundary, sitting out until players return', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);
  m.stop();

  const seats = table.seats.filter(Boolean);
  assert.equal(seats.length, 2);
  for (const s of seats) {
    assert.equal(s.sittingOut, true);
    assert.equal(s.connected, false);
  }
  assert.equal(table.seats[0].chips, 1990);
  assert.equal(table.seats[1].chips, 2010);
  assert.equal(table.hand, null);
});

test('mid-hand leave settles the leaver to tokens at the hand boundary', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null);

  const actor = table.hand.currentActorId();
  assert.equal(actor, alice);
  const result = await m.leave(tableId, alice);
  m.stop();

  assert.deepEqual(result, { pending: true });
  assert.equal(table.handComplete(), true);
  assert.equal(await getSeat(pool, tableId, alice), null);
  assert.equal(await getBalance(pool, alice), '49.80');
  assert.equal((await getSeat(pool, tableId, bob)).chips, 2020);
});

test('createTable: private games are unlisted, joinable by code, and survive restart', async () => {
  const m = await newManager();
  m.stop();

  await assert.rejects(m.createTable({ name: 'ab', smallBlind: 10 }), /3-40 characters/);
  await assert.rejects(m.createTable({ name: 'Odd Stakes', smallBlind: 7 }), /offered stakes/);

  const pub = await m.createTable({ name: 'Pub Game', smallBlind: 10, isPrivate: false, createdBy: alice });
  const priv = await m.createTable({ name: 'Secret Game', smallBlind: 25, isPrivate: true, createdBy: alice });

  assert.equal(pub.inviteCode, null);
  assert.equal(priv.isPrivate, true);
  assert.match(priv.inviteCode, /^[A-Z2-9]{6}$/);
  assert.equal(priv.bigBlind, 50);
  assert.equal(priv.minBuyIn, 2500);
  assert.equal(priv.maxBuyIn, 10000);

  const listed = m.listTables();
  assert.ok(listed.some((t) => t.id === pub.id));
  assert.ok(!listed.some((t) => t.id === priv.id));
  assert.ok(!('inviteCode' in listed.find((t) => t.id === pub.id)));

  assert.equal(m.findByCode(priv.inviteCode).id, priv.id);
  assert.equal(m.findByCode(priv.inviteCode.toLowerCase()).id, priv.id);
  assert.equal(m.findByCode('NOPE42'), null);

  const m2 = await newManager();
  m2.stop();
  assert.equal(m2.findByCode(priv.inviteCode).id, priv.id);
  assert.ok(!m2.listTables().some((t) => t.id === priv.id));
  assert.equal(m2.state(priv.id, alice).inviteCode, priv.inviteCode);
  assert.equal(m2.state(pub.id, alice).inviteCode, null);
});

test('a crash mid-hand voids the hand: chips revert to the last boundary', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, bob, true);
  assert.equal(await m.sit(tableId, alice, 'alice', 0, 1000), '39.80');
  await until(() => table.hand !== null);

  const actor = table.hand.currentActorId();
  await m.act(tableId, actor, { type: 'raise', to: 100 });
  assert.notEqual(table.state(alice).seats[0].chips, 1000);
  m.stop();

  const m2 = await newManager();
  const t2 = m2.tables.get(tableId);
  m2.stop();

  assert.equal(t2.hand, null);
  assert.equal(t2.seats[0].chips, 1000);
  assert.equal(t2.seats[1].chips, 2020);
  assert.equal(await getBalance(pool, alice), '39.80');
  assert.equal(await getBalance(pool, bob), '30.00');
});

test('drain lets the live hand finish, blocks new ones, then resolves', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null && table.hand.phase === 'acting');

  const drained = m.drain(5000);
  let resolved = false;
  drained.then(() => (resolved = true));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(resolved, false, 'drain waits while a hand is running');
  assert.equal(m.nextHandTimers.size, 0);

  await m.act(tableId, table.hand.currentActorId(), { type: 'fold' });
  assert.equal(await drained, true, 'drain resolves once the hand completes');

  await new Promise((r) => setTimeout(r, 80));
  assert.equal(table.handRunning(), false, 'no new hand starts while draining');
  m.stop();
});

test('table state exposes the action clock while someone is on it', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);
  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null && table.hand.phase === 'acting');

  const { acting } = m.state(tableId, alice);
  assert.ok(acting.deadline > Date.now(), 'deadline is in the future');
  assert.equal(acting.total, 5000);

  await m.act(tableId, table.hand.currentActorId(), { type: 'fold' });
  assert.equal(m.state(tableId, alice).acting, null);
  m.stop();
});

test('the +15s button extends the clock from a finite bank; timeout auto-acts', async () => {
  const m = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 150,
    disconnectedTimeoutMs: 150,
    timeBankMs: 240,
    timeBankChunkMs: 120,
  });
  await m.init();
  managers.push(m);
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null && table.hand.phase === 'acting');
  const actor = table.hand.currentActorId();
  const other = actor === alice ? bob : alice;

  assert.equal(m.state(tableId, actor).acting.bank, 240, 'full bank to start');
  await assert.rejects(m.useTimeBank(tableId, other), /Not your turn/);

  const before = m.state(tableId, actor).acting.deadline;
  await m.useTimeBank(tableId, actor);
  const after = m.state(tableId, actor).acting;
  assert.ok(after.deadline >= before + 100, 'deadline pushed out by the chunk');
  assert.equal(after.timeBank, true);
  assert.equal(after.bank, 120, 'chunk spent from the bank');
  assert.equal(table.hand.currentActorId(), actor, 'still their turn');

  // With no further presses the clock runs out and the auto-act fires.
  await until(() => !table.handRunning() || table.hand.currentActorId() !== actor, 3000);
  m.stop();
});

test('createTable honors a custom buy-in range and rejects a bad one', async () => {
  const m = await newManager();
  const t = await m.createTable({
    name: 'Deep Game',
    smallBlind: 10,
    minBuyIn: 4000,
    maxBuyIn: 10000,
    createdBy: alice,
  });
  assert.equal(t.minBuyIn, 4000);
  assert.equal(t.maxBuyIn, 10000);
  await assert.rejects(
    m.createTable({ name: 'Too Short', smallBlind: 10, minBuyIn: 100, maxBuyIn: 4000, createdBy: alice }),
    /Buy-ins must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Backwards', smallBlind: 10, minBuyIn: 4000, maxBuyIn: 2000, createdBy: alice }),
    /Buy-ins must be/
  );
  m.stop();
});

test('a heads-up all-in offers run-it-twice and the runout is paced by the manager', async () => {
  const m = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
    ritOfferMs: 5000,
    runoutStepMs: 15,
  });
  await m.init();
  managers.push(m);
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null && table.hand.phase === 'acting');

  const first = table.hand.currentActorId();
  const second = first === alice ? bob : alice;
  const maxTo = table.hand.legalActions(first).raise.maxTo;
  await m.act(tableId, first, { type: 'raise', to: maxTo });
  await m.act(tableId, second, { type: 'call' });
  assert.equal(table.hand.phase, 'ritOffer');
  assert.ok(m.state(tableId, alice).acting, 'the offer runs on a visible clock');

  await m.respondRit(tableId, first, true);
  await m.respondRit(tableId, second, true);
  await until(() => table.hand.phase === 'complete', 3000);
  assert.equal(table.hand.result.ranTwice, true);
  assert.equal(table.hand.result.boards.length, 2);
  m.stop();
});

test('only the table creator can kick, and the kicked player is cashed out', async () => {
  const m = new TableManager({ nextHandDelayMs: 60000, actionTimeoutMs: 5000, disconnectedTimeoutMs: 5000 });
  await m.init();
  managers.push(m);
  const t = await m.createTable({ name: 'Kick Test', smallBlind: 10, createdBy: alice });

  await m.sit(t.id, alice, 'alice', 0, 1000);
  await m.sit(t.id, bob, 'bob', 1, 1000);
  const bobBefore = await getBalance(pool, bob);

  await assert.rejects(m.kick(t.id, bob, alice), /Only the table creator/);
  await assert.rejects(m.kick(t.id, alice, alice), /Leave table/);

  const res = await m.kick(t.id, alice, bob);
  assert.equal(res.pending, false);
  assert.equal(await getSeat(pool, t.id, bob), null);
  assert.equal(
    Number(await getBalance(pool, bob)),
    Number(bobBefore) + 10,
    'buy-in returned in full'
  );
  m.stop();
});

test('createTable honors a table size and rejects out-of-range ones', async () => {
  const m = await newManager();
  m.stop();
  const t = await m.createTable({ name: 'Full Ring', smallBlind: 10, maxSeats: 12, createdBy: alice });
  assert.equal(t.maxSeats, 12);
  assert.equal(m.tables.get(t.id).seats.length, 12);
  const heads = await m.createTable({ name: 'Heads Up', smallBlind: 10, maxSeats: 2, createdBy: alice });
  assert.equal(heads.maxSeats, 2);
  await assert.rejects(
    m.createTable({ name: 'Solo', smallBlind: 10, maxSeats: 1, createdBy: alice }),
    /between 2 and 12/
  );
  await assert.rejects(
    m.createTable({ name: 'Stadium', smallBlind: 10, maxSeats: 13, createdBy: alice }),
    /between 2 and 12/
  );
  await assert.rejects(
    m.createTable({ name: 'Fraction', smallBlind: 10, maxSeats: 8.5, createdBy: alice }),
    /between 2 and 12/
  );
});

test('empty player-created rooms close themselves; house and seated rooms stay', async () => {
  const m = new TableManager({
    nextHandDelayMs: 60000,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
    emptyRoomGraceMs: 80,
    emptyRoomSweepMs: 25,
  });
  await m.init();
  managers.push(m);

  const ghost = await m.createTable({ name: 'Ghost Town', smallBlind: 10, createdBy: alice });
  const busy = await m.createTable({ name: 'Busy Corner', smallBlind: 10, createdBy: alice });
  await m.sit(busy.id, alice, 'alice', 0, 1000);

  await until(() => !m.has(ghost.id), 3000);
  assert.ok(m.has(busy.id), 'a seated room stays open');
  assert.ok(m.has(tableId), 'house rooms never close');
  assert.ok(!m.listTables().some((t) => t.id === ghost.id));

  const { rows } = await pool.query(`SELECT closed_at FROM tables WHERE id = $1`, [ghost.id]);
  assert.notEqual(rows[0].closed_at, null, 'closed in the DB, not deleted');

  const m2 = await newManager();
  m2.stop();
  assert.equal(m2.has(ghost.id), false, 'a restart does not resurrect closed rooms');
  m.stop();
});
