import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeRaise, clampRaise, presetsFor } from '../src/betSizing.js';

// Chips are cents: a 0.10/0.20 table has blinds of 10 and 20.

test('a pot raise means call first, then raise by the resulting pot', () => {
  // Heads-up preflop: SB has 10 out, BB has 20, so 30 is in the middle and the
  // small blind owes 10 to call.
  const s = { pot: 30, currentBet: 20, toCall: 10, minTo: 40, maxTo: 2000 };

  // Call the 10 (pot becomes 40), then raise by 40: 10 + 10 + 40 = 60 in front.
  assert.equal(sizeRaise(1, s), 60, 'pot');
  assert.equal(sizeRaise(0.75, s), 50, 'three-quarter pot');
  assert.equal(sizeRaise(0.5, s), 40, 'half pot');

  // The naive reading — "pot" means the pot — would have bet 30 here, under
  // even the minimum raise. That is the bug this test exists to catch.
  assert.notEqual(sizeRaise(1, s), s.pot);
});

test('with nothing to call, a pot bet is just the pot', () => {
  const s = { pot: 40, currentBet: 0, toCall: 0, minTo: 20, maxTo: 2000 };
  assert.equal(sizeRaise(1, s), 40);
  assert.equal(sizeRaise(0.5, s), 20);
  assert.equal(sizeRaise(0.75, s), 30);
});

test('a preset never offers a raise the table would refuse', () => {
  // A short stack cannot make the pot-sized raise the arithmetic wants.
  const short = { pot: 1000, currentBet: 200, toCall: 200, minTo: 400, maxTo: 750 };
  assert.equal(sizeRaise(1, short), 750, 'clamped to the stack');

  // And half a small pot can come in under the minimum raise.
  const tiny = { pot: 30, currentBet: 20, toCall: 10, minTo: 40, maxTo: 2000 };
  assert.equal(sizeRaise(0.25, tiny), 40, 'lifted to the minimum');
});

test('odd fractions land on a whole cent', () => {
  const s = { pot: 45, currentBet: 15, toCall: 15, minTo: 30, maxTo: 5000 };
  const to = sizeRaise(0.75, s); // 15 + 0.75 * 60 = 60
  assert.equal(to, 60);
  assert.equal(Number.isInteger(to), true);
});

test('clampRaise keeps a typed amount inside the legal range', () => {
  const s = { minTo: 40, maxTo: 600 };
  assert.equal(clampRaise(10, s), 40);
  assert.equal(clampRaise(5000, s), 600);
  assert.equal(clampRaise(123, s), 123);
  assert.equal(clampRaise(NaN, s), 40, 'an empty box falls back to the minimum');
});

test('presets that have collapsed onto all-in are not shown twice', () => {
  // Deep stack: every preset is distinct and reachable.
  const deep = presetsFor({ pot: 30, currentBet: 20, toCall: 10, minTo: 40, maxTo: 2000 });
  assert.deepEqual(deep.map((p) => p.label), ['3/4 POT', 'POT', 'ALL-IN']);
  // Half pot (40) equals the minimum raise here, so it is dropped as a button
  // that would not move the amount anywhere the slider is not already sitting.
  assert.deepEqual(deep.map((p) => p.to), [50, 60, 2000]);

  // Short stack: half the pot already buys the stack, so only all-in remains.
  const short = presetsFor({ pot: 1000, currentBet: 100, toCall: 100, minTo: 200, maxTo: 400 });
  assert.deepEqual(short.map((p) => p.label), ['ALL-IN']);
  assert.equal(short[0].to, 400);
});
