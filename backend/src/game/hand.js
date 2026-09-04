import { shuffledDeck, cardToString } from './cards.js';
import { evaluateHand, describeHand } from './evaluator.js';
import { buildPots, distributePots } from './pots.js';

const STREET_DEALS = { flop: 3, turn: 1, river: 1 };

export class Hand {
  constructor({ players, button, smallBlind, bigBlind, deck, straddle = false, sevenDeuce = false }) {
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
      deadBlind: Boolean(p.deadBlind),
    }));
    this.sevenDeuce = Boolean(sevenDeuce);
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
    this.actedSinceFullRaise = new Set();
    this.actor = -1;
    this.straddler = null;
    this.secondBoard = null;
    this.ritVotes = null;
    this.wouldBeBoard = null;
    // What each player last did on the street in play — the felt was too
    // quiet to tell a call from a fold. Cleared when the street turns.
    this.lastActions = new Map();
    this.ritTwice = false;
    this.sharedCount = 0;
    this.shown = new Map();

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
    // short stacks, heads-up pots, and players squaring up a missed blind
    // play normally.
    let lastToAct = bbIdx;
    const utgIdx = (bbIdx + 1) % n;
    if (
      straddle &&
      n >= 3 &&
      !this.players[utgIdx].deadBlind &&
      this.players[utgIdx].stack >= this.bigBlind * 2
    ) {
      this.#postBlind(utgIdx, this.bigBlind * 2, 'straddle');
      this.straddler = this.players[utgIdx].id;
      this.currentBet = this.bigBlind * 2;
      lastToAct = utgIdx;
    }

    // A missed big blind is posted live: into the pot with full credit toward
    // calling, like posting the blind out of turn. Players posting a real
    // blind this hand are square.
    this.players[sbIdx].deadBlind = false;
    this.players[bbIdx].deadBlind = false;
    for (let i = 0; i < n; i++) {
      const p = this.players[i];
      if (!p.deadBlind) continue;
      const amount = Math.min(p.stack, this.bigBlind);
      this.#pay(p, amount);
      this.events.push({ type: 'blind', playerId: p.id, label: 'missed blind', amount });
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

  // Club rule: a raise must at least double the current bet (an opening bet
  // must be at least the big blind).
  #fullMinTo() {
    return this.currentBet === 0 ? this.bigBlind : this.currentBet * 2;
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
            minTo: Math.min(this.#fullMinTo(), maxRaiseTo),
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
        this.lastActions.set(playerId, { action: 'fold' });
        break;
      }
      case 'check': {
        if (toCall > 0) throw new Error('Cannot check facing a bet');
        p.needsAction = false;
        this.actedSinceFullRaise.add(p.id);
        this.events.push({ type: 'action', playerId, action: 'check', street: this.street });
        this.lastActions.set(playerId, { action: 'check' });
        break;
      }
      case 'call': {
        if (toCall <= 0) throw new Error('Nothing to call — check instead');
        const paid = Math.min(toCall, p.stack);
        this.#pay(p, paid);
        p.needsAction = false;
        this.actedSinceFullRaise.add(p.id);
        this.events.push({ type: 'action', playerId, action: 'call', amount: paid, street: this.street });
        this.lastActions.set(playerId, { action: p.allIn ? 'allin' : 'call', amount: paid });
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
        const fullMinTo = this.#fullMinTo();
        const isAllIn = to === maxRaiseTo;
        if (to < fullMinTo && !isAllIn) {
          throw new Error(`Minimum raise is to ${fullMinTo}`);
        }

        const isFullRaise = to >= fullMinTo;
        // Opening the street is a bet; coming over the top is a raise. The
        // felt should use the word players would use.
        const opening = this.currentBet === 0;
        this.#pay(p, to - p.streetContributed);
        this.lastActions.set(playerId, {
          action: p.allIn ? 'allin' : opening ? 'bet' : 'raise',
          amount: to,
        });

        if (isFullRaise) {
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

  // The uncalled portion of a bet goes straight back to the bettor's stack
  // the moment the round closes — chips no one can contest never sit in the
  // pot. An excess only exists when everyone else is folded or all-in (an
  // active player would still owe action), so this never precedes betting.
  #refundUncalled() {
    const unfolded = this.#unfoldedPlayers();
    let top = unfolded[0];
    for (const p of unfolded) if (p.contributed > top.contributed) top = p;
    let matched = 0;
    for (const p of this.players) {
      if (p !== top && p.contributed > matched) matched = p.contributed;
    }
    const excess = top.contributed - matched;
    if (excess <= 0) return;
    top.contributed -= excess;
    top.streetContributed = Math.max(0, top.streetContributed - excess);
    top.stack += excess;
    if (top.allIn && top.stack > 0) top.allIn = false;
    this.events.push({ type: 'refund', playerId: top.id, amount: excess });
  }

  #finishStreet() {
    this.#refundUncalled();
    if (this.street === 'river') {
      this.#showdown();
      return;
    }

    const bettingPossible = this.#activePlayers().length > 1;

    if (!bettingPossible) {
      // All-in runout: the board comes street by street on the manager's
      // clock, not all at once. Heads-up pots first get the run-it-twice
      // decision; a short injected deck falls back to a single run.
      const unfolded = this.#unfoldedPlayers();
      const remaining = 5 - this.board.length;
      for (const p of this.players) p.streetContributed = 0;
      this.sharedCount = this.board.length;
      if (unfolded.length === 2 && this.deck.length >= remaining * 2) {
        this.phase = 'ritOffer';
        this.ritVotes = new Map();
        this.events.push({ type: 'rit-offer', players: unfolded.map((p) => p.id) });
        return;
      }
      this.phase = 'runout';
      return;
    }

    this.#dealNextStreet();

    this.currentBet = 0;
    this.actedSinceFullRaise = new Set();
    this.lastActions.clear();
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

  // What the board would have been, dealt exactly as the real streets would
  // have dealt it — same order, same counts, off a copy so nothing moves.
  #runoutFrom() {
    const order = ['preflop', 'flop', 'turn', 'river'];
    const deck = [...this.deck];
    const board = [...this.board];
    for (let i = order.indexOf(this.street) + 1; i < order.length; i++) {
      board.push(...deck.splice(0, STREET_DEALS[order[i]]));
    }
    return board.map(cardToString);
  }

  #orderFromButton() {
    const n = this.players.length;
    const order = [];
    for (let i = 1; i <= n; i++) order.push(this.players[(this.button + i) % n].id);
    return order;
  }

  // The uncalled part of the final bet goes back to the winner's stack first,
  // so the announced amount is only money other people put in (plus whatever
  // of the winner's own bets got called — that money left them and came back).
  // "Won 12.00" when 10.00 of it was your own returned raise isn't a win,
  // it's a refund wearing a hat.
  #winByFolds() {
    this.#refundUncalled();
    // Everyone folded, so the board stops where it is and nobody ever learns
    // what was coming. Deal the rest off a copy of the deck — the real deck
    // and the real board are untouched, and this never reaches `result`, the
    // hand history, or the stats. It is a curiosity, not an outcome.
    if (this.board.length < 5) this.wouldBeBoard = this.#runoutFrom();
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
    this.#applyBounty();
    this.events.push({ type: 'win', playerId: winner.id, amount: total, reason: 'folds' });
  }

  // The 7-2 game: win any pot holding seven-deuce offsuit — bluffs included,
  // that's the point — and everyone else dealt into the hand pays you a big
  // blind, or whatever is left of a shorter stack. The bounty reveals the
  // winning cards; showing the bluff is the price of collecting.
  #applyBounty() {
    if (!this.sevenDeuce) return;
    const isSevenDeuce = (hole) =>
      hole.length === 2 &&
      hole[0].suit !== hole[1].suit &&
      Math.min(hole[0].rank, hole[1].rank) === 2 &&
      Math.max(hole[0].rank, hole[1].rank) === 7;
    const wonIds = new Set(this.result.winners.filter((w) => w.amount > 0).map((w) => w.playerId));
    const bounties = [];
    for (const w of this.players) {
      if (!wonIds.has(w.id) || !isSevenDeuce(w.hole)) continue;
      const from = [];
      for (const p of this.players) {
        if (p === w) continue;
        const amount = Math.min(this.bigBlind, p.stack);
        if (amount <= 0) continue;
        p.stack -= amount;
        w.stack += amount;
        from.push({ playerId: p.id, amount });
      }
      bounties.push({
        playerId: w.id,
        hole: w.hole.map(cardToString),
        total: from.reduce((s, x) => s + x.amount, 0),
        from,
      });
    }
    if (bounties.length) this.result.bounties = bounties;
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
    this.#applyBounty();
    this.events.push({ type: 'showdown', result: this.result });
  }

  // The two all-in players each choose once or twice; any "once", or the
  // manager's timeout, runs it once. Unanimous "twice" splits every pot.
  respondRit(playerId, twice) {
    if (this.phase !== 'ritOffer') throw new Error('No run-it-twice decision is open');
    const p = this.players.find((x) => x.id === playerId && !x.folded);
    if (!p) throw new Error('Only players in the hand can choose');
    if (this.ritVotes.has(playerId)) return;
    this.ritVotes.set(playerId, Boolean(twice));
    this.events.push({ type: 'rit-vote', playerId, twice: Boolean(twice) });
    if (!twice) return this.#startRunout(false);
    if (this.#unfoldedPlayers().every((x) => this.ritVotes.has(x.id))) {
      this.#startRunout(true);
    }
  }

  resolveRitTimeout() {
    if (this.phase === 'ritOffer') this.#startRunout(false);
  }

  #startRunout(twice) {
    this.phase = 'runout';
    this.ritTwice = twice;
    this.events.push({ type: 'rit-result', twice });
  }

  // One paced tick of an all-in runout: the next street, then (running it
  // twice) the second board street by street on the same beat — the suspense
  // is the point of running it twice, and it belongs to both runs equally —
  // and finally the showdown on its own beat.
  advanceRunout() {
    if (this.phase !== 'runout') return false;
    if (this.street !== 'river') {
      this.#dealNextStreet(this.ritTwice ? 1 : undefined);
      return true;
    }
    if (this.ritTwice && (this.secondBoard?.length ?? 0) < 5) {
      if (!this.secondBoard) this.secondBoard = this.board.slice(0, this.sharedCount);
      const take = this.secondBoard.length < 3 ? 3 - this.secondBoard.length : 1;
      const dealt = this.deck.splice(0, take);
      this.secondBoard.push(...dealt);
      const street =
        this.secondBoard.length === 3 ? 'flop' : this.secondBoard.length === 4 ? 'turn' : 'river';
      this.events.push({
        type: 'street',
        street,
        run: 2,
        cards: dealt.map(cardToString),
        board: this.secondBoard.map(cardToString),
      });
      return true;
    }
    if (this.ritTwice) this.#settleTwice();
    else this.#showdown();
    return true;
  }

  // Settle a dual runout: each pot pays half per board, the first board
  // taking the odd cent, through the same side-pot distribution as any
  // showdown.
  #settleTwice() {
    const board1 = [...this.board];
    const board2 = this.secondBoard;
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
    this.#applyBounty();
    this.events.push({ type: 'showdown', result: this.result });
  }

  currentActorId() {
    return this.phase === 'acting' ? this.players[this.actor]?.id ?? null : null;
  }

  // The live pot as the table sees it — the clock scales with it.
  get pot() {
    return this.#totalPot();
  }

  // Showing is a courtesy for when the betting is over, never before: a
  // player's cards are live information to anyone still able to bet. Once
  // everyone is all-in (the run-it-twice offer and the runout) or the hand is
  // complete, nothing can be influenced — show away. One card or both, the
  // shower's choice — and irrevocable, like turning a card face up on felt.
  // Returns the newly revealed codes so the dealer can call them.
  showCards(playerId, indices) {
    if (this.phase === 'acting') throw new Error('You can show once the betting is over');
    const p = this.players.find((x) => x.id === playerId);
    if (!p || p.hole.length !== 2) throw new Error('You were not dealt into this hand');
    const wanted = [...new Set(indices)].filter((i) => i === 0 || i === 1);
    if (wanted.length === 0) throw new Error('Pick a card to show');
    const already = this.shown.get(playerId) ?? new Set();
    const fresh = wanted.filter((i) => !already.has(i));
    for (const i of fresh) already.add(i);
    this.shown.set(playerId, already);
    return fresh.map((i) => cardToString(p.hole[i]));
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
      secondBoard: this.secondBoard ? this.secondBoard.map(cardToString) : null,
      ritTwice: this.ritTwice,
      sharedCount: this.sharedCount,
      ritOffer:
        this.phase === 'ritOffer'
          ? {
              players: this.#unfoldedPlayers().map((p) => p.id),
              decided: [...this.ritVotes.keys()],
            }
          : null,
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
        deadBlind: p.deadBlind,
        lastAction: this.lastActions.get(p.id) ?? null,
        hole:
          p.id === viewerId || (this.phase === 'complete' && !p.folded && this.result?.reason === 'showdown')
            ? p.hole.map(cardToString)
            : null,
        // What this player chose to show the table: per-slot, null for the
        // card they kept down, so a one-card show renders as card + back.
        shown: this.shown.has(p.id)
          ? p.hole.map((c, i) => (this.shown.get(p.id).has(i) ? cardToString(c) : null))
          : null,
      })),
      result: this.result,
    };
  }
}
