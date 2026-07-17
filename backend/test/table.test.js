import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Table } from '../src/game/table.js';

function makeTable(overrides = {}) {
  return new Table({
    id: 't1',
    name: 'Test Table',
    smallBlind: 10,
    bigBlind: 20,
    minBuyIn: 1000,
    maxBuyIn: 4000,
    ...overrides,
  });
}

function seatThree(t) {
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(1, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.sit(2, { userId: 'cara', nickname: 'Cara', chips: 2000 });
}

function playCheckdown(t) {
  while (t.hand.phase === 'acting') {
    const actor = t.hand.currentActorId();
    const legal = t.hand.legalActions(actor);
    t.act(actor, legal.check ? { type: 'check' } : { type: 'call' });
  }
}

test('buy-in validation: range, taken seat, double seating', () => {
  const t = makeTable();
  assert.throws(() => t.sit(0, { userId: 'a', nickname: 'A', chips: 500 }), /Buy-in/);
  assert.throws(() => t.sit(0, { userId: 'a', nickname: 'A', chips: 5000 }), /Buy-in/);
  t.sit(0, { userId: 'a', nickname: 'A', chips: 2000 });
  assert.throws(() => t.sit(0, { userId: 'b', nickname: 'B', chips: 2000 }), /taken/);
  assert.throws(() => t.sit(1, { userId: 'a', nickname: 'A', chips: 2000 }), /Already seated/);
});

// A zero small blind is "big blind only" — a real structure a creator may pick.
// The engine posts the blinds independently, so nothing downstream may assume
// the small blind bought anything.
test('a zero small blind deals, prices calls correctly, and conserves chips', () => {
  const t = makeTable({ smallBlind: 0, bigBlind: 20 });
  seatThree(t);
  t.startHand();

  // Only the big blind bought in; the small blind seat posted nothing and owes
  // a full call like everyone else.
  const posted = t.hand.players.map((p) => p.contributed).sort((a, b) => a - b);
  assert.deepEqual(posted, [0, 0, 20], 'only the big blind posted');
  const actor = t.hand.currentActorId();
  assert.equal(t.hand.legalActions(actor).call, 20, 'a call costs the full big blind');

  playCheckdown(t);
  assert.equal(t.hand.phase, 'complete');

  const total = t.seats.filter(Boolean).reduce((s, x) => s + x.chips, 0);
  assert.equal(total, 6000, 'chips conserved through a big-blind-only hand');
});

test('cannot start a hand with fewer than 2 eligible players', () => {
  const t = makeTable();
  t.sit(0, { userId: 'a', nickname: 'A', chips: 2000 });
  assert.equal(t.canStartHand(), false);
  assert.throws(() => t.startHand(), /Not enough players/);
});

test('a full hand runs and chip counts sync back to seats', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  playCheckdown(t);
  assert.equal(t.handComplete(), true);
  const total = t.seats.filter(Boolean).reduce((s, x) => s + x.chips, 0);
  assert.equal(total, 6000);
});

test('button starts at first eligible seat and moves clockwise each hand', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  assert.equal(t.button, 0);
  playCheckdown(t);
  t.startHand();
  assert.equal(t.button, 1);
  playCheckdown(t);
  t.startHand();
  assert.equal(t.button, 2);
  playCheckdown(t);
  t.startHand();
  assert.equal(t.button, 0);
});

test('button skips empty and ineligible seats', () => {
  const t = makeTable();
  t.sit(0, { userId: 'a', nickname: 'A', chips: 2000 });
  t.sit(4, { userId: 'b', nickname: 'B', chips: 2000 });
  t.sit(7, { userId: 'c', nickname: 'C', chips: 2000 });
  t.startHand();
  assert.equal(t.button, 0);
  playCheckdown(t);
  t.startHand();
  assert.equal(t.button, 4);
  playCheckdown(t);
  t.startHand();
  assert.equal(t.button, 7);
});

test('leave between hands returns chips immediately', () => {
  const t = makeTable();
  seatThree(t);
  const out = t.leave('bob');
  assert.deepEqual(out, { userId: 'bob', chips: 2000 });
  assert.equal(t.seats[1], null);
});

test('leave mid-hand defers cashout and auto-folds on their turn', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  // button 0 (alice), sb 1 (bob), bb 2 (cara); actor = alice
  const out = t.leave('bob');
  assert.equal(out, null);
  assert.equal(t.seats[1].pendingLeave, true);

  t.act('alice', { type: 'call' });
  // bob's turn arrives -> auto-folds; play continues with alice and cara
  assert.equal(t.hand.players.find((p) => p.id === 'bob').folded, true);
  while (t.hand.phase === 'acting') {
    const actor = t.hand.currentActorId();
    const legal = t.hand.legalActions(actor);
    t.act(actor, legal.check ? { type: 'check' } : { type: 'call' });
  }
  assert.equal(t.seats[1], null);
  const settlements = t.takeSettlements();
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].userId, 'bob');
  assert.equal(settlements[0].chips, 1990);
  assert.deepEqual(t.takeSettlements(), []);
});

test('disconnect keeps seat and chips, sitting out until reconnect', () => {
  const t = makeTable();
  seatThree(t);
  t.setConnected('cara', false);
  assert.equal(t.seats[2].connected, false);
  assert.equal(t.seats[2].chips, 2000);
  assert.equal(t.seats[2].sittingOut, true);
  t.setConnected('cara', true);
  assert.equal(t.seats[2].sittingOut, false);
});

test('mid-hand disconnect stays dealt in, sits out at the hand boundary', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  t.setConnected('cara', false);
  assert.equal(t.seats[2].sittingOut, false);
  assert.equal(t.hand.players.some((p) => p.id === 'cara'), true);
  playCheckdown(t);
  assert.equal(t.handComplete(), true);
  assert.equal(t.seats[2].sittingOut, true);
});

test('busted player sits out and is excluded from the next hand', () => {
  const t = makeTable({ minBuyIn: 100, maxBuyIn: 4000 });
  t.sit(0, { userId: 'a', nickname: 'A', chips: 2000 });
  t.sit(1, { userId: 'b', nickname: 'B', chips: 2000 });
  t.sit(2, { userId: 'shorty', nickname: 'S', chips: 100 });
  t.startHand();
  // shorty is bb; button 0, sb 1. Force shorty all-in and play to completion.
  while (t.hand.phase === 'acting') {
    const actor = t.hand.currentActorId();
    const legal = t.hand.legalActions(actor);
    if (actor === 'shorty' && legal.raise) {
      t.act(actor, { type: 'raise', to: legal.raise.maxTo });
    } else if (legal.call) {
      t.act(actor, { type: 'call' });
    } else {
      t.act(actor, { type: 'check' });
    }
  }
  const shorty = t.seats[2];
  if (shorty.chips === 0) {
    assert.equal(shorty.sittingOut, true);
    t.startHand();
    assert.equal(t.hand.players.some((p) => p.id === 'shorty'), false);
  } else {
    assert.ok(shorty.chips >= 100);
  }
});

test('addChips tops up between hands and re-activates a busted player', () => {
  const t = makeTable();
  seatThree(t);
  t.addChips('alice', 500);
  assert.equal(t.seats[0].chips, 2500);
  assert.throws(() => t.addChips('alice', 5000), /exceed the maximum/);
  t.startHand();
  assert.throws(() => t.addChips('alice', 100), /during a hand/);
});

// The player's own sit-out exists to open the top-up window without leaving
// the table: mid-hand it queues for the boundary (their chips are in the
// pot), between hands it lands immediately.
test('a requested sit-out waits for the hand boundary, then opens top-ups', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();

  t.sitOut('alice', true);
  const seat = t.seats[0];
  assert.equal(seat.sittingOut, false, 'still dealt into the hand they are in');
  assert.equal(t.state('alice').seats[0].sitOutNext, true, 'queued for the boundary');
  assert.throws(() => t.addChips('alice', 100), /during a hand/);

  // Changing their mind before the boundary costs nothing.
  t.sitOut('alice', false);
  assert.equal(seat.sitOutNext, false);
  t.sitOut('alice', true);

  while (t.hand.phase === 'acting') {
    const actor = t.hand.currentActorId();
    const legal = t.hand.legalActions(actor);
    t.act(actor, legal.check ? { type: 'check' } : { type: 'fold' });
  }
  assert.equal(t.hand.phase, 'complete');
  assert.equal(seat.sittingOut, true, 'sat out at the boundary');
  assert.equal(seat.sitOutNext, false, 'the request is spent');

  t.addChips('alice', 500);
  assert.equal(seat.chips, 2500, 'the whole point: chips go in while sitting out');

  t.startHand();
  assert.equal(t.hand.players.some((p) => p.id === 'alice'), false, 'skipped while out');
  t.sitIn('alice');
  assert.equal(seat.sittingOut, false, 'dealt back in on request');

  while (t.hand.phase === 'acting') {
    const actor = t.hand.currentActorId();
    const legal = t.hand.legalActions(actor);
    t.act(actor, legal.check ? { type: 'check' } : { type: 'fold' });
  }

  // Between hands there is no boundary to wait for.
  t.sitOut('bob', true);
  assert.equal(t.seats[1].sittingOut, true, 'immediate between hands');
});

test('mid-hand state shows live stacks from the hand', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  const s = t.state('alice');
  const bobSeat = s.seats[1];
  assert.equal(bobSeat.chips, 1990);
  assert.equal(bobSeat.inHand, true);
  assert.equal(s.hand.players.find((p) => p.id === 'alice').hole.length, 2);
  assert.equal(s.hand.players.find((p) => p.id === 'bob').hole, null);
});

test('players seated mid-hand are dealt into the next hand', () => {
  const t = makeTable();
  t.sit(0, { userId: 'a', nickname: 'A', chips: 2000 });
  t.sit(1, { userId: 'b', nickname: 'B', chips: 2000 });
  t.startHand();
  t.sit(5, { userId: 'late', nickname: 'L', chips: 2000 });
  assert.equal(t.hand.players.some((p) => p.id === 'late'), false);
  playCheckdown(t);
  t.startHand();
  assert.equal(t.hand.players.some((p) => p.id === 'late'), true);
});

test('autoAct checks when free and folds when facing a bet', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  // alice (btn) faces the bb: autoAct should fold her
  assert.equal(t.autoAct('alice'), true);
  assert.equal(t.hand.players.find((p) => p.id === 'alice').folded, true);
  // not bob's turn from an out-of-turn caller's perspective
  assert.equal(t.autoAct('alice'), false);
});

test('multiple consecutive leavers auto-fold in a chain', () => {
  const t = makeTable();
  seatThree(t);
  t.sit(3, { userId: 'dave', nickname: 'D', chips: 2000 });
  t.startHand();
  // btn 0 alice, sb 1 bob, bb 2 cara, utg 3 dave (first to act)
  t.leave('bob');
  t.leave('cara');
  // dave acts; then bob and cara should chain auto-fold, ending the hand with alice vs dave...
  // cara is bb: if dave calls and alice calls, bob (sb) auto-folds, cara (bb) auto-checks her option?
  // cara pendingLeave: legal.check true -> auto-CHECK, stays in hand.
  t.act('dave', { type: 'call' });
  t.act('alice', { type: 'call' });
  // bob auto-folds (facing 10 more), cara auto-checks (bb option, no bet)
  assert.equal(t.hand.players.find((p) => p.id === 'bob').folded, true);
  const cara = t.hand.players.find((p) => p.id === 'cara');
  assert.equal(cara.folded, false);
  // flop: cara first to act -> auto-checks through; dave/alice check down
  while (t.hand.phase === 'acting') {
    const actor = t.hand.currentActorId();
    const legal = t.hand.legalActions(actor);
    t.act(actor, legal.check ? { type: 'check' } : { type: 'call' });
  }
  assert.equal(t.handComplete(), true);
  const settlements = t.takeSettlements();
  assert.equal(settlements.length, 2);
});

test('an armed straddle fires whenever that player is under the gun', () => {
  const t = makeTable();
  seatThree(t);
  assert.throws(() => t.setStraddle('nobody', true), /Not seated/);
  t.setStraddle('alice', true);
  t.setStraddle('bob', true);

  t.startHand();
  assert.equal(t.hand.straddler, 'alice', '3-handed, the button is UTG');
  playCheckdown(t);

  t.startHand();
  assert.equal(t.hand.straddler, 'bob', 'sticky: fires again on the next orbit');
  playCheckdown(t);

  t.startHand();
  assert.equal(t.hand.straddler, null, 'cara never armed one');
});

test('an armed straddle never stacks on a missed blind', () => {
  const t = makeTable();
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(3, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.sit(6, { userId: 'cara', nickname: 'Cara', chips: 2000 });
  t.setStraddle('bob', true);
  t.startHand(); // btn 0, sb 3, bb 6
  playCheckdown(t);

  t.setConnected('bob', false);
  t.startHand(); // heads-up: btn/sb 6, bb 0
  playCheckdown(t);
  t.startHand(); // heads-up: btn/sb 0, bb 6 — the blind walks past bob
  playCheckdown(t);

  t.setConnected('bob', true); // back in owing a blind, and next hand's UTG
  assert.equal(t.seats[3].owesBlind, true);
  assert.equal(t.state('bob').nextStraddleSeat, -1, 'no straddle offer while a blind is owed');

  t.startHand();
  assert.equal(t.hand.straddler, null, 'the armed straddle did not fire');
  const bob = t.hand.players.find((p) => p.id === 'bob');
  assert.equal(bob.contributed, 20, 'only the missed blind was posted');
  playCheckdown(t);
  const total = t.seats.filter(Boolean).reduce((s, x) => s + x.chips, 0);
  assert.equal(total, 6000, 'chips conserved');
});

test('a mid-hand leave holds the seat, and coming back reclaims it', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();

  // Bob heads for the lobby, then returns before the hand ends.
  assert.equal(t.leave('bob'), null, 'mid-hand leave is deferred');
  assert.equal(t.getSeat('bob').pendingLeave, true);
  t.cancelLeave('bob');
  assert.equal(t.getSeat('bob').pendingLeave, false);

  playCheckdown(t);
  assert.ok(t.getSeat('bob'), 'bob kept the seat through the hand');
  assert.equal(t.takeSettlements().length, 0, 'nothing was cashed out');

  // Without coming back, the hand's end really does unseat them.
  t.startHand();
  t.leave('bob');
  playCheckdown(t);
  assert.equal(t.getSeat('bob'), null);
  assert.equal(t.takeSettlements().length, 1);
});

test('a pending leave answers the run-it-twice offer with "once"', () => {
  const t = makeTable();
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(1, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.startHand();

  const actor = t.hand.currentActorId();
  const other = actor === 'alice' ? 'bob' : 'alice';
  t.act(actor, { type: 'raise', to: 2000 });
  t.act(other, { type: 'call' });
  assert.equal(t.hand.phase, 'ritOffer');

  t.respondRit(actor, true);
  t.leave(other);
  assert.equal(t.hand.phase, 'runout', 'the leaver declined by leaving');
  assert.equal(t.hand.ritTwice, false);
  while (t.hand.phase === 'runout') t.advanceRunout();
  assert.equal(t.hand.phase, 'complete');
});

test('both all-in players leaving mid-offer resolves to once without a crash', () => {
  const t = makeTable();
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(1, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.startHand();

  const actor = t.hand.currentActorId();
  const other = actor === 'alice' ? 'bob' : 'alice';
  t.act(actor, { type: 'raise', to: 2000 });
  t.act(other, { type: 'call' });
  assert.equal(t.hand.phase, 'ritOffer');

  t.leave(actor);
  t.leave(other);
  assert.notEqual(t.hand.phase, 'ritOffer', 'the offer resolved for both leavers');
  assert.equal(t.hand.ritTwice, false);
  while (t.hand.phase === 'runout') t.advanceRunout();
  assert.equal(t.hand.phase, 'complete');
  assert.equal(t.seats[0], null, 'both settled out at the boundary');
  assert.equal(t.seats[1], null);
  const total = t.settlements.reduce((s, x) => s + x.chips, 0);
  assert.equal(total, 4000, 'chips conserved through the double leave');
});

test('sitting into a game under way posts a blind up front', () => {
  const t = makeTable();
  // Spread seats so the newcomer lands outside the blinds next hand.
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(3, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.sit(6, { userId: 'cara', nickname: 'Cara', chips: 2000 });
  t.startHand(); // btn 0, sb 3, bb 6
  playCheckdown(t);

  t.sit(1, { userId: 'dave', nickname: 'Dave', chips: 2000 });
  assert.equal(t.seats[1].owesBlind, true, 'joining mid-game owes a blind');

  t.startHand(); // btn 3, sb 6, bb 0 — dave is in the field
  const dave = t.hand.players.find((p) => p.id === 'dave');
  assert.equal(dave.contributed, 20, 'the owed blind went in');
  assert.equal(dave.streetContributed, 20, 'and plays live toward the call');
  assert.equal(t.seats[1].owesBlind, false, 'debt settled');
  playCheckdown(t);
  const total = t.seats.filter(Boolean).reduce((s, x) => s + x.chips, 0);
  assert.equal(total, 8000, 'the posted blind stayed on the table');
});

test('the big blind passing a sat-out seat costs a blind on return', () => {
  const t = makeTable();
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(3, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.sit(6, { userId: 'cara', nickname: 'Cara', chips: 2000 });
  t.startHand(); // btn 0, sb 3, bb 6
  playCheckdown(t);

  t.setConnected('bob', false); // bob steps away between hands
  t.startHand(); // heads-up: btn/sb 6, bb 0 — the walk 6→0 skips nobody
  assert.equal(t.seats[3].owesBlind, false, 'the blind has not passed bob yet');
  playCheckdown(t);

  t.startHand(); // heads-up: btn/sb 0, bb 6 — the blind walks past seat 3
  assert.equal(t.seats[3].owesBlind, true, 'bob missed his big blind');
  playCheckdown(t);

  t.setConnected('bob', true);
  t.startHand();
  const bob = t.hand.players.find((p) => p.id === 'bob');
  assert.equal(bob.contributed >= 20, true);
  assert.equal(bob.streetContributed, bob.contributed, 'everything posted plays live');
  assert.equal(t.seats[3].owesBlind, false);
});

test('a timed-out clock sits the player out; sitIn deals them back', () => {
  const t = makeTable();
  t.sit(0, { userId: 'alice', nickname: 'Alice', chips: 2000 });
  t.sit(1, { userId: 'bob', nickname: 'Bob', chips: 2000 });
  t.startHand();
  const actor = t.hand.currentActorId();
  t.autoAct(actor); // the manager's expired clock folds them
  assert.equal(t.handComplete(), true);
  assert.equal(t.getSeat(actor).sittingOut, true, 'timeout costs the seat its action');
  assert.ok(t.getSeat(actor).sitOutSince > 0);

  t.sitIn(actor);
  assert.equal(t.getSeat(actor).sittingOut, false);
  assert.equal(t.getSeat(actor).sitOutSince, null);
});

test('acting by hand later in the hand forgives an earlier timeout', () => {
  const t = makeTable();
  seatThree(t);
  t.startHand();
  // Everyone sees a flop, then the first flop actor times out on a check.
  t.act('alice', { type: 'call' });
  t.act('bob', { type: 'call' });
  t.act('cara', { type: 'check' });
  assert.equal(t.hand.street, 'flop');
  const flopActor = t.hand.currentActorId();
  t.autoAct(flopActor); // clock ran out, but check keeps them in the hand
  assert.equal(t.getSeat(flopActor).timedOut, true);

  // They act for themselves on a later street — no sit-out at the boundary.
  playCheckdown(t);
  assert.equal(t.handComplete(), true);
  assert.equal(t.getSeat(flopActor).sittingOut, false, 'the manual action proved they are present');
});
