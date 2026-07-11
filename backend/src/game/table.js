import { Hand } from './hand.js';

export class Table {
  constructor({ id, name, smallBlind, bigBlind, minBuyIn, maxBuyIn, maxSeats = 8, sevenDeuce = false }) {
    this.id = id;
    this.name = name;
    this.smallBlind = smallBlind;
    this.bigBlind = bigBlind;
    this.minBuyIn = minBuyIn;
    this.maxBuyIn = maxBuyIn;
    this.maxSeats = maxSeats;
    this.sevenDeuce = Boolean(sevenDeuce);
    this.seats = Array(maxSeats).fill(null);
    this.button = -1;
    this.hand = null;
    this.settlements = [];
  }

  #seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId);
  }

  #handPlayer(userId) {
    return this.hand?.players.find((p) => p.id === userId) ?? null;
  }

  #inRunningHand(userId) {
    return this.hand !== null && this.hand.phase !== 'complete' && this.#handPlayer(userId) !== null;
  }

  getSeat(userId) {
    return this.seats[this.#seatOf(userId)] ?? null;
  }

  handRunning() {
    return this.hand !== null && this.hand.phase !== 'complete';
  }

  restoreSeat(seatIdx, { userId, nickname, chips }) {
    this.seats[seatIdx] = {
      userId,
      nickname,
      chips,
      sittingOut: true,
      connected: false,
      pendingLeave: false,
      straddleNext: false,
    };
  }

  sit(seatIdx, { userId, nickname, chips }) {
    if (!Number.isInteger(seatIdx) || seatIdx < 0 || seatIdx >= this.maxSeats) {
      throw new Error('Invalid seat');
    }
    if (this.seats[seatIdx]) throw new Error('Seat is taken');
    if (this.#seatOf(userId) !== -1) throw new Error('Already seated at this table');
    if (!Number.isInteger(chips) || chips < this.minBuyIn || chips > this.maxBuyIn) {
      throw new Error(`Buy-in must be between ${this.minBuyIn} and ${this.maxBuyIn}`);
    }
    this.seats[seatIdx] = {
      userId,
      nickname,
      chips,
      sittingOut: false,
      connected: true,
      pendingLeave: false,
      straddleNext: false,
    };
  }

  // Sticky: stays armed until toggled off, and fires whenever this player is
  // under the gun with enough chips for the full straddle.
  setStraddle(userId, on) {
    const seat = this.seats[this.#seatOf(userId)];
    if (!seat) throw new Error('Not seated at this table');
    seat.straddleNext = Boolean(on);
  }

  // Coming back to the table before the hand ends reclaims a seat that a
  // mid-hand exit put on the leave path.
  cancelLeave(userId) {
    const seat = this.seats[this.#seatOf(userId)];
    if (seat?.pendingLeave) seat.pendingLeave = false;
  }

  respondRit(userId, twice) {
    if (!this.hand) throw new Error('No hand in progress');
    this.hand.respondRit(userId, twice);
    this.#afterEngineMoves();
  }

  resolveRitTimeout() {
    this.hand?.resolveRitTimeout();
    this.#afterEngineMoves();
  }

  advanceRunout() {
    const moved = this.hand?.advanceRunout() ?? false;
    this.#afterEngineMoves();
    return moved;
  }

  addChips(userId, amount) {
    const seat = this.seats[this.#seatOf(userId)];
    if (!seat) throw new Error('Not seated at this table');
    if (this.#inRunningHand(userId)) throw new Error('Cannot add chips during a hand');
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('Invalid amount');
    if (seat.chips + amount > this.maxBuyIn) {
      throw new Error(`Stack cannot exceed the maximum buy-in of ${this.maxBuyIn}`);
    }
    seat.chips += amount;
    if (seat.chips >= this.bigBlind) seat.sittingOut = false;
  }

  leave(userId) {
    const idx = this.#seatOf(userId);
    if (idx === -1) throw new Error('Not seated at this table');
    const seat = this.seats[idx];

    if (this.#inRunningHand(userId)) {
      seat.pendingLeave = true;
      this.#runAutoActs();
      return null;
    }

    this.seats[idx] = null;
    this.#clearStaleHand();
    return { userId, chips: seat.chips };
  }

  // A finished hand stays visible so its result can be shown, but once no
  // participant is left it would only confuse fresh sitters. Pending
  // settlements must be drained first — clearing the hand earlier would let
  // the boundary sync that persists them be skipped.
  #clearStaleHand() {
    if (!this.handComplete() || this.settlements.length > 0) return;
    const anyParticipantSeated = this.hand.players.some((p) => this.#seatOf(p.id) !== -1);
    if (!anyParticipantSeated) this.hand = null;
  }

  setConnected(userId, connected) {
    const seat = this.seats[this.#seatOf(userId)];
    if (!seat) return;
    seat.connected = connected;
    if (connected) {
      if (seat.chips >= this.bigBlind) seat.sittingOut = false;
    } else if (!this.#inRunningHand(userId)) {
      // Mid-hand disconnects stay dealt in; between hands they sit out so
      // they are never blinded off while away.
      seat.sittingOut = true;
    }
  }

  #eligibleSeats() {
    const idxs = [];
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[i];
      if (s && !s.sittingOut && !s.pendingLeave && s.chips >= this.bigBlind) idxs.push(i);
    }
    return idxs;
  }

  canStartHand() {
    return !this.handRunning() && this.#eligibleSeats().length >= 2;
  }

  startHand() {
    if (this.hand && this.hand.phase !== 'complete') throw new Error('A hand is already running');
    const eligible = this.#eligibleSeats();
    if (eligible.length < 2) throw new Error('Not enough players to start a hand');

    this.button = this.#nextButton(eligible);
    const buttonPos = eligible.indexOf(this.button);
    const players = eligible.map((i) => ({
      id: this.seats[i].userId,
      stack: this.seats[i].chips,
    }));

    let straddle = false;
    if (eligible.length >= 3) {
      const utgSeat = this.seats[eligible[(buttonPos + 3) % eligible.length]];
      straddle = utgSeat.straddleNext === true && utgSeat.chips >= this.bigBlind * 2;
    }

    this.hand = new Hand({
      players,
      button: buttonPos,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      straddle,
      sevenDeuce: this.sevenDeuce,
    });

    this.#afterEngineMoves();
  }

  #nextButton(eligible) {
    if (this.button === -1) return eligible[0];
    for (let i = 1; i <= this.maxSeats; i++) {
      const idx = (this.button + i) % this.maxSeats;
      if (eligible.includes(idx)) return idx;
    }
    return eligible[0];
  }

  act(userId, action) {
    if (!this.hand || this.hand.phase === 'complete') throw new Error('No hand in progress');
    this.hand.act(userId, action);
    this.#afterEngineMoves();
  }

  autoAct(userId) {
    if (!this.hand || this.hand.currentActorId() !== userId) return false;
    const legal = this.hand.legalActions(userId);
    this.hand.act(userId, legal.check ? { type: 'check' } : { type: 'fold' });
    this.#afterEngineMoves();
    return true;
  }

  #runAutoActs() {
    while (this.hand && this.hand.phase === 'acting') {
      const actorId = this.hand.currentActorId();
      const seat = this.seats[this.#seatOf(actorId)];
      if (!seat?.pendingLeave) break;
      const legal = this.hand.legalActions(actorId);
      this.hand.act(actorId, legal.check ? { type: 'check' } : { type: 'fold' });
    }
    // A player on the leave path doesn't hold up the run-it-twice decision.
    // The first "once" resolves the offer, so re-check the phase each vote.
    if (this.hand?.phase === 'ritOffer') {
      for (const p of this.hand.players) {
        if (this.hand.phase !== 'ritOffer') break;
        if (p.folded || this.hand.ritVotes.has(p.id)) continue;
        if (this.seats[this.#seatOf(p.id)]?.pendingLeave) this.hand.respondRit(p.id, false);
      }
    }
    if (this.hand?.phase === 'complete') this.#applyHandResult();
  }

  #afterEngineMoves() {
    this.#runAutoActs();
  }

  #applyHandResult() {
    if (!this.hand || this.hand.phase !== 'complete' || this.hand.applied) return;
    this.hand.applied = true;

    for (const p of this.hand.players) {
      const idx = this.#seatOf(p.id);
      if (idx === -1) continue;
      const seat = this.seats[idx];
      seat.chips = p.stack;
      if (seat.chips < this.bigBlind || !seat.connected) seat.sittingOut = true;
      if (seat.pendingLeave) {
        this.seats[idx] = null;
        this.settlements.push({ userId: p.id, chips: p.stack });
      }
    }
    this.#clearStaleHand();
  }

  takeSettlements() {
    const out = this.settlements;
    this.settlements = [];
    this.#clearStaleHand();
    return out;
  }

  handComplete() {
    return this.hand !== null && this.hand.phase === 'complete';
  }

  state(viewerId) {
    const handRunning = this.handRunning();
    return {
      id: this.id,
      name: this.name,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      minBuyIn: this.minBuyIn,
      maxBuyIn: this.maxBuyIn,
      sevenDeuce: this.sevenDeuce,
      button: this.button,
      seats: this.seats.map((s) => {
        if (!s) return null;
        const hp = handRunning ? this.#handPlayer(s.userId) : null;
        return {
          userId: s.userId,
          nickname: s.nickname,
          chips: hp ? hp.stack : s.chips,
          sittingOut: s.sittingOut,
          connected: s.connected,
          inHand: hp !== null && !hp.folded,
          straddleNext: s.straddleNext ?? false,
        };
      }),
      hand: this.hand ? this.hand.getState(viewerId) : null,
      legal: handRunning ? this.hand.legalActions(viewerId) : null,
    };
  }
}
