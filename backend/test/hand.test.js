import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hand } from '../src/game/hand.js';
import { parseCards, cardToString } from '../src/game/cards.js';

// Deal order with button 0 (3 players): SB, BB, BTN, SB, BB, BTN, then flop x3, turn, river.
const rig = (str) => parseCards(str);

const threePlayers = () => [
  { id: 'btn', stack: 2000 },
  { id: 'sb', stack: 2000 },
  { id: 'bb', stack: 2000 },
];

const stack = (h, id) => h.players.find((p) => p.id === id).stack;

// All-in runouts are paced by the manager in production; tests pump the
// ticks (declining any run-it-twice offer unless they answer it themselves).
const settle = (h) => {
  if (h.phase === 'ritOffer') h.resolveRitTimeout();
  while (h.phase === 'runout') h.advanceRunout();
};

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
  // The BB's blind was only matched to the SB's 10, so 10 comes back as a
  // refund and the announced win is the 20 that was actually contested.
  assert.deepEqual(h.result.winners, [{ playerId: 'bb', amount: 20 }]);
  assert.equal(stack(h, 'bb'), 2010);
});

// "You won 12.00" when 10.00 of it was your own returned raise isn't a win.
// The announced amount is only what other people put in plus the winner's own
// called money — the uncalled tail of the final bet is a refund, not a prize.
test('a fold-win announces the pot without the uncalled raise', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'raise', to: 500 });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'fold' });
  assert.equal(h.phase, 'complete');
  // The BB's 20 is the high-water mark, so 480 of the 500 comes back and the
  // contested pot is SB 10 + BB 20 + the raiser's own matched 20.
  assert.deepEqual(h.result.winners, [{ playerId: 'btn', amount: 50 }]);
  assert.equal(stack(h, 'btn'), 2030, 'refund plus pot lands the same chips either way');
  assert.equal(h.getState('btn').pot, 50, 'the pot on display is the contested money');
});

// A raise that gets called and then re-raises everyone out: the called part
// counts as winnings (it left the stack and came back), only the tail is a refund.
test('called money still counts in the announced win', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'raise', to: 100 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'fold' });
  // Flop: sb checks, btn bets 300, sb folds.
  h.act('sb', { type: 'check' });
  h.act('btn', { type: 'raise', to: 300 });
  h.act('sb', { type: 'fold' });
  assert.equal(h.phase, 'complete');
  // Contested: sb 100 + bb 20 + btn's own called 100. The 300 flop bet comes back.
  assert.deepEqual(h.result.winners, [{ playerId: 'btn', amount: 220 }]);
  assert.equal(stack(h, 'btn'), 2120);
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
  assert.equal(h.phase, 'runout', 'multiway all-in runs out paced, without an offer');
  assert.equal(h.advanceRunout(), true);
  assert.equal(h.board.length, 3, 'first tick deals the flop');
  settle(h);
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
  settle(h);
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

test('min-raise enforcement: every raise must at least double the current bet', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  assert.throws(() => h.act('btn', { type: 'raise', to: 30 }), /Minimum raise is to 40/);
  h.act('btn', { type: 'raise', to: 60 });
  assert.equal(h.legalActions('sb').raise.minTo, 120, 'double the 60, not 60 plus the last increment');
  assert.throws(() => h.act('sb', { type: 'raise', to: 100 }), /Minimum raise is to 120/);
  h.act('sb', { type: 'raise', to: 120 });
  assert.equal(h.legalActions('bb').raise.minTo, 240, 'and it keeps doubling');
});

test('postflop: an opening bet needs only the big blind, a raise doubles it', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'check' });
  assert.equal(h.street, 'flop');
  assert.equal(h.legalActions('sb').raise.minTo, 20, 'opening bet: at least the big blind');
  h.act('sb', { type: 'raise', to: 50 });
  assert.equal(h.legalActions('bb').raise.minTo, 100, 'raising the 50 bet takes at least 100');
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
  // bb all-in for 130 over the 100: short of the full min raise (200)
  h.act('bb', { type: 'raise', to: 130 });
  assert.equal(h.currentActorId(), 'btn');
  const legal = h.legalActions('btn');
  assert.equal(legal.raise, false);
  assert.equal(legal.call, 30);
  assert.throws(() => h.act('btn', { type: 'raise', to: 300 }), /not been reopened/);
  h.act('btn', { type: 'call' });
  settle(h);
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
  settle(h);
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
  assert.equal(h.legalActions('sb').raise.minTo, 160, 'double the 80');
});

test('straddle: folded to the straddler wins the blinds without a showdown', () => {
  const h = new Hand({ players: fourPlayers(), button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  h.act('btn', { type: 'fold' });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'fold' });
  assert.equal(h.phase, 'complete');
  // The straddle's uncalled 20 above the BB comes back as a refund; the
  // announced win is the 50 that was contested. Same chips either way.
  assert.deepEqual(h.result.winners, [{ playerId: 'utg', amount: 50 }]);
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

test('straddle is ignored when UTG owes a missed blind', () => {
  const players = fourPlayers();
  players[3].deadBlind = true;
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  assert.equal(h.straddler, null);
  assert.equal(h.currentBet, 20);
  const utg = h.players.find((p) => p.id === 'utg');
  assert.equal(utg.contributed, 20, 'only the missed blind was posted');
});

test('straddle: chips conserved through a straddled all-in showdown', () => {
  const h = new Hand({ players: fourPlayers(), button: 0, smallBlind: 10, bigBlind: 20, straddle: true });
  h.act('btn', { type: 'raise', to: 2000 });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'fold' });
  h.act('utg', { type: 'call' });
  settle(h);
  assert.equal(h.phase, 'complete');
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 8000);
});

test('run it twice: a heads-up all-in offers the choice, unanimous twice splits the pot', () => {
  // Heads-up deal order is BB first: b=KK, a=AA. Board 1 bricks (aces hold),
  // board 2 brings a king (trips take it).
  const deck = rig('Ks As Kd Ad  2c 7d 9h Jc 4s  Kc 5h 6s 8c 2s');
  const players = [
    { id: 'a', stack: 200 },
    { id: 'b', stack: 200 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('a', { type: 'raise', to: 200 });
  h.act('b', { type: 'call' });
  assert.equal(h.phase, 'ritOffer');
  assert.throws(() => h.act('a', { type: 'fold' }), /not accepting actions/);
  assert.throws(() => h.respondRit('nobody', true), /Only players in the hand/);
  h.respondRit('a', true);
  assert.equal(h.phase, 'ritOffer', 'waits for both players');
  h.respondRit('b', true);
  assert.equal(h.phase, 'runout');
  while (h.phase === 'runout') h.advanceRunout();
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

test('any "run it once" answer — or the offer timing out — runs it once', () => {
  const once = new Hand({
    players: [{ id: 'a', stack: 200 }, { id: 'b', stack: 200 }],
    button: 0, smallBlind: 10, bigBlind: 20,
    deck: rig('Ks As Kd Ad  2c 7d 9h Jc 4s  Kc 5h 6s 8c 2s'),
  });
  once.act('a', { type: 'raise', to: 200 });
  once.act('b', { type: 'call' });
  once.respondRit('a', true);
  once.respondRit('b', false);
  assert.equal(once.phase, 'runout');
  while (once.phase === 'runout') once.advanceRunout();
  assert.equal(once.result.ranTwice, undefined);
  assert.equal(once.result.boards, undefined);
  assert.equal(stack(once, 'a'), 400);

  const timedOut = new Hand({
    players: [{ id: 'a', stack: 200 }, { id: 'b', stack: 200 }],
    button: 0, smallBlind: 10, bigBlind: 20,
    deck: rig('Ks As Kd Ad  2c 7d 9h Jc 4s  Kc 5h 6s 8c 2s'),
  });
  timedOut.act('a', { type: 'raise', to: 200 });
  timedOut.act('b', { type: 'call' });
  timedOut.respondRit('a', true);
  timedOut.resolveRitTimeout();
  assert.equal(timedOut.phase, 'runout');
  while (timedOut.phase === 'runout') timedOut.advanceRunout();
  assert.equal(timedOut.result.ranTwice, undefined);
  assert.equal(stack(timedOut, 'a'), 400);
});

test('run it twice: odd pot gives the extra cent to the first board', () => {
  // btn limps 5 then folds to the all-ins, leaving a 203 pot between sb (AA)
  // and bb (KK). First board bricks: sb takes ceil(203/2)=102, bb takes 101.
  const deck = rig('As Ks 2h Ad Kd 7d  3c 8d 9h Jc 4s  Kc 5h 6s 8c 2s');
  const players = [
    { id: 'btn', stack: 500 },
    { id: 'sb', stack: 99 },
    { id: 'bb', stack: 99 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 1, bigBlind: 2, deck });
  h.act('btn', { type: 'raise', to: 5 });
  h.act('sb', { type: 'raise', to: 99 });
  h.act('bb', { type: 'call' });
  h.act('btn', { type: 'fold' });
  assert.equal(h.phase, 'ritOffer', 'the fold leaves two all-in players, so they get the choice');
  h.respondRit('sb', true);
  h.respondRit('bb', true);
  while (h.phase === 'runout') h.advanceRunout();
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
    { id: 'a', stack: 200 },
    { id: 'b', stack: 200 },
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

test('running it twice after a flop all-in shares the dealt prefix', () => {
  const deck = rig('Ks As Kd Ad  2c 7d 9h  Jc 4s  8c 2s');
  const players = [
    { id: 'a', stack: 500 },
    { id: 'b', stack: 500 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck });
  h.act('a', { type: 'call' });
  h.act('b', { type: 'check' });
  h.act('b', { type: 'raise', to: 480 });
  h.act('a', { type: 'call' });
  assert.equal(h.phase, 'ritOffer');
  h.respondRit('a', true);
  h.respondRit('b', true);
  while (h.phase === 'runout') h.advanceRunout();
  assert.equal(h.result.ranTwice, true);
  assert.deepEqual(h.result.boards[0].slice(0, 3), h.result.boards[1].slice(0, 3), 'flop is shared');
  assert.notDeepEqual(h.result.boards[0].slice(3), h.result.boards[1].slice(3));
  assert.equal(stack(h, 'a'), 1000, 'aces hold on both runouts');
});

test('seven-deuce game: winning with 7-2 collects a big blind from everyone', () => {
  // Deal order sb, bb, btn: the button bluffs everyone off the pot with 7-2.
  const deck = rig('As Ks 7h Ad Kd 2c  3s 8d 9c Jh 4d');
  const players = [
    { id: 'btn', stack: 500 },
    { id: 'sb', stack: 500 },
    { id: 'bb', stack: 30 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck, sevenDeuce: true });
  h.act('btn', { type: 'raise', to: 60 });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'fold' });
  assert.equal(h.phase, 'complete');

  assert.equal(h.result.bounties.length, 1);
  const b = h.result.bounties[0];
  assert.equal(b.playerId, 'btn');
  assert.deepEqual(b.hole, ['7h', '2c']);
  assert.equal(b.total, 30, 'a full blind from sb, the short bb pays what they have left');
  assert.deepEqual(b.from, [{ playerId: 'sb', amount: 20 }, { playerId: 'bb', amount: 10 }]);
  assert.equal(stack(h, 'btn'), 560);
  assert.equal(stack(h, 'sb'), 470);
  assert.equal(stack(h, 'bb'), 0);
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 1030, 'bounties conserve chips');
});

// Suited seven-deuce used to pay nothing. It counts now, and it must collect
// on exactly the same terms as the offsuit hand above — same bounty, same
// chips moved, same total on the table afterwards.
test('seven-deuce game: suited 7-2 collects the same as offsuit', () => {
  const deck = rig('As Ks 7h Ad Kd 2h  3s 8d 9c Jh 4d');
  const players = [
    { id: 'btn', stack: 500 },
    { id: 'sb', stack: 500 },
    { id: 'bb', stack: 500 },
  ];
  const h = new Hand({ players, button: 0, smallBlind: 10, bigBlind: 20, deck, sevenDeuce: true });
  h.act('btn', { type: 'raise', to: 60 });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'fold' });
  assert.equal(h.phase, 'complete');

  assert.equal(h.result.bounties.length, 1, 'suited 7-2 pays');
  const b = h.result.bounties[0];
  assert.equal(b.playerId, 'btn');
  assert.deepEqual(b.hole, ['7h', '2h'], 'both hearts');
  assert.equal(b.total, 40, 'a full big blind from each of the other two');
  assert.deepEqual(b.from, [{ playerId: 'sb', amount: 20 }, { playerId: 'bb', amount: 20 }]);
  assert.equal(stack(h, 'btn'), 570);
  assert.equal(stack(h, 'sb'), 470);
  assert.equal(stack(h, 'bb'), 460);
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 1500, 'bounties conserve chips');
});

test('seven-deuce game: no bounty when the game is off, or when the 7-2 does not win', () => {
  const off = new Hand({
    players: [{ id: 'btn', stack: 500 }, { id: 'sb', stack: 500 }, { id: 'bb', stack: 500 }],
    button: 0, smallBlind: 10, bigBlind: 20,
    deck: rig('As Ks 7h Ad Kd 2c  3s 8d 9c Jh 4d'),
  });
  off.act('btn', { type: 'raise', to: 60 });
  off.act('sb', { type: 'fold' });
  off.act('bb', { type: 'fold' });
  assert.equal(off.result.bounties, undefined, 'game off: no bounty');

  const lost = new Hand({
    players: [{ id: 'btn', stack: 500 }, { id: 'sb', stack: 500 }, { id: 'bb', stack: 500 }],
    button: 0, smallBlind: 10, bigBlind: 20,
    deck: rig('7s Ks As 2d Kd Ad  3s 8d 9c Jh 4d'), sevenDeuce: true,
  });
  lost.act('btn', { type: 'raise', to: 60 });
  lost.act('sb', { type: 'fold' });
  lost.act('bb', { type: 'fold' });
  assert.equal(lost.result.bounties, undefined, 'the 7-2 folded; the winner had aces');
});

test('an uncalled all-in excess returns to the bettor the moment the round closes', () => {
  const h = new Hand({
    players: [
      { id: 'big', stack: 3000 },
      { id: 'small', stack: 1000 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
  });
  h.act('big', { type: 'raise', to: 3000 });
  h.act('small', { type: 'call' });
  assert.equal(stack(h, 'big'), 2000, 'the 2000 nobody could call came straight back');
  assert.equal(h.getState().pot, 2000, 'only contested chips sit in the pot');
  settle(h);
  assert.equal(h.phase, 'complete');
  assert.equal(stack(h, 'big') + stack(h, 'small'), 4000);
});

test('a river bet called short by an all-in refunds the excess before showdown', () => {
  // Heads-up, button 0: deal order is bb, big, bb, big. big holds AA, bb KK.
  const h = new Hand({
    players: [
      { id: 'big', stack: 2000 },
      { id: 'bb', stack: 500 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
    deck: rig('Ks As Kh Ah  2c 7d 9h  3s  5c'),
  });
  h.act('big', { type: 'call' });
  h.act('bb', { type: 'check' });
  for (const street of ['flop', 'turn', 'river']) {
    assert.equal(h.street, street);
    h.act('bb', { type: 'check' });
    if (street !== 'river') h.act('big', { type: 'check' });
  }
  h.act('big', { type: 'raise', to: 1000 });
  h.act('bb', { type: 'call' }); // all-in for the 480 behind
  assert.equal(h.phase, 'complete');
  assert.equal(h.result.pots.reduce((s, p) => s + p.amount, 0), 1000, 'refund left the pot at 2×500');
  assert.equal(stack(h, 'big'), 2500, 'aces win the called 500, excess returned');
  assert.equal(stack(h, 'bb'), 0);
});

test('a missed blind posts live: in the pot and credited toward calling', () => {
  const h = new Hand({
    players: [
      { id: 'btn', stack: 2000, deadBlind: true },
      { id: 'sb', stack: 2000 },
      { id: 'bb', stack: 2000 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
  });
  assert.equal(stack(h, 'btn'), 1980);
  const btn = h.getState().players.find((p) => p.id === 'btn');
  assert.equal(btn.contributed, 20);
  assert.equal(btn.streetContributed, 20, 'the post counts toward the call');
  assert.equal(btn.deadBlind, true);
  assert.equal(h.getState().pot, 50);
  const acts = h.legalActions('btn');
  assert.equal(acts.call, false, 'nothing more owed');
  assert.equal(acts.check, true, 'the post covers the big blind');
  assert.ok(acts.raise, 'the option to raise stays open');

  h.act('btn', { type: 'check' });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'check' });
  assert.equal(h.getState().street, 'flop', 'the posted blind played as a live call');
  assert.equal(h.getState().pot, 50);
  assert.equal(stack(h, 'btn') + stack(h, 'sb') + stack(h, 'bb') + h.getState().pot, 6000);
});

test('players posting a real blind this hand never ante on top', () => {
  const h = new Hand({
    players: [
      { id: 'btn', stack: 2000 },
      { id: 'sb', stack: 2000, deadBlind: true },
      { id: 'bb', stack: 2000, deadBlind: true },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
  });
  assert.equal(h.getState().pot, 30, 'just the blinds');
  assert.equal(h.getState().players.find((p) => p.id === 'bb').deadBlind, false);
});

// Showing cards is a courtesy for when the betting is over: refused while
// anyone can still bet, open to anyone dealt in once it completes — folded
// players especially, since the dimmed cards in their corner are exactly
// what they'll want to flash. One card or both, and only the chosen slots
// go out to the table.
test('cards can be shown to the table once the hand is over, one or both', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  assert.throws(() => h.showCards('btn', [0]), /once the betting is over/);
  h.act('btn', { type: 'fold' });
  h.act('sb', { type: 'fold' });
  assert.equal(h.phase, 'complete');

  // The folded button shows one card; only that slot reaches other viewers.
  const btnHole = h.getState('btn').players.find((p) => p.id === 'btn').hole;
  const revealed = h.showCards('btn', [1]);
  assert.deepEqual(revealed, [btnHole[1]]);
  const seenByBb = h.getState('bb').players.find((p) => p.id === 'btn');
  assert.equal(seenByBb.hole, null, 'the full hand stays private');
  assert.deepEqual(seenByBb.shown, [null, btnHole[1]]);

  // Showing the same card again reveals nothing new; adding the other works.
  assert.deepEqual(h.showCards('btn', [1]), []);
  assert.deepEqual(h.showCards('btn', [0]), [btnHole[0]]);
  assert.deepEqual(
    h.getState('sb').players.find((p) => p.id === 'btn').shown,
    btnHole
  );

  // The winner can show too, and junk indices are refused.
  assert.equal(h.showCards('bb', [0, 1]).length, 2);
  assert.throws(() => h.showCards('bb', [3]), /Pick a card/);
});

// Once everyone is all-in nothing can be influenced, so showing opens up
// before the board finishes: through the run-it-twice offer and the runout,
// not just the completed hand.
test('all-in players can show before the runout finishes', () => {
  const h = new Hand({
    players: [
      { id: 'button_sb', stack: 2000 },
      { id: 'bb', stack: 2000 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
  });
  h.act('button_sb', { type: 'raise', to: 2000 });
  h.act('bb', { type: 'call' });
  assert.equal(h.phase, 'ritOffer');

  const bbHole = h.getState('bb').players.find((p) => p.id === 'bb').hole;
  assert.deepEqual(h.showCards('bb', [0]), [bbHole[0]], 'showing opens with the all-in');
  assert.deepEqual(
    h.getState('button_sb').players.find((p) => p.id === 'bb').shown,
    [bbHole[0], null],
    'the shown card reaches the other player mid-offer'
  );

  h.resolveRitTimeout();
  assert.equal(h.phase, 'runout');
  assert.equal(h.showCards('bb', [1]).length, 1, 'and stays open through the runout');
  while (h.phase !== 'complete') h.advanceRunout();
});

// Both run-it-twice boards play for both players: every half-pot chops, and
// nobody's stack moves by a cent. The chop math routes through the same
// distribution as a single-run chop, but a double chop stacks two roundings
// on top of each other, so it gets pinned explicitly.
test('run it twice where both boards chop returns every stack unchanged', () => {
  // HU deal order seat1 first: bb gets 2s 2d, button 3h 3c. Both runouts come
  // broadway — the board plays twice, for both players.
  const deck = rig('2s 3h 2d 3c  Th Js Qd Kc Ad  Td Jc Qh Ks Ac');
  const h = new Hand({
    players: [
      { id: 'button_sb', stack: 200 },
      { id: 'big_blind', stack: 200 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
    deck,
  });
  h.act('button_sb', { type: 'raise', to: 200 });
  h.act('big_blind', { type: 'call' });
  h.respondRit('button_sb', true);
  h.respondRit('big_blind', true);
  while (h.phase === 'runout') h.advanceRunout();

  assert.equal(h.phase, 'complete');
  assert.equal(h.result.ranTwice, true);
  assert.equal(stack(h, 'button_sb'), 200, 'a double chop moves nothing');
  assert.equal(stack(h, 'big_blind'), 200);
  assert.equal(h.result.pots.reduce((s, p) => s + p.amount, 0), 400);
  for (const pot of h.result.pots) {
    assert.deepEqual([...pot.winners].sort(), ['big_blind', 'button_sb'], 'every half-pot chopped');
  }
});

// The 75/25: scoop one board, chop the other. The scooper takes their whole
// half-pot plus half of the chopped one — three quarters all told.
test('run it twice: scooping one board and chopping the other pays 75/25', () => {
  // HU deal order seat1 first: b gets KK, a (button) gets AA. The first
  // runout bricks — aces scoop that half. The second comes broadway, the
  // board plays for both, and that half chops.
  const deck = rig('Ks As Kd Ad  2c 7d 9h Jc 4s  Th Jd Qd Kc Ac');
  const h = new Hand({
    players: [
      { id: 'a', stack: 200 },
      { id: 'b', stack: 200 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
    deck,
  });
  h.act('a', { type: 'raise', to: 200 });
  h.act('b', { type: 'call' });
  h.respondRit('a', true);
  h.respondRit('b', true);
  while (h.phase === 'runout') h.advanceRunout();

  assert.equal(h.phase, 'complete');
  assert.equal(h.result.ranTwice, true);
  assert.equal(stack(h, 'a'), 300, 'the scooper takes 75% of the 400 pot');
  assert.equal(stack(h, 'b'), 100, 'the chopper keeps their quarter');
  assert.equal(h.players.reduce((s, p) => s + p.stack, 0), 400);

  const won = Object.fromEntries(h.result.winners.map((w) => [w.playerId, w.amount]));
  assert.deepEqual(won, { a: 300, b: 100 });
});

// The would-be run-out is a curiosity shown to one player on request. It must
// never touch what actually happened: not the board, not the result, not the
// deck the next street would have come off.
test('the would-be run-out completes the board without changing the hand', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'fold' });
  h.act('sb', { type: 'fold' });

  assert.equal(h.phase, 'complete');
  assert.equal(h.result.reason, 'folds');
  assert.equal(h.board.length, 0, 'the real board never grew');
  assert.deepEqual(h.result.board, [], 'the recorded result stayed empty');

  assert.equal(h.wouldBeBoard.length, 5, 'the curiosity runs to five cards');
  assert.equal(new Set(h.wouldBeBoard).size, 5, 'and deals no card twice');
});

test('a run-out from the flop keeps the cards already out', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'check' });
  assert.equal(h.board.length, 3, 'the flop is out');
  const flop = h.board.map(cardToString);

  h.act('sb', { type: 'check' });
  h.act('bb', { type: 'raise', to: 100 });
  h.act('btn', { type: 'fold' });
  h.act('sb', { type: 'fold' });

  assert.equal(h.board.length, 3, 'the real board still stops at the flop');
  assert.equal(h.wouldBeBoard.length, 5);
  assert.deepEqual(h.wouldBeBoard.slice(0, 3), flop, 'the flop that was dealt is kept');
});

test('a hand that reached the river offers no run-out', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  h.act('btn', { type: 'call' });
  h.act('sb', { type: 'call' });
  h.act('bb', { type: 'check' });
  for (const street of [0, 1, 2]) {
    h.act('sb', { type: 'check' });
    h.act('bb', { type: 'check' });
    if (street < 2) h.act('btn', { type: 'check' });
  }
  if (h.phase !== 'complete') {
    h.act('btn', { type: 'fold' });
  }
  assert.equal(h.board.length, 5, 'the board ran out for real');
  assert.equal(h.wouldBeBoard, null, 'so there is nothing hypothetical to show');
});

test('the felt is told what each player just did, and forgets at the next street', () => {
  const h = new Hand({ players: threePlayers(), button: 0, smallBlind: 10, bigBlind: 20 });
  const seen = (id) => h.getState().players.find((p) => p.id === id).lastAction;

  assert.equal(seen('btn'), null, 'nobody has acted yet');

  h.act('btn', { type: 'raise', to: 60 });
  assert.deepEqual(seen('btn'), { action: 'raise', amount: 60 }, 'over the top of the blind is a raise');

  // Checked mid-street on purpose: the action that ends a street clears the
  // board in the same breath, so the last player to act can never be read.
  h.act('sb', { type: 'fold' });
  assert.deepEqual(seen('sb'), { action: 'fold' });
  assert.equal(h.street, 'preflop', 'the street is still running');

  h.act('bb', { type: 'call' });
  assert.equal(h.street, 'flop', 'that closed the street');

  // The flop turns the page: last street's actions are no longer news.
  assert.equal(seen('btn'), null, 'the new street starts silent');
  assert.equal(seen('bb'), null);

  h.act('bb', { type: 'check' });
  assert.deepEqual(seen('bb'), { action: 'check' });

  // Opening a street is a bet, not a raise — the word players actually use.
  h.act('btn', { type: 'raise', to: 40 });
  assert.deepEqual(seen('btn'), { action: 'bet', amount: 40 });
});

test('a call that puts the last chip in reads as all-in, not call', () => {
  const h = new Hand({
    players: [
      { id: 'btn', stack: 2000 },
      { id: 'sb', stack: 2000 },
      { id: 'bb', stack: 100 },
    ],
    button: 0,
    smallBlind: 10,
    bigBlind: 20,
  });
  h.act('btn', { type: 'raise', to: 500 });
  h.act('sb', { type: 'fold' });
  h.act('bb', { type: 'call' });
  const bb = h.getState().players.find((p) => p.id === 'bb');
  assert.equal(bb.allIn, true);
  assert.equal(bb.lastAction.action, 'allin', 'the felt says all-in when the stack is gone');
});
