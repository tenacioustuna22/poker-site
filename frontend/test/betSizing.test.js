import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeRaise, clampRaise, presetsFor, potPresets, multiplierPresets } from '../src/betSizing.js';

// Chips are cents: a 0.10/0.20 table has blinds of 10 and 20. The club's rule is
// that a raise must at least double the current bet, so minTo is 2 x currentBet.

test('opening the betting offers pot fractions, answering a bet offers multiples', () => {
  const opening = { pot: 200, currentBet: 0, toCall: 0, minTo: 20, maxTo: 2000 };
  const facing = { pot: 1800, currentBet: 1000, toCall: 600, minTo: 2000, maxTo: 4500 };

  assert.deepEqual(presetsFor(opening).map((p) => p.label), ['1/2 POT', '3/4 POT', 'POT', 'ALL-IN']);
  assert.deepEqual(presetsFor(facing).map((p) => p.label), ['2x', '3x', '4x', 'ALL-IN']);
});

test('2x is exactly the minimum raise, so the menu opens on it', () => {
  // The spot from the reported screenshot: pot 18.00, villain bet 10.00, I have
  // 4.00 out and owe 6.00.
  const s = { pot: 1800, currentBet: 1000, toCall: 600, minTo: 2000, maxTo: 4500 };
  const presets = multiplierPresets(s);

  assert.deepEqual(
    presets.map((p) => [p.label, p.to]),
    [['2x', 2000], ['3x', 3000], ['4x', 4000], ['ALL-IN', 4500]]
  );
  assert.equal(presets[0].to, s.minTo, '2x and the minimum raise are the same number');

  // Pot fractions here are the reason this menu exists: half the pot lands 2.00
  // above the minimum raise, so the button would barely do anything.
  assert.equal(sizeRaise(0.5, s), 2200);
});

test('multiples that run into the stack collapse into all-in, not repeated buttons', () => {
  // Facing 10.00 with only 25.00 behind: 3x and 4x are both just all-in.
  const short = { pot: 1800, currentBet: 1000, toCall: 600, minTo: 2000, maxTo: 2500 };
  assert.deepEqual(multiplierPresets(short).map((p) => [p.label, p.to]), [['2x', 2000], ['ALL-IN', 2500]]);

  // Too short even to make the minimum raise: shoving is the only raise there is.
  const stub = { pot: 1800, currentBet: 1000, toCall: 600, minTo: 1400, maxTo: 1400 };
  assert.deepEqual(multiplierPresets(stub).map((p) => p.label), ['ALL-IN']);
});

test('a pot raise means call first, then raise by the resulting pot', () => {
  // Heads-up preflop: SB has 10 out, BB has 20, so 30 is in the middle.
  const s = { pot: 30, currentBet: 20, toCall: 10, minTo: 40, maxTo: 2000 };

  // Call the 10 (pot becomes 40), then raise by 40: 10 + 10 + 40 = 60 in front.
  assert.equal(sizeRaise(1, s), 60, 'pot');
  assert.equal(sizeRaise(0.75, s), 50, 'three-quarter pot');
  assert.equal(sizeRaise(0.5, s), 40, 'half pot');

  // The naive reading — "pot" means the pot — would have bet 30 here, under even
  // the minimum raise. That is the bug this test exists to catch.
  assert.notEqual(sizeRaise(1, s), s.pot);
});

test('with nothing to call, a pot bet is just the pot', () => {
  const s = { pot: 40, currentBet: 0, toCall: 0, minTo: 20, maxTo: 2000 };
  assert.equal(sizeRaise(1, s), 40);
  assert.equal(sizeRaise(0.5, s), 20);
  assert.equal(sizeRaise(0.75, s), 30);
});

test('a preset never offers a raise the table would refuse', () => {
  const short = { pot: 1000, currentBet: 200, toCall: 200, minTo: 400, maxTo: 750 };
  assert.equal(sizeRaise(1, short), 750, 'clamped to the stack');

  const tiny = { pot: 30, currentBet: 20, toCall: 10, minTo: 40, maxTo: 2000 };
  assert.equal(sizeRaise(0.25, tiny), 40, 'lifted to the minimum');
});

test('clampRaise keeps a typed amount inside the legal range', () => {
  const s = { minTo: 40, maxTo: 600 };
  assert.equal(clampRaise(10, s), 40);
  assert.equal(clampRaise(5000, s), 600);
  assert.equal(clampRaise(123, s), 123);
  assert.equal(clampRaise(NaN, s), 40, 'an empty box falls back to the minimum');
});

test('pot presets that have collapsed onto all-in are not shown twice', () => {
  const deep = potPresets({ pot: 30, currentBet: 20, toCall: 10, minTo: 40, maxTo: 2000 });
  assert.deepEqual(deep.map((p) => p.label), ['3/4 POT', 'POT', 'ALL-IN']);
  // Half pot (40) equals the minimum raise here, so it is dropped as a button
  // that would not move the amount anywhere the slider is not already sitting.
  assert.deepEqual(deep.map((p) => p.to), [50, 60, 2000]);

  const short = potPresets({ pot: 1000, currentBet: 100, toCall: 100, minTo: 200, maxTo: 400 });
  assert.deepEqual(short.map((p) => p.label), ['ALL-IN']);
});
