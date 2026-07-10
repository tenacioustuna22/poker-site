import { shuffledDeck, cardToString } from './cards.js';
import { evaluateHand, describeHand } from './evaluator.js';
import { buildPots, distributePots } from './pots.js';

const STREET_DEALS = { flop: 3, turn: 1, river: 1 };

export class Hand {
  constructor({ players, button, smallBlind, bigBlind, deck, straddle = false }) {
    if (players.length < 2) throw new Error('A hand needs at least 2 players');
    for (const p of players) {
      if (!Number.isInteger(p.stack) || p.stack <= 0) {
        throw new Error(`Player ${p.id} must have a positive integer stack`);
      }
    }
    if (deck && deck.length < players.length * 2 + 5) {
      throw new Error('Injected deck is too small for this hand');
    }

    this.players = players.map((p) => ({
      id: p.id,
      stack: p.stack,
      hole: [],
      contributed: 0,
      streetContributed: 0,
      folded: false,
      allIn: false,
      needsAction: false,
      runItTwice: Boolean(p.runItTwice),
    }));
    this.button = button;
    this.smallBlind = smallBlind;
    this.bigBlind = bigBlind;
    this.deck = deck ? [...deck] : shuffledDeck();
    this.board = [];
    this.street = 'preflop';
    this.phase = 'acting';
    this.events = [];
    this.result = null;

    this.currentBet = 0;
    this.minRaiseSize = bigBlind;
    this.actedSinceFullRaise = new Set();
    this.actor = -1;
    this.straddler = null;
    this.secondBoard = null;

    this.#start(straddle);
  }

  #start(straddle) {
    const n = this.players.length;
    const sbIdx = n === 2 ? this.button : (this.button + 1) % n;
    const bbIdx = (sbIdx + 1) % n;

    this.#postBlind(sbIdx, this.smallBlind, 'small blind');
    this.#postBlind(bbIdx, this.bigBlind, 'big blind');
    this.currentBet = this.bigBlind;

    // A live straddle is a third blind of 2×BB from under the gun: action
    // opens on the next player and the straddler keeps the option, exactly
    // like the BB does in an unstraddled pot. Requires a full straddle —
    // short stacks and heads-up pots play normally.
    let lastToAct = bbIdx;
    const utgIdx = (bbIdx + 1) % n;
    if (straddle && n >= 3 && this.players[utgIdx].stack >= this.bigBlind * 2) {
      this.#postBlind(utgIdx, this.bigBlind * 2, 'straddle');
      this.straddler = this.players[utgIdx].id;
      this.currentBet = this.bigBlind * 2;
      this.minRaiseSize = this.bigBlind * 2;
      lastToAct = utgIdx;
    }

    for (let i = 0; i < n; i++) {
      const seat = (bbIdx + 1 + i) % n;
      const p = this.players[seat];
      if (!p.allIn) p.needsAction = true;
    }

    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < n; i++) {
        const p = this.players[(this.button + 1 + i) % n];
        p.hole.push(this.deck.shift());
      }
    }

    this.actor = this.#nextActor(lastToAct);
    if (this.actor === -1) this.#finishStreet();
  }

  #pay(p, amount) {
    p.stack -= amount;
    p.contributed += amount;
    p.streetContributed += amount;
    if (p.stack === 0) p.allIn = true;
  }

  #postBlind(idx, amount, label) {
    const p = this.players[idx];
    const paid = Math.min(p.stack, amount);
    this.#pay(p, paid);
    this.events.push({ type: 'blind', playerId: p.id, label, amount: paid });
  }

  #nextActor(fromIdx) {
    const n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const idx = (fromIdx + i) % n;
      const p = this.players[idx];
      if (p.needsAction && !p.folded && !p.allIn) return idx;
    }
    return -1;
  }

  #isActive(p) {
    return !p.folded && !p.allIn;
  }

  #activePlayers() {
    return this.players.filter((p) => this.#isActive(p));
  }

  #unfoldedPlayers() {
    return this.players.filter((p) => !p.folded);
  }

  #totalPot() {
    return this.players.reduce((sum, p) => sum + p.contributed, 0);
  }

  legalActions(playerId) {
    if (this.phase !== 'acting') return null;
    const p = this.players[this.actor];
    if (!p || p.id !== playerId) return null;

    const toCall = Math.min(this.currentBet - p.streetContributed, p.stack);
    const maxRaiseTo = p.streetContributed + p.stack;
    const canRaise =
      maxRaiseTo > this.currentBet && !this.actedSinceFullRaise.has(p.id);

    return {
      fold: true,
      check: toCall === 0,
      call: toCall > 0 ? toCall : false,
      raise: canRaise
        ? {
            minTo: Math.min(this.currentBet + this.minRaiseSize, maxRaiseTo),
            maxTo: maxRaiseTo,
          }
        : false,
    };
  }

  act(playerId, action) {
    if (this.phase !== 'acting') throw new Error('Hand is not accepting actions');
    const p = this.players[this.actor];
    if (!p || p.id !== playerId) throw new Error('Not your turn');

    const toCall = this.currentBet - p.streetContributed;

    switch (action.type) {
      case 'fold': {
        p.folded = true;
        p.needsAction = false;
        this.events.push({ type: 'action', playerId, action: 'fold', street: this.street });
        break;
      }
      case 'check': {
        if (toCall > 0) throw new Error('Cannot check facing a bet');
        p.needsAction = false;
        this.actedSinceFullRaise.add(p.id);
        this.events.push({ type: 'action', playerId, action: 'check', street: this.street });
        break;
      }
      case 'call': {
        if (toCall <= 0) throw new Error('Nothing to call — check instead');
        const paid = Math.min(toCall, p.stack);
        this.#pay(p, paid);
        p.needsAction = false;
        this.actedSinceFullRaise.add(p.id);
        this.events.push({ type: 'action', playerId, action: 'call', amount: paid, street: this.street });
        break;
      }
      case 'raise': {
        const to = action.to;
        const maxRaiseTo = p.streetContributed + p.stack;
        if (!Number.isInteger(to)) throw new Error('Raise amount must be an integer');
        if (to <= this.currentBet) throw new Error('Raise must exceed the current bet');
        if (to > maxRaiseTo) throw new Error('Cannot raise more than your stack');
        if (this.actedSinceFullRaise.has(p.id)) {
          throw new Error('Action has not been reopened — you can only call or fold');
        }
        const fullMinTo = this.currentBet + this.minRaiseSize;
        const isAllIn = to === maxRaiseTo;
        if (to < fullMinTo && !isAllIn) {
          throw new Error(`Minimum raise is to ${fullMinTo}`);
        }

        const isFullRaise = to >= fullMinTo;
        this.#pay(p, to - p.streetContributed);

        if (isFullRaise) {
          this.minRaiseSize = to - this.currentBet;
          this.actedSinceFullRaise = new Set();
        }
        this.actedSinceFullRaise.add(p.id);
        for (const other of this.players) {
          if (other !== p && this.#isActive(other) && other.streetContributed < to) {
            other.needsAction = true;
          }
        }
        this.currentBet = to;
        p.needsAction = false;
        this.events.push({ type: 'action', playerId, action: 'raise', to, street: this.street });
        break;
      }
      default:
        throw new Error(`Unknown action: ${action.type}`);
    }

    if (this.#unfoldedPlayers().length === 1) {
      this.#winByFolds();
      return;
    }

    this.actor = this.#nextActor(this.actor);
    if (this.actor === -1) this.#finishStreet();
  }

  // A standing preference, not a mid-all-in negotiation: it can be flipped
  // any time before the runout starts, and only a unanimous field runs twice.
  setRunItTwice(playerId, on) {
    const p = this.players.find((x) => x.id === playerId);
    if (p && this.phase === 'acting') p.runItTwice = Boolean(on);
  }

  #finishStreet() {
    if (this.street === 'river') {
      this.#showdown();
      return;
    }

    const bettingPossible = this.#activePlayers().length > 1;

    if (!bettingPossible) {
      const unfolded = this.#unfoldedPlayers();
      const remaining = 5 - this.board.length;
      if (
        unfolded.length >= 2 &&
        remaining > 0 &&
        unfolded.every((p) => p.runItTwice) &&
        this.deck.length >= remaining * 2
      ) {
        this.#runItTwice(remaining);
        return;
      }
    }
    while (this.street !== 'river') {
      this.#dealNextStreet();
      if (bettingPossible) break;
    }

    if (!bettingPossible) {
      this.#showdown();
      return;
    }

    this.currentBet = 0;
    this.minRaiseSize = this.bigBlind;
    this.actedSinceFullRaise = new Set();
    for (const p of this.players) {
      p.streetContributed = 0;
      p.needsAction = this.#isActive(p);
    }
    this.actor = this.#nextActor(this.button);
    if (this.actor === -1) this.#finishStreet();
  }

  #dealNextStreet(run) {
    const order = ['preflop', 'flop', 'turn', 'river'];
    this.street = order[order.indexOf(this.street) + 1];
    const dealt = this.deck.splice(0, STREET_DEALS[this.street]);
    this.board.push(...dealt);
    this.events.push({
      type: 'street',
      street: this.street,
      ...(run ? { run } : {}),
      cards: dealt.map(cardToString),
      board: this.board.map(cardToString),
    });
  }

  #orderFromButton() {
    const n = this.players.length;
    const order = [];
    for (let i = 1; i <= n; i++) order.push(this.players[(this.button + i) % n].id);
    return order;
  }

  #winByFolds() {
    const winner = this.#unfoldedPlayers()[0];
    const total = this.#totalPot();
    winner.stack += total;
    this.phase = 'complete';
    this.result = {
      reason: 'folds',
      board: this.board.map(cardToString),
      winners: [{ playerId: winner.id, amount: total }],
      pots: [{ amount: total, winners: [winner.id] }],
    };
    this.events.push({ type: 'win', playerId: winner.id, amount: total, reason: 'folds' });
  }

  #showdown() {
    const pots = buildPots(this.players);
    const scores = new Map();
    const hands = new Map();
    for (const p of this.#unfoldedPlayers()) {
      const evaled = evaluateHand([...p.hole, ...this.board]);
      scores.set(p.id, evaled.score);
      hands.set(p.id, evaled);
    }

    const { winnings, potResults } = distributePots(pots, scores, this.#orderFromButton());

    for (const p of this.players) {
      const won = winnings.get(p.id);
      if (won) p.stack += won;
    }

    this.phase = 'complete';
    this.result = {
      reason: 'showdown',
      board: this.board.map(cardToString),
      winners: [...winnings.entries()].map(([playerId, amount]) => ({
        playerId,
        amount,
        hand: hands.get(playerId)?.name,
      })),
      pots: potResults,
      showdown: this.#unfoldedPlayers().map((p) => ({
        playerId: p.id,
        hole: p.hole.map(cardToString),
        hand: hands.get(p.id)?.name,
      })),
    };
    this.events.push({ type: 'showdown', result: this.result });
  }

  // Deal the rest of the board twice from the same stub and settle each pot
  // half per runout; the first board takes each pot's odd cent. Winner and
  // hand names merge across runs for a single result the UI and stats read
  // like any other showdown.
  #runItTwice(remaining) {
    while (this.street !== 'river') this.#dealNextStreet(1);
    const board1 = [...this.board];
    const second = this.deck.splice(0, remaining);
    const board2 = [...board1.slice(0, board1.length - remaining), ...second];
    this.secondBoard = board2;
    this.events.push({
      type: 'street',
      street: 'river',
      run: 2,
      cards: second.map(cardToString),
      board: board2.map(cardToString),
    });

    const unfolded = this.#unfoldedPlayers();
    const evalOn = (board) => {
      const scores = new Map();
      const hands = new Map();
      for (const p of unfolded) {
        const e = evaluateHand([...p.hole, ...board]);
        scores.set(p.id, e.score);
        hands.set(p.id, e);
      }
      return { scores, hands };
    };
    const r1 = evalOn(board1);
    const r2 = evalOn(board2);

    const pots = buildPots(this.players);
    const fromButton = this.#orderFromButton();
    const dA = distributePots(pots.map((p) => ({ ...p, amount: Math.ceil(p.amount / 2) })), r1.scores, fromButton);
    const dB = distributePots(pots.map((p) => ({ ...p, amount: Math.floor(p.amount / 2) })), r2.scores, fromButton);

    const totals = new Map();
    for (const [id, amt] of dA.winnings) totals.set(id, (totals.get(id) ?? 0) + amt);
    for (const [id, amt] of dB.winnings) totals.set(id, (totals.get(id) ?? 0) + amt);
    for (const p of this.players) {
      const won = totals.get(p.id);
      if (won) p.stack += won;
    }

    const bothNames = (id) => {
      const a = r1.hands.get(id)?.name;
      const b = r2.hands.get(id)?.name;
      return a === b ? a : `${a} / ${b}`;
    };
    // A winner's line credits only the board(s) they actually took.
    const winnerName = (id) => {
      const a = dA.winnings.has(id) ? r1.hands.get(id)?.name : null;
      const b = dB.winnings.has(id) ? r2.hands.get(id)?.name : null;
      return a && b ? (a === b ? a : `${a} / ${b}`) : (a ?? b);
    };

    this.phase = 'complete';
    this.result = {
      reason: 'showdown',
      ranTwice: true,
      board: board1.map(cardToString),
      boards: [board1.map(cardToString), board2.map(cardToString)],
      winners: [...totals.entries()].map(([playerId, amount]) => ({
        playerId,
        amount,
        hand: winnerName(playerId),
      })),
      pots: [...dA.potResults, ...dB.potResults],
      showdown: unfolded.map((p) => ({
        playerId: p.id,
        hole: p.hole.map(cardToString),
        hand: bothNames(p.id),
      })),
    };
    this.events.push({ type: 'showdown', result: this.result });
  }

  currentActorId() {
    return this.phase === 'acting' ? this.players[this.actor]?.id ?? null : null;
  }

  #labelFor(viewer) {
    if (!viewer || viewer.folded || viewer.hole.length !== 2) return null;
    const first = describeHand([...viewer.hole, ...this.board]);
    if (!this.secondBoard) return first;
    const second = describeHand([...viewer.hole, ...this.secondBoard]);
    return first === second ? first : `${first} / ${second}`;
  }

  getState(viewerId) {
    const viewer = this.players.find((p) => p.id === viewerId);
    return {
      handLabel: this.#labelFor(viewer),
      street: this.street,
      phase: this.phase,
      straddler: this.straddler,
      board: this.board.map(cardToString),
      pot: this.#totalPot(),
      currentBet: this.currentBet,
      actor: this.currentActorId(),
      players: this.players.map((p) => ({
        id: p.id,
        stack: p.stack,
        contributed: p.contributed,
        streetContributed: p.streetContributed,
        folded: p.folded,
        allIn: p.allIn,
        hole:
          p.id === viewerId || (this.phase === 'complete' && !p.folded && this.result?.reason === 'showdown')
            ? p.hole.map(cardToString)
            : null,
      })),
      result: this.result,
    };
  }
}
