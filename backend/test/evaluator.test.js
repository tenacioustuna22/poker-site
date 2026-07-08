import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHand, describeHand } from '../src/game/evaluator.js';
import { parseCards } from '../src/game/cards.js';

const evalStr = (s) => evaluateHand(parseCards(s));
const beats = (a, b) => assert.ok(evalStr(a).score > evalStr(b).score, `${a} should beat ${b}`);
const ties = (a, b) => assert.equal(evalStr(a).score, evalStr(b).score, `${a} should tie ${b}`);

test('category names are correct', () => {
  assert.equal(evalStr('As Ks Qs Js Ts 2h 3d').name, 'Straight Flush');
  assert.equal(evalStr('As Ah Ad Ac 5s 2h 3d').name, 'Four of a Kind');
  assert.equal(evalStr('As Ah Ad Ks Kh 2h 3d').name, 'Full House');
  assert.equal(evalStr('As Ks 9s 5s 2s 3h 4d').name, 'Flush');
  assert.equal(evalStr('9s 8h 7d 6c 5s 2h 2d').name, 'Straight');
  assert.equal(evalStr('As Ah Ad Ks 9h 5c 2d').name, 'Three of a Kind');
  assert.equal(evalStr('As Ah Ks Kh 9d 5c 2d').name, 'Two Pair');
  assert.equal(evalStr('As Ah Ks 9h 5d 3c 2d').name, 'Pair');
  assert.equal(evalStr('As Ks 9h 7d 5c 3s 2d').name, 'High Card');
});

test('category order: each beats the next lower', () => {
  beats('As Ks Qs Js Ts 2h 3d', 'Ah Ad Ac As 5s 2h 3c');
  beats('Ah Ad Ac As 5s 2h 3c', '2s 2h 2d Ks Kh 5c 9d');
  beats('2s 2h 2d Ks Kh 5c 9d', 'As Ks 9s 5s 2s 3h 4d');
  beats('2s 7s 9s 5s 3s Ah Kd', '9s 8h 7d 6c 5s 2h 3d');
  beats('9s 8h 7d 6c 5s 2h 3d', 'As Ah Ad Ks 9h 5c 2d');
  beats('2s 2h 2d Ks 9h 5c 8d', 'As Ah Ks Kh 9d 5c 2d');
  beats('2s 2h 3d 3s 9h 5c 8d', 'As Ah Ks 9h 5d 3c 2d');
  beats('2s 2h Ks 9h 5d 3c 8d', 'As Ks 9h 7d 5c 3s 2d');
});

test('wheel straight (A-5) is recognized and is the lowest straight', () => {
  const wheel = evalStr('As 2h 3d 4c 5s Kh 9d');
  assert.equal(wheel.name, 'Straight');
  beats('6s 5h 4d 3c 2s Kh 9d', 'As 2h 3d 4c 5s Kh 9d');
});

test('wheel straight flush is recognized and loses to higher straight flush', () => {
  const steel = evalStr('As 2s 3s 4s 5s Kh 9d');
  assert.equal(steel.name, 'Straight Flush');
  beats('6s 5s 4s 3s 2s Kh 9d', 'As 2s 3s 4s 5s Kh 9d');
});

test('royal flush beats king-high straight flush', () => {
  beats('As Ks Qs Js Ts 2h 3d', 'Ks Qs Js Ts 9s 2h 3d');
});

test('ace-high straight does not wrap (QKA23 is not a straight)', () => {
  const hand = evalStr('Qs Kh Ad 2c 3s 9h 7d');
  assert.equal(hand.name, 'High Card');
});

test('flush decided by fifth card', () => {
  beats('As Ks 9s 5s 3s 2h 4d', 'Ah Kh 9h 5h 2h 3c 4d');
});

test('flush uses best five of six suited cards', () => {
  ties('As Ks 9s 5s 3s 2s 4d', 'As Ks 9s 5s 3s 7d 4d');
});

test('quads decided by kicker', () => {
  beats('7s 7h 7d 7c As 2h 3d', '7s 7h 7d 7c Ks 2h 3d');
});

test('quads on board: kicker from hole card plays', () => {
  beats('7s 7h 7d 7c 2s Ah 3d', '7s 7h 7d 7c 2s Kh 3d');
});

test('full house: trips rank dominates, then pair rank', () => {
  beats('3s 3h 3d Ks Kh 9c 2d', '2s 2h 2d As Ah 9c 3c');
  beats('3s 3h 3d Ks Kh 9c 2d', '3c 3s 3h Qs Qh 9c 2d');
});

test('two trips make a full house using higher trips', () => {
  const hand = evalStr('3s 3h 3d Ks Kh Kd 9c');
  assert.equal(hand.name, 'Full House');
  beats('3s 3h 3d Ks Kh Kd 9c', 'Ks Kh Kd 2s 2h 2d 9c');
  ties('3s 3h 3d Ks Kh Kd 9c', 'Kc Ks Kh 3c 3s 3h Ad');
});

test('straight uses highest run in seven cards', () => {
  beats('9s 8h 7d 6c 5s 4h 2d', '8s 7h 6d 5c 4s 2h 2d');
});

test('trips decided by kickers', () => {
  beats('7s 7h 7d Ah Kc 2s 3d', '7s 7h 7d Ah Qc 2s 3d');
});

test('two pair: higher pair, then lower pair, then kicker', () => {
  beats('As Ah 3s 3h 2d 7c 8d', 'Ks Kh Qs Qh Jd 7c 8d');
  beats('As Ah Ks Kh 2d 7c 8d', 'As Ad Qs Qh Jd 7c 8d');
  beats('As Ah Ks Kh 9d 2c 3d', 'Ac Ad Kc Kd 8h 2s 3s');
});

test('three pairs: best two pair plus best kicker', () => {
  const hand = evalStr('As Ah Ks Kh Qs Qh Jd');
  assert.equal(hand.name, 'Two Pair');
  ties('As Ah Ks Kh Qs Qh Jd', 'Ac Ad Kc Kd Qd 4s 2s');
});

test('pair kicker chain compared through third kicker', () => {
  beats('2s 2h As Kh Qd 5c 3d', '2c 2d As Kh Jd 5s 3s');
  ties('2s 2h As Kh Qd 5c 3d', '2c 2d As Kh Qc 4s 3s');
});

test('high card compared through fifth card', () => {
  beats('As Kh Qd Jc 9s 3h 2d', 'Ac Kd Qc Jh 8s 3c 2s');
  ties('As Kh Qd Jc 9s 3h 2d', 'Ac Kd Qc Jh 9d 3c 2s');
});

test('board plays: identical best five yields a tie', () => {
  ties('As Ks Qs Js Ts 2h 3d', 'As Ks Qs Js Ts 8h 7d');
});

test('describeHand gives player-facing labels at any street', () => {
  assert.equal(describeHand(parseCards('As Ad')), 'Pair of Aces');
  assert.equal(describeHand(parseCards('Ks 7d')), 'King high');
  assert.equal(describeHand(parseCards('6s 6d Ah 9c 2d')), 'Pair of Sixes');
  assert.equal(describeHand(parseCards('9h 9d 4s 4c Ad')), 'Two Pair');
  assert.equal(describeHand(parseCards('6h 6d 6s 2c 2d Kh 3s')), 'Full House');
  assert.equal(describeHand(parseCards('2h 5h 9h Jh Ah Kd 3s')), 'Flush');
});
