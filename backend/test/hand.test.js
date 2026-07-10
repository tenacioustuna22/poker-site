import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hand } from '../src/game/hand.js';
import { parseCards } from '../src/game/cards.js';

// Deal order with button 0 (3 players): SB, BB, BTN, SB, BB, BTN, then flop x3, turn, river.
const rig = (str) => parseCards(str);

const threePlayers = () => [
  { id: 'btn', stack: 2000 },
  { id: 'sb', stack: 2000 },
  { id: 'bb', stack: 2000 },
];

const stack = (h, id) => h.players.find((p) => p.id === id).stack;

test('blinds are posted and preflop action starts left of BB', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  const state = h.getState();
  assert.equal(state.players.find((p) => p.id === 'sb').contributed, 10);
  assert.equal(state.players.find((p) => p.id === 'bb').contributed, 20);
  assert.equal(h.currentActorId(), 'btn');
});

test('fold-win: everyone folds, last player collects without showdown', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'fold' });
  h.act('sb', { type: 'fold' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.reason, 'folds');
  assert.deepEqual(h.result.winners, [{ playerId: 'bb', amount: 30 }]);
  assert.equal(stack(h, 'bb'), 2010);
});

test('BB has the option: can check or raise after everyone calls', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  assert.equal(h.currentActorId(), 'bb');
  const legal = h.legalActions('bb');
  assert.equal(legal.check, true);
  assert.ok(legal.raise);
  h.act('bb', { type: 'raise', to: 60 });
  assert.equal(h.currentActorId(), 'btn');
  assert.equal(h.street, 'preflop');
});

test('checked-down hand reaches showdown and best hand wins', () => {
  // sb=KK, bb=QQ, btn=AA; board bricks
  const deck = rig('Ks Qh As Kh Qd Ah  9s 8d 3c  Jh  4s');
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'check' });
  for (const street of ['flop', 'turn', 'river']) {
    assert.equal(h.street, street);
    h.act('sb', { type: 'check' });
    h.act('bb', { type: 'check' });
    h.act('btn', { type: 'check' });
  }
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.reason, 'showdown');
  assert.deepEqual(h.result.winners, [{ playerId: 'btn', amount: 60, hand: 'Pair' }]);
  assert.equal(stack(h, 'btn'), 2040);
});

test('postflop action starts left of the button', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'check' });
  assert.equal(h.street, 'flop');
  assert.equal(h.currentActorId(), 'sb');
});

test('all-in and calls run out the board automatically', () => {
  const deck = rig('Ks Qh As Kh Qd Ah  9s 8d 3c  Jh  4s');
  const players = [
    { id: 'btn', stack: 500 },
    { id: 'sb', stack: 500 },
    { id: 'bb', stack: 500 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('btn', { type: 'raise', to: 500 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'call' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.reason, 'showdown');
  assert.equal(h.board.length, 5);
  assert.equal(stack(h, 'btn'), 1500);
});

test('side pots: short stack wins main pot, second-best hand wins side pot', () => {
  // sb=QQ, bb=AA (short stack), btn=KK
  const deck = rig('Qs As Ks Qh Ah Kh  9s 8d 3c  Jh  4s');
  const players = [
    { id: 'btn', stack: 1000 },
    { id: 'sb', stack: 1000 },
    { id: 'bb', stack: 300 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('btn', { type: 'raise', to: 1000 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'call' });
  assert.equal(h.phase, 'complete');

  // main: 300*3=900 -> bb (AA); side: 700*2=1400 -> btn (KK)
  assert.equal(stack(h, 'bb'), 900);
  assert.equal(stack(h, 'btn'), 1400);
  assert.equal(stack(h, 'sb'), 0);
  assert.equal(h.result.pots.length, 2);
  assert.deepEqual(h.result.pots[0], { amount: 900, winners: ['bb'] });
  assert.deepEqual(h.result.pots[1], { amount: 1400, winners: ['btn'] });
});

test('chopped pot heads-up: board plays, stacks unchanged', () => {
  // HU deal order: seat1 first. Board is broadway with mixed suits -> both play the board.
  const deck = rig('2s 3h 2d 3c  Th Js Qd  Kc  Ad');
  const h = new Hand({
    players: [
      { id: 'button_sb', stack: 1000 },
      { id: 'big_blind', stack: 1000 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
    deck,
  });
  h.act('button_sb', { type: 'call' });
  h.act('big_blind', { type: 'check' });
  for (let i = 0; i < 3; i++) {
    h.act('big_blind', { type: 'check' });
    h.act('button_sb', { type: 'check' });
  }
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.winners.length, 2);
  assert.equal(stack(h, 'button_sb'), 1000);
  assert.equal(stack(h, 'big_blind'), 1000);
});

test('odd chip in a chop goes to the first winner left of the button', () => {
  // sb folds leaving 5 dead; bb and btn chop a 25-chip pot -> 13 to bb (closer to button's left)
  const deck = rig('2s 3h 2d 3c 4h 5c  Th Js Qd  Kc  Ad');
  const h = new Hand({
    players: [
      { id: 'btn', stack: 500 },
      { id: 'sb', stack: 500 },
      { id: 'bb', stack: 500 },
    ],
    button: 0,
    smallBlind: 5,
    bigBlind: 10,
    deck,
  });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'check' });
  for (let i = 0; i < 3; i++) {
    h.act('bb', { type: 'check' });
    h.act('btn', { type: 'check' });
  }
  assert.equal(h.phase, 'complete');
  assert.equal(stack(h, 'sb'), 495);
  assert.equal(stack(h, 'bb'), 503);
  assert.equal(stack(h, 'btn'), 502);
});

test('three-way chop splits the pot exactly', () => {
  const deck = rig('2s 3h 2d 3c 4h 5c  Th Js Qd  Kc  Ad');
  const players = [
    { id: 'btn', stack: 500 },
    { id: 'sb', stack: 500 },
    { id: 'bb', stack: 500 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 5, bigBlind: 10, deck });
  h.act('btn', { type: 'raise', to: 33 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'call' });
  for (let i = 0; i < 3; i++) {
    h.act('sb', { type: 'check' });
    h.act('bb', { type: 'check' });
    h.act('btn', { type: 'check' });
  }
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.winners.length, 3);
  assert.equal(stack(h, 'btn'), 500);
  assert.equal(stack(h, 'sb'), 500);
  assert.equal(stack(h, 'bb'), 500);
});

test('min-raise enforcement', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  assert.throws(() => h.act('btn', { type: 'raise', to: 30 }), /Minimum raise/);
  h.act('btn', { type: 'raise', to: 60 });
  assert.throws(() => h.act('sb', { type: 'raise', to: 80 }), /Minimum raise/);
  h.act('sb', { type: 'raise', to: 100 });
});

test('cannot check facing a bet; cannot call nothing', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  assert.throws(() => h.act('btn', { type: 'check' }), /Cannot check/);
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  assert.throws(() => h.act('bb', { type: 'call' }), /check instead/);
});

test('acting out of turn is rejected', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  assert.throws(() => h.act('sb', { type: 'fold' }), /Not your turn/);
});

test('raising more than your stack is rejected', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  assert.throws(() => h.act('btn', { type: 'raise', to: 99999 }), /more than your stack/);
});

test('short all-in raise does not reopen action for the original bettor', () => {
  const players = [
    { id: 'btn', stack: 2000 },
    { id: 'sb', stack: 2000 },
    { id: 'bb', stack: 130 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'raise', to: 100 });
  h.act('sb', { type: 'fold' });
  // bb all-in for 130: raise of 30 < min raise size (80) -> short all-in
  h.act('bb', { type: 'raise', to: 130 });
  assert.equal(h.currentActorId(), 'btn');
  const legal = h.legalActions('btn');
  assert.equal(legal.raise, false);
  assert.equal(legal.call, 30);
  assert.throws(() => h.act('btn', { type: 'raise', to: 300 }), /not been reopened/);
  h.act('btn', { type: 'call' });
  assert.equal(h.phase, 'complete');
});

test('short all-in: prior callers may only call the difference or fold', () => {
  const players = [
    { id: 'btn', stack: 2000 },
    { id: 'sb', stack: 2000 },
    { id: 'bb', stack: 130 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'raise', to: 100 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'raise', to: 130 });
  h.act('btn', { type: 'call' });
  const legalSb = h.legalActions('sb');
  assert.equal(legalSb.raise, false);
  assert.equal(legalSb.call, 30);
  h.act('sb', { type: 'call' });
  assert.equal(h.street, 'flop');
});

test('a full raise reopens action for earlier callers', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'raise', to: 100 });
  h.act('btn', { type: 'call' });
  const legalSb = h.legalActions('sb');
  assert.ok(legalSb.raise, 'sb should be able to re-raise after a full raise');
  h.act('sb', { type: 'raise', to: 300 });
  const legalBb = h.legalActions('bb');
  assert.ok(legalBb.raise, 'bb should be able to re-raise after a full raise');
});

test('blind all-in for less than the blind amount', () => {
  const players = [
    { id: 'btn', stack: 1000 },
    { id: 'sb', stack: 1000 },
    { id: 'bb', stack: 8 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20 });
  const bb = h.players.find((p) => p.id === 'bb');
  assert.equal(bb.allIn, true);
  assert.equal(bb.contributed, 8);
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  assert.equal(h.street, 'flop');
});

test('both blinds all-in from posting runs straight to showdown', () => {
  const players = [
    { id: 'btn', stack: 1000 },
    { id: 'sb', stack: 6 },
    { id: 'bb', stack: 9 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.reason, 'showdown');
});

test('chip conservation across a hand with an all-in', () => {
  const players = [
    { id: 'btn', stack: 777 },
    { id: 'sb', stack: 1234 },
    { id: 'bb', stack: 55 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'raise', to: 60 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'call' });
  while (h.phase === 'acting') {
    h.act(h.currentActorId(), { type: 'check' });
  }
  assert.equal(h.phase, 'complete');
  const total = h.players.reduce((s, p) => s + p.stack, 0);
  assert.equal(total, 777 + 1234 + 55);
});

test('hole cards are hidden from other viewers until showdown', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  const view = h.getState('sb');
  assert.equal(view.players.find((p) => p.id === 'sb').hole.length, 2);
  assert.equal(view.players.find((p) => p.id === 'btn').hole, null);
  assert.equal(view.players.find((p) => p.id === 'bb').hole, null);
});

const fourPlayers = () => [
  { id: 'btn', stack: 2000 },
  { id: 'sb', stack: 2000 },
  { id: 'bb', stack: 2000 },
  { id: 'utg', stack: 2000 },
];

test('straddle: UTG posts 2xBB blind, action opens next, straddler keeps the option', () => {
  const h = new Hand({ players: fourPlayers(), button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  assert.equal(h.straddler, 'utg');
  assert.equal(h.getState().players.find((p) => p.id === 'utg').contributed, 40);
  assert.equal(h.currentBet, 40);
  assert.equal(h.currentActorId(), 'btn');
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'call' });
  assert.equal(h.currentActorId(), 'utg', 'action returns to the straddler');
  const legal = h.legalActions('utg');
  assert.equal(legal.check, true);
  assert.ok(legal.raise, 'straddler has the option to raise');
  h.act('utg', { type: 'check' });
  assert.equal(h.street, 'flop');
  assert.equal(h.currentActorId(), 'sb', 'postflop order is unchanged');
});

test('straddle: min raise over the straddle is to 4xBB', () => {
  const h = new Hand({ players: fourPlayers(), button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  assert.equal(h.legalActions('btn').raise.minTo, 80);
  assert.throws(() => h.act('btn', { type: 'raise', to: 60 }), /Minimum raise is to 80/);
  h.act('btn', { type: 'raise', to: 80 });
  assert.equal(h.legalActions('sb').raise.minTo, 120);
});

test('straddle: folded to the straddler wins the blinds without a showdown', () => {
  const h = new Hand({ players: fourPlayers(), button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  h.act('btn', { type: 'fold' });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'fold' });
  assert.equal(h.phase, 'complete');
  assert.deepEqual(h.result.winners, [{ playerId: 'utg', amount: 70 }]);
  assert.equal(stack(h, 'utg'), 2030);
});

test('straddle is ignored heads-up and when UTG cannot cover it', () => {
  const hu = new Hand({
    players: [{ id: 'a', stack: 1000 }, { id: 'b', stack: 1000 }],
    button: 0, smallBlind: 10, bigBlind: 20, straddle: true,
  });
  assert.equal(hu.straddler, null);
  assert.equal(hu.currentBet, 20);

  const short = fourPlayers();
  short[3].stack = 30;
  const h = new Hand({ players: short, button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  assert.equal(h.straddler, null);
  assert.equal(h.currentBet, 20);
  assert.equal(h.currentActorId(), 'utg', 'without a straddle UTG acts first as usual');
});

test('straddle: chips conserved through a straddled all-in showdown', () => {
  const h = new Hand({ players: fourPlayers(), button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  h.act('btn', { type: 'raise', to: 2000 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'fold' });
  h.act('utg', { type: 'call' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 8000);
});

test('run it twice: unanimous all-in deals two boards and splits the pot', () => {
  // Heads-up deal order is BB first: b=KK, a=AA. Board 1 bricks (aces hold),
  // board 2 brings a king (trips take it).
  const deck = rig('Ks As Kd Ad  2c 7d 9h Jc 4s  Kc 5h 6s 8c 2s');
  const players = [
    { id: 'a', stack: 200, runItTwice: true },
    { id: 'b', stack: 200, runItTwice: true },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('a', { type: 'raise', to: 200 });
  h.act('b', { type: 'call' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.ranTwice, true);
  assert.equal(h.result.boards.length, 2);
  assert.notDeepEqual(h.result.boards[0], h.result.boards[1]);
  assert.equal(stack(h, 'a'), 200, 'aces take the first board');
  assert.equal(stack(h, 'b'), 200, 'kings spike the second');
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 400);
  assert.equal(h.result.pots.reduce((s, p) => s + p.amount, 0), 400);

  for (const w of h.result.winners) {
    assert.ok(!w.hand.includes(' / '), `${w.playerId} won one board, so one hand is named`);
  }
  assert.ok(
    h.getState('b').handLabel.includes(' / '),
    'the label under the cards describes both boards when they differ'
  );
});

test('run it twice needs everyone still in the pot opted in', () => {
  const deck = rig('Ks As Kd Ad  2c 7d 9h Jc 4s');
  const players = [
    { id: 'a', stack: 200, runItTwice: true },
    { id: 'b', stack: 200 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('a', { type: 'raise', to: 200 });
  h.act('b', { type: 'call' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.ranTwice, undefined);
  assert.equal(h.result.boards, undefined);
  assert.equal(stack(h, 'a'), 400);
});

test('run it twice: odd pot gives the extra cent to the first board', () => {
  // btn limps 5 then folds to the all-ins, leaving a 203 pot between sb (AA)
  // and bb (KK). First board bricks: sb takes ceil(203/2)=102, bb takes 101.
  const deck = rig('As Ks 2h Ad Kd 7d  3c 8d 9h Jc 4s  Kc 5h 6s 8c 2s');
  const players = [
    { id: 'btn', stack: 500 },
    { id: 'sb', stack: 99, runItTwice: true },
    { id: 'bb', stack: 99, runItTwice: true },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 1, bigBlind: 2, deck });
  h.act('btn', { type: 'raise', to: 5 });
  h.act('sb', { type: 'raise', to: 99 });
  h.act('bb', { type: 'call' });
  h.act('btn', { type: 'fold' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.ranTwice, true);
  assert.equal(stack(h, 'sb'), 102);
  assert.equal(stack(h, 'bb'), 101);
  assert.equal(stack(h, 'btn'), 495);
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 698);
  const bbShow = h.result.showdown.find((s) => s.playerId === 'bb');
  assert.ok(bbShow.hand.includes(' / '), 'different hands per run are both named');
});

test('an all-in called on the river runs once — nothing left to deal twice', () => {
  const deck = rig('Ks As Kd Ad  2c 7d 9h  Jc  4s');
  const players = [
    { id: 'a', stack: 200, runItTwice: true },
    { id: 'b', stack: 200, runItTwice: true },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('a', { type: 'call' });
  h.act('b', { type: 'check' });
  for (const _ of ['flop', 'turn']) {
    h.act('b', { type: 'check' });
    h.act('a', { type: 'check' });
  }
  h.act('b', { type: 'raise', to: 180 });
  h.act('a', { type: 'call' });
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.ranTwice, undefined);
  assert.equal(h.result.board.length, 5);
  assert.equal(stack(h, 'a'), 400);
});

test('run it twice from a mid-hand flip shares the dealt prefix', () => {
  const deck = rig('Ks As Kd Ad  2c 7d 9h  Jc 4s  8c 2s');
  const players = [
    { id: 'a', stack: 500, runItTwice: true },
    { id: 'b', stack: 500 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('a', { type: 'call' });
  h.act('b', { type: 'check' });
  h.setRunItTwice('b', true);
  h.act('b', { type: 'raise', to: 480 });
  h.act('a', { type: 'call' });
  assert.equal(h.result.ranTwice, true);
  assert.deepEqual(h.result.boards[0].slice(0, 3), h.result.boards[1].slice(0, 3), 'flop is shared');
  assert.notDeepEqual(h.result.boards[0].slice(3), h.result.boards[1].slice(3));
  assert.equal(stack(h, 'a'), 1000, 'aces hold on both runouts');
});
