import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hand } from '../src/game/hand.js';
import { deriveHandStats } from '../src/game/handStats.js';
import { parseCards } from '../src/game/cards.js';

// Three players, button seat 0: a=button, b=SB, c=BB.
const DECK = parseCards('As Kd 7c 2h 9s 4d 5h 6h 7h Ts Jc');

function threeHanded() {
  return new Hand({
    players: [
      { id: 'a', stack: 2000 },
      { id: 'b', stack: 2000 },
      { id: 'c', stack: 2000 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
    deck: DECK,
  });
}

const statsFor = (stats, id) => stats.find((s) => s.userId === id);

test('raise + c-bet hand: vpip, pfr, cbet and fold flags land correctly', () => {
  const h = threeHanded();
  h.act('a', { type: 'raise', to: 60 });
  h.act('b', { type: 'fold' });
  h.act('c', { type: 'call' });
  h.act('c', { type: 'check' });
  h.act('a', { type: 'raise', to: 60 });
  h.act('c', { type: 'fold' });
  assert.equal(h.phase, 'complete');

  const stats = deriveHandStats(h);
  const a = statsFor(stats, 'a');
  assert.deepEqual(
    { vpip: a.vpip, pfr: a.pfr, sawFlop: a.sawFlop, cbetOpp: a.cbetOpp, cbet: a.cbet, won: a.won },
    { vpip: true, pfr: true, sawFlop: true, cbetOpp: true, cbet: true, won: true }
  );
  const b = statsFor(stats, 'b');
  assert.deepEqual(
    { vpip: b.vpip, pfr: b.pfr, sawFlop: b.sawFlop, showdown: b.showdown },
    { vpip: false, pfr: false, sawFlop: false, showdown: false }
  );
  const c = statsFor(stats, 'c');
  assert.deepEqual(
    { vpip: c.vpip, pfr: c.pfr, sawFlop: c.sawFlop, cbetOpp: c.cbetOpp },
    { vpip: true, pfr: false, sawFlop: true, cbetOpp: false }
  );
  assert.equal(stats.reduce((sum, s) => sum + s.chipsDelta, 0), 0);
});

test('checked-down showdown: WTSD flags for everyone who saw the flop', () => {
  const h = threeHanded();
  h.act('a', { type: 'call' });
  h.act('b', { type: 'call' });
  h.act('c', { type: 'check' });
  while (h.phase === 'acting') {
    h.act(h.currentActorId(), { type: 'check' });
  }
  assert.equal(h.result.reason, 'showdown');

  const stats = deriveHandStats(h);
  for (const id of ['a', 'b', 'c']) {
    const s = statsFor(stats, id);
    assert.equal(s.sawFlop, true, `${id} saw flop`);
    assert.equal(s.showdown, true, `${id} reached showdown`);
    assert.equal(s.cbetOpp, false, `${id} had no cbet opportunity (no preflop raise)`);
  }
  // Big blind never voluntarily put chips in; callers did.
  assert.equal(statsFor(stats, 'c').vpip, false);
  assert.equal(statsFor(stats, 'a').vpip, true);
});

test('win by folds preflop: no flop, no showdown, winner flagged', () => {
  const h = threeHanded();
  h.act('a', { type: 'raise', to: 100 });
  h.act('b', { type: 'fold' });
  h.act('c', { type: 'fold' });
  assert.equal(h.result.reason, 'folds');

  const stats = deriveHandStats(h);
  for (const s of stats) {
    assert.equal(s.sawFlop, false);
    assert.equal(s.showdown, false);
    assert.equal(s.cbetOpp, false);
  }
  const a = statsFor(stats, 'a');
  assert.equal(a.won, true);
  assert.equal(a.chipsDelta, 30);
  assert.equal(statsFor(stats, 'b').chipsDelta, -10);
  assert.equal(statsFor(stats, 'c').chipsDelta, -20);
});

test('bet into the aggressor kills the c-bet opportunity', () => {
  const h = threeHanded();
  h.act('a', { type: 'raise', to: 60 });
  h.act('b', { type: 'call' });
  h.act('c', { type: 'fold' });
  // Flop: b acts first and leads into the aggressor.
  h.act('b', { type: 'raise', to: 40 });
  h.act('a', { type: 'fold' });
  assert.equal(h.phase, 'complete');

  const stats = deriveHandStats(h);
  const a = statsFor(stats, 'a');
  assert.equal(a.cbetOpp, false);
  assert.equal(a.cbet, false);
});

// The user-facing regression: a big blind checks in for free (no VPIP), sees
// the flop, and folds to a flop bet. The record must say the fold happened on
// the flop — the old display guessed "preflop" from the missing VPIP. And
// everyone's own hole cards ride along, folded or not, so hand history can
// always show what you held.
test('the record knows your cards and the street you folded on', () => {
  const h = threeHanded();
  h.act('a', { type: 'fold' });
  h.act('b', { type: 'call' });
  h.act('c', { type: 'check' });
  // Flop: b bets, c (the checked-in BB) folds, ending the hand.
  h.act('b', { type: 'raise', to: 40 });
  h.act('c', { type: 'fold' });
  assert.equal(h.phase, 'complete');

  const stats = deriveHandStats(h);
  const a = statsFor(stats, 'a');
  const b = statsFor(stats, 'b');
  const c = statsFor(stats, 'c');

  assert.equal(a.foldedStreet, 'preflop');
  assert.equal(b.foldedStreet, null, 'the winner never folded');
  assert.equal(c.foldedStreet, 'flop', 'the free-play BB folded on the flop, not preflop');
  assert.equal(c.vpip, false, 'exactly the case the old label misread');

  // Deal order b, c, a from DECK: As Kd 7c / 2h 9s 4d.
  assert.deepEqual(b.hole, ['As', '2h']);
  assert.deepEqual(c.hole, ['Kd', '9s']);
  assert.deepEqual(a.hole, ['7c', '4d'], 'folded cards are recorded too');
});
