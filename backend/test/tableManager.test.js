import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance, getSeat } from './helpers/testDb.js';

let pool;
let TableManager;
let STAKE_TIERS;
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
  ({ TableManager, STAKE_TIERS } = await import('../src/game/tableManager.js'));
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
  await assert.rejects(m.createTable({ name: 'No Blinds', smallBlind: 0 }), /Blinds must be/);
  await assert.rejects(m.createTable({ name: 'Nosebleed', smallBlind: 500 }), /Blinds must be/);

  const pub = await m.createTable({ name: 'Pub Game', smallBlind: 10, isPrivate: false, createdBy: alice });
  const priv = await m.createTable({ name: 'Secret Game', smallBlind: 25, isPrivate: true, createdBy: alice });

  assert.equal(pub.inviteCode, null);
  assert.equal(priv.isPrivate, true);
  assert.match(priv.inviteCode, /^[A-Z2-9]{6}$/);
  // Named a stake and left alone, the game is that tier: the Medium buy-ins.
  assert.equal(priv.bigBlind, 50);
  assert.equal(priv.minBuyIn, 1000);
  assert.equal(priv.maxBuyIn, 4000);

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

// The case that told a live table its chips were safe while the hand it was
// playing got voided: the wait runs out with a hand still up. drain() must
// report that plainly, because it is what the restart notice hangs off.
test('drain gives up on a hand that outlives its budget and says so', async () => {
  const m = await newManager();
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null && table.hand.phase === 'acting');

  // Nobody acts: the hand is still running when the budget lands.
  assert.equal(await m.drain(300), false, 'drain reports an unfinished hand');
  assert.equal(table.handRunning(), true, 'the hand is still up, to be voided on restart');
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

test('the extra-time button winds the clock back to one chunk, from a finite bank; timeout auto-acts', async () => {
  const m = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 400,
    disconnectedTimeoutMs: 400,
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

  // Above a chunk of time left, a press is refused and costs nothing.
  await assert.rejects(m.useTimeBank(tableId, actor), /already have that much time/);
  assert.equal(m.state(tableId, actor).acting.bank, 240, 'the refused press is free');

  await until(() => m.state(tableId, actor).acting.deadline - Date.now() < 120);
  await m.useTimeBank(tableId, actor);
  const after = m.state(tableId, actor).acting;
  const remaining = after.deadline - Date.now();
  assert.ok(remaining <= 120, `wound back up to the chunk, never past it (${remaining}ms)`);
  assert.equal(after.total, 120, 'the fuse bar restarts at the chunk');
  assert.equal(after.timeBank, true);
  assert.equal(after.bank, 120, 'chunk spent from the bank');
  assert.equal(table.hand.currentActorId(), actor, 'still their turn');

  // Second press spends the rest of the bank; a third has nothing to spend.
  await until(() => m.state(tableId, actor).acting.deadline - Date.now() < 120);
  await m.useTimeBank(tableId, actor);
  assert.equal(m.state(tableId, actor).acting.bank, 0, 'bank empty for this hand');
  await until(() => m.state(tableId, actor).acting.deadline - Date.now() < 120);
  await assert.rejects(m.useTimeBank(tableId, actor), /No extra time left this hand/);

  // With no presses left the clock runs out and the auto-act fires.
  await until(() => !table.handRunning() || table.hand.currentActorId() !== actor, 3000);
  m.stop();
});

test('a bigger pot buys a longer base clock, tiered by big blinds', async () => {
  const m = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 150,
    disconnectedTimeoutMs: 150,
  });
  await m.init();
  managers.push(m);
  const table = m.tables.get(tableId);

  await m.setPresence(tableId, alice, true);
  await m.setPresence(tableId, bob, true);
  await until(() => table.hand !== null && table.hand.phase === 'acting');

  // Blinds only: a small pot gets the plain base clock.
  assert.equal(m.state(tableId, alice).acting.total, 150, 'no bonus on a small pot');

  // A big raise crosses the 20-blind tier: the caller's clock grows by 10s.
  // (Blinds here are 10/20, so raising to 500 makes the pot 520 = 26 bb.)
  const actor = table.hand.currentActorId();
  await m.act(tableId, actor, { type: 'raise', to: 500 });
  assert.equal(
    m.state(tableId, alice).acting.total,
    10150,
    'the 20-blind tier adds ten seconds to the base'
  );
  m.stop();
});

test('createTable honors a custom buy-in range and rejects a bad one', async () => {
  const m = await newManager();
  // Deep for the blinds or shallow for them — the creator's call. The only
  // lines are one big blind at the bottom and the hard money cap at the top.
  const t = await m.createTable({
    name: 'Deep Game',
    smallBlind: 10,
    minBuyIn: 4000,
    maxBuyIn: 29900,
    createdBy: alice,
  });
  assert.equal(t.minBuyIn, 4000);
  assert.equal(t.maxBuyIn, 29900);

  const stub = await m.createTable({
    name: 'One Blind Stub',
    smallBlind: 10,
    minBuyIn: 20,
    maxBuyIn: 100,
    createdBy: alice,
  });
  assert.equal(stub.minBuyIn, 20, 'one big blind is the smallest stack that can play');

  // Below a big blind, the seat could never be dealt a hand.
  await assert.rejects(
    m.createTable({ name: 'Too Short', smallBlind: 10, minBuyIn: 10, maxBuyIn: 4000, createdBy: alice }),
    /Buy-ins must be/
  );
  // Tokens are dollars, and anyone can open a game: nobody gets to quietly
  // spin up a table where a single buy-in is hundreds of real dollars.
  await assert.rejects(
    m.createTable({ name: 'Too Deep', smallBlind: 10, minBuyIn: 4000, maxBuyIn: 30001, createdBy: alice }),
    /Buy-ins must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Backwards', smallBlind: 10, minBuyIn: 4000, maxBuyIn: 2000, createdBy: alice }),
    /Buy-ins must be/
  );
  m.stop();
});

test('blinds are the creator\'s: any shape up to the ceiling, small at or below big', async () => {
  const m = await newManager();
  m.stop();

  // 0.07 / 0.14 — nowhere near a tier, and perfectly playable.
  const odd = await m.createTable({ name: 'Odd Stakes', smallBlind: 7, createdBy: alice });
  assert.equal(odd.smallBlind, 7);
  assert.equal(odd.bigBlind, 14);
  assert.equal(odd.minBuyIn, 700, 'buy-ins default to a sane depth off-tier');
  assert.equal(odd.maxBuyIn, 2800);

  // The big blind is its own number — no rule ties it to twice the small.
  const lopsided = await m.createTable({ name: 'Lopsided', smallBlind: 10, bigBlind: 75, createdBy: alice });
  assert.equal(lopsided.smallBlind, 10);
  assert.equal(lopsided.bigBlind, 75);

  const even = await m.createTable({ name: 'Even Blinds', smallBlind: 20, bigBlind: 20, createdBy: alice });
  assert.equal(even.bigBlind, 20, 'equal blinds are a legal, if odd, game');

  // Big blind only — a zero small blind is a legal structure.
  const bbOnly = await m.createTable({ name: 'BB Only', smallBlind: 0, bigBlind: 20, createdBy: alice });
  assert.equal(bbOnly.smallBlind, 0);
  assert.equal(bbOnly.bigBlind, 20);

  // But the big blind must be a real bet, or no hand ever has a pot.
  await assert.rejects(
    m.createTable({ name: 'No Blinds At All', smallBlind: 0, createdBy: alice }),
    /Blinds must be/
  );

  // Only two hard lines: the small blind never exceeds the big one, and the big
  // blind never exceeds the ceiling.
  await assert.rejects(
    m.createTable({ name: 'Backwards Blinds', smallBlind: 50, bigBlind: 25, createdBy: alice }),
    /Blinds must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Nosebleed', smallBlind: 150, createdBy: alice }),
    /Blinds must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Nosebleed Big', smallBlind: 50, bigBlind: 201, createdBy: alice }),
    /Blinds must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Fractional', smallBlind: 7.5, createdBy: alice }),
    /Blinds must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Negative Small', smallBlind: -5, bigBlind: 20, createdBy: alice }),
    /Blinds must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Negative Big', smallBlind: 0, bigBlind: -20, createdBy: alice }),
    /Blinds must be/
  );
  await assert.rejects(
    m.createTable({ name: 'Negative Buy-in', smallBlind: 10, minBuyIn: -400, maxBuyIn: 4000, createdBy: alice }),
    /Buy-ins must be/
  );
});

test('the lobby lists the four house tables first, then player rooms by stakes', async () => {
  const m = await newManager();
  m.stop();
  // A player room at micro stakes would sort above every house table by blinds
  // alone — the house four must hold the top anyway.
  await m.createTable({ name: 'Tiny Homegame', smallBlind: 1, bigBlind: 2, createdBy: alice });
  await m.createTable({ name: 'Big Homegame', smallBlind: 50, bigBlind: 100, createdBy: alice });

  // This suite seeds an extra house table of its own, so assert shape rather
  // than exact positions: every house table above every player room, the four
  // tiers in their canonical order, player rooms by stakes after them.
  const names = m.listTables().map((t) => t.name);
  const houseNames = STAKE_TIERS.map((t) => t.name);
  assert.deepEqual(
    names.filter((n) => houseNames.includes(n)),
    houseNames,
    'the four tiers keep their canonical order'
  );
  const firstPlayerRoom = Math.min(names.indexOf('Tiny Homegame'), names.indexOf('Big Homegame'));
  assert.ok(
    names.indexOf('Large Stakes') < firstPlayerRoom,
    'every house table sits above every player room'
  );
  assert.ok(
    names.indexOf('Tiny Homegame') < names.indexOf('Big Homegame'),
    'player rooms follow, smallest stakes first'
  );
});

// The house tables and the create-a-game presets were once two separate lists,
// and they had already drifted: a self-made "Medium" was 50–200bb deep while the
// house Medium was 20–80bb. One list now, and this keeps it that way.
test('a game left on its tier is the house table of that name', async () => {
  const m = await newManager();
  for (const tier of STAKE_TIERS) {
    const house = m.listTables().find((t) => t.name === tier.name);
    assert.ok(house, `no house ${tier.name} table`);

    const mine = await m.createTable({
      name: `${tier.tier} of my own`,
      smallBlind: tier.smallBlind,
      createdBy: alice,
    });
    assert.equal(mine.smallBlind, house.smallBlind, `${tier.tier} small blind`);
    assert.equal(mine.bigBlind, house.bigBlind, `${tier.tier} big blind`);
    assert.equal(mine.minBuyIn, house.minBuyIn, `${tier.tier} minimum buy-in`);
    assert.equal(mine.maxBuyIn, house.maxBuyIn, `${tier.tier} maximum buy-in`);
  }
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

test('a run-down clock folds the player and sits them out at the boundary', async () => {
  // Short next-hand delay so the first hand starts; once the timeout sits
  // the actor out only one eligible player remains, so no follow-up begins.
  const m = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 80,
    disconnectedTimeoutMs: 80,
  });
  await m.init();
  managers.push(m);

  // Fresh players on a fresh table: earlier tests leave table 1's stacks
  // unpredictable (the RIT all-in often busts a seat).
  const carl = await createUser(pool, 'carl', '50.00');
  const dana = await createUser(pool, 'dana', '50.00');
  const t = await m.createTable({ name: 'Clock Room', smallBlind: 10, createdBy: carl });
  await m.sit(t.id, carl, 'carl', 0, 1000);
  await m.sit(t.id, dana, 'dana', 1, 1000);
  const table = m.tables.get(t.id);

  // The 80ms clock is too quick to catch mid-hand reliably; assert on the
  // outcome instead — the hand ends by auto-fold and the actor is sat out.
  await until(() => table.handComplete() && table.seats.some((s) => s?.sittingOut), 4000);
  const slacker = table.seats.find((s) => s?.sittingOut);
  assert.ok(slacker, 'the timed-out actor lost their action');

  await m.sitIn(t.id, slacker.userId);
  assert.equal(table.getSeat(slacker.userId).sittingOut, false, 'sitIn deals them back');
  m.stop();
});

// Last in the file: the AFK sweep cashes the shared table's seats out.
test('sitting out long enough cashes the player out to their balance', async () => {
  const m = new TableManager({
    nextHandDelayMs: 60000,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
    emptyRoomSweepMs: 25,
    afkCashOutMs: 60,
    emptyRoomGraceMs: 600000,
  });
  const cashedOut = [];
  m.onAfkCashOut = (tid, uid) => cashedOut.push(uid);
  const before = Number(await getBalance(pool, alice));
  await m.init(); // restored seats sit out from boot
  managers.push(m);
  const table = m.tables.get(tableId);

  await until(() => table.getSeat(alice) === null && table.getSeat(bob) === null, 4000);
  assert.ok(Number(await getBalance(pool, alice)) > before, 'chips became tokens');
  assert.equal(await getSeat(pool, tableId, alice), null, 'the DB seat is gone too');
  assert.ok(cashedOut.includes(alice), 'the hook fired for the sleeper');
  m.stop();
});

test('completed hands are announced: winner and amount, cards only when shown', async () => {
  const m = await newManager();
  const cara = await createUser(pool, 'cara_announce', '50.00');
  const dan = await createUser(pool, 'dan_announce', '50.00');
  const { id } = await m.createTable({ name: 'Announce Room', smallBlind: 10, createdBy: cara });
  const table = m.tables.get(id);
  const announced = [];
  m.onHandComplete = (tid, summary) => announced.push(summary);

  await m.sit(id, cara, 'cara', 0, 1000);
  await m.sit(id, dan, 'dan', 1, 1000);
  await until(() => table.hand !== null);
  await m.act(id, table.hand.currentActorId(), { type: 'fold' });
  m.stop();

  assert.equal(announced.length, 1, 'one announcement per hand');
  const [summary] = announced;
  assert.equal(summary.reason, 'folds');
  assert.equal(summary.winners.length, 1);
  assert.ok(['cara', 'dan'].includes(summary.winners[0].nickname));
  assert.ok(summary.winners[0].amount > 0);
  assert.equal(summary.winners[0].hole, null, 'a fold win reveals no cards');
});
