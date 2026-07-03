import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPots, distributePots } from '../src/game/pots.js';

test('single pot, equal contributions', () => {
  const pots = buildPots([
    { id: 'a', contributed: 100, folded: false },
    { id: 'b', contributed: 100, folded: false },
    { id: 'c', contributed: 100, folded: false },
  ]);
  assert.deepEqual(pots, [{ amount: 300, eligible: ['a', 'b', 'c'] }]);
});

test('one all-in creates a side pot', () => {
  const pots = buildPots([
    { id: 'a', contributed: 100, folded: false },
    { id: 'b', contributed: 100, folded: false },
    { id: 'shorty', contributed: 40, folded: false },
  ]);
  assert.deepEqual(pots, [
    { amount: 120, eligible: ['a', 'b', 'shorty'] },
    { amount: 120, eligible: ['a', 'b'] },
  ]);
});

test('two all-ins create layered side pots', () => {
  const pots = buildPots([
    { id: 'big', contributed: 500, folded: false },
    { id: 'mid', contributed: 300, folded: false },
    { id: 'small', contributed: 100, folded: false },
    { id: 'caller', contributed: 500, folded: false },
  ]);
  assert.deepEqual(pots, [
    { amount: 400, eligible: ['big', 'mid', 'small', 'caller'] },
    { amount: 600, eligible: ['big', 'mid', 'caller'] },
    { amount: 400, eligible: ['big', 'caller'] },
  ]);
});

test('folded money stays in the pot but folder is not eligible', () => {
  const pots = buildPots([
    { id: 'a', contributed: 100, folded: false },
    { id: 'b', contributed: 100, folded: false },
    { id: 'folder', contributed: 60, folded: true },
  ]);
  assert.deepEqual(pots, [
    { amount: 260, eligible: ['a', 'b'] },
  ]);
});

test('uncalled excess forms a pot only its owner is eligible for', () => {
  const pots = buildPots([
    { id: 'raiser', contributed: 150, folded: false },
    { id: 'allin', contributed: 100, folded: false },
    { id: 'folder', contributed: 20, folded: true },
  ]);
  assert.deepEqual(pots, [
    { amount: 220, eligible: ['raiser', 'allin'] },
    { amount: 50, eligible: ['raiser'] },
  ]);
});

test('distribute: single winner takes the pot', () => {
  const { winnings } = distributePots(
    [{ amount: 300, eligible: ['a', 'b', 'c'] }],
    new Map([['a', 500], ['b', 900], ['c', 100]]),
    ['a', 'b', 'c']
  );
  assert.deepEqual([...winnings.entries()], [['b', 300]]);
});

test('distribute: even chop splits exactly', () => {
  const { winnings } = distributePots(
    [{ amount: 300, eligible: ['a', 'b', 'c'] }],
    new Map([['a', 900], ['b', 900], ['c', 100]]),
    ['a', 'b', 'c']
  );
  assert.equal(winnings.get('a'), 150);
  assert.equal(winnings.get('b'), 150);
});

test('distribute: odd chip goes to first winner left of the button', () => {
  const { winnings } = distributePots(
    [{ amount: 25, eligible: ['btn', 'sb', 'bb'] }],
    new Map([['btn', 900], ['sb', 900], ['bb', 100]]),
    ['sb', 'bb', 'btn']
  );
  assert.equal(winnings.get('sb'), 13);
  assert.equal(winnings.get('btn'), 12);
});

test('distribute: three-way chop with two odd chips', () => {
  const { winnings } = distributePots(
    [{ amount: 200, eligible: ['a', 'b', 'c'] }],
    new Map([['a', 900], ['b', 900], ['c', 900]]),
    ['b', 'c', 'a']
  );
  assert.equal(winnings.get('b'), 67);
  assert.equal(winnings.get('c'), 67);
  assert.equal(winnings.get('a'), 66);
});

test('distribute: side pot won by different player than main pot', () => {
  const { winnings } = distributePots(
    [
      { amount: 120, eligible: ['a', 'b', 'shorty'] },
      { amount: 120, eligible: ['a', 'b'] },
    ],
    new Map([['shorty', 999], ['a', 500], ['b', 400]]),
    ['a', 'b', 'shorty']
  );
  assert.equal(winnings.get('shorty'), 120);
  assert.equal(winnings.get('a'), 120);
  assert.equal(winnings.get('b'), undefined);
});

test('distribute: total paid out always equals total pot', () => {
  for (const amount of [1, 2, 3, 100, 101, 999]) {
    const { winnings } = distributePots(
      [{ amount, eligible: ['a', 'b', 'c'] }],
      new Map([['a', 900], ['b', 900], ['c', 900]]),
      ['a', 'b', 'c']
    );
    const total = [...winnings.values()].reduce((s, v) => s + v, 0);
    assert.equal(total, amount);
  }
});
