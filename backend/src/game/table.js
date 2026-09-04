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
    this.sbSeat = -1;
    this.bbSeat = -1;
    this.lastBbSeat = null;
    this.hand = null;
    this.lastRunout = null;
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
      sitOutSince: Date.now(),
      connected: false,
      pendingLeave: false,
      straddleNext: false,
      sitOutNext: false,
      owesBlind: false,
      timedOut: false,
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
      sitOutSince: null,
      connected: true,
      pendingLeave: false,
      straddleNext: false,
      sitOutNext: false,
      // Joining a game already under way costs a big blind up front, the
      // same as coming back after the blinds passed you by.
      owesBlind: this.button !== -1,
      timedOut: false,
    };
  }

  #sitOut(seat) {
    if (seat.sittingOut) return;
    seat.sittingOut = true;
    seat.sitOutSince = Date.now();
  }

  #sitIn(seat) {
    seat.sittingOut = false;
    seat.sitOutSince = null;
  }

  // The way back in after a timeout (or any deliberate sit-out) for a player
  // who never lost their socket.
  // After a maintenance break, presence has to be proven, not assumed: anyone
  // dealt in absent would be blinded and folded by the clock. Everyone sits
  // out and clicks back in — the same posture a reboot restores seats to.
  // A player in a live hand is skipped; they are demonstrably here.
  sitOutEveryone() {
    for (const seat of this.seats) {
      if (!seat || this.#inRunningHand(seat.userId)) continue;
      this.#sitOut(seat);
    }
  }

  sitIn(userId) {
    const seat = this.seats[this.#seatOf(userId)];
    if (!seat) throw new Error('Not seated at this table');
    if (seat.chips < this.bigBlind) throw new Error('Add chips to get dealt back in');
    seat.timedOut = false;
    seat.sitOutNext = false;
    this.#sitIn(seat);
  }

  // Sticky: stays armed until toggled off, and fires whenever this player is
  // under the gun with enough chips for the full straddle.
  setStraddle(userId, on) {
    const seat = this.seats[this.#seatOf(userId)];
    if (!seat) throw new Error('Not seated at this table');
    seat.straddleNext = Boolean(on);
  }

  // The player's own sit-out, usually to add chips: immediate when they're
  // between hands, otherwise queued for the boundary — mid-hand their chips
  // are in the pot, so they play the hand out first.
  sitOut(userId, on) {
    const seat = this.seats[this.#seatOf(userId)];
    if (!seat) throw new Error('Not seated at this table');
    if (!on) {
      seat.sitOutNext = false;
      return;
    }
    if (this.#inRunningHand(userId)) seat.sitOutNext = true;
    else this.#sitOut(seat);
  }

  // Coming back to the table before the hand ends reclaims a seat that a
  // mid-hand exit put on the leave path.
  cancelLeave(userId) {
    const seat = this.seats[this.#seatOf(userId)];
    if (seat?.pendingLeave) seat.pendingLeave = false;
  }

  showCards(userId, indices) {
    if (!this.hand) throw new Error('No hand to show from');
    return this.hand.showCards(userId, indices);
  }

  respondRit(userId, twice) {
    if (!this.hand) throw new Error('No hand in progress');
    this.hand.respondRit(userId, twice);
    const seat = this.seats[this.#seatOf(userId)];
    if (seat) seat.timedOut = false;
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
    // Re-activate a player who was sat out only for being short; a deliberate
    // sit-out survives the top-up — coming back is its own button.
    const wasShort = seat.chips < this.bigBlind;
    seat.chips += amount;
    if (wasShort && seat.chips >= this.bigBlind) this.#sitIn(seat);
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
      if (seat.chips >= this.bigBlind) this.#sitIn(seat);
    } else if (!this.#inRunningHand(userId)) {
      // Mid-hand disconnects stay dealt in; between hands they sit out so
      // they are never blinded off while away.
      this.#sitOut(seat);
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

    // Seats the big blind passes while their player sits out owe a blind on
    // return; the walk from the previous BB seat to this hand's marks them.
    const sbSeat = eligible.length === 2 ? this.button : eligible[(buttonPos + 1) % eligible.length];
    const bbSeat =
      eligible.length === 2
        ? eligible[(buttonPos + 1) % 2]
        : eligible[(buttonPos + 2) % eligible.length];
    this.sbSeat = sbSeat;
    this.bbSeat = bbSeat;
    if (this.lastBbSeat !== null) {
      for (let step = 1; step <= this.maxSeats; step++) {
        const idx = (this.lastBbSeat + step) % this.maxSeats;
        if (idx === bbSeat) break;
        const s = this.seats[idx];
        if (s && !eligible.includes(idx)) s.owesBlind = true;
      }
    }
    this.lastBbSeat = bbSeat;

    const players = eligible.map((i) => ({
      id: this.seats[i].userId,
      stack: this.seats[i].chips,
      deadBlind: this.seats[i].owesBlind,
    }));
    for (const i of eligible) this.seats[i].owesBlind = false;

    let straddle = false;
    if (eligible.length >= 3) {
      const utgPos = (buttonPos + 3) % eligible.length;
      const utgSeat = this.seats[eligible[utgPos]];
      // A player squaring up a missed blind this hand can't also straddle.
      straddle =
        utgSeat.straddleNext === true &&
        !players[utgPos].deadBlind &&
        utgSeat.chips >= this.bigBlind * 2;
    }

    // The reveal button lives on the result banner, and the next hand is four
    // seconds away — a click sent at 3.9s must not arrive to find the hand
    // replaced. Keep the outgoing one reachable.
    this.lastRunout = this.hand?.wouldBeBoard ?? this.lastRunout ?? null;

    this.hand = new Hand({
      players,
      button: buttonPos,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      straddle,
      sevenDeuce: this.sevenDeuce,
    });

    // Who was dealt in, by name — the winner may leave their seat before the
    // result is announced, and the announcement should still know who they were.
    this.hand.nicknames = new Map(
      eligible.map((i) => [this.seats[i].userId, this.seats[i].nickname])
    );

    // What the hand is holding when it starts. Nothing can add to or take from
    // these players until it ends — topping up mid-hand is refused and leaving
    // is deferred to the boundary — so the same total must come back out. If it
    // doesn't, the engine has minted or burned chips.
    this.hand.startingChips = players.reduce((sum, p) => sum + p.stack, 0);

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

  // Projects who will be under the gun next hand so the frontend can offer
  // that player the straddle toggle a round ahead of their turn to post it.
  #projectedUtgSeat() {
    const eligible = this.#eligibleSeats();
    if (this.button === -1 || eligible.length < 3) return -1;
    const nextButton = this.#nextButton(eligible);
    const pos = eligible.indexOf(nextButton);
    const utg = eligible[(pos + 3) % eligible.length];
    return this.seats[utg].owesBlind ? -1 : utg;
  }

  act(userId, action) {
    if (!this.hand || this.hand.phase === 'complete') throw new Error('No hand in progress');
    this.hand.act(userId, action);
    const seat = this.seats[this.#seatOf(userId)];
    if (seat) seat.timedOut = false;
    this.#afterEngineMoves();
  }

  // Only the manager's expired clock lands here, so it doubles as the
  // AFK signal: the hand boundary sits this player out.
  autoAct(userId) {
    if (!this.hand || this.hand.currentActorId() !== userId) return false;
    const seat = this.seats[this.#seatOf(userId)];
    if (seat) seat.timedOut = true;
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
      // A timed-out clock means an empty chair: sit them out until they ask
      // back in, so the table isn't held hostage hand after hand. A requested
      // sit-out lands here too — the hand they were in is over.
      if (seat.chips < this.bigBlind || !seat.connected || seat.timedOut || seat.sitOutNext) {
        this.#sitOut(seat);
      }
      seat.timedOut = false;
      seat.sitOutNext = false;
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

  runout() {
    return this.hand?.wouldBeBoard ?? this.lastRunout ?? null;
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
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      nextStraddleSeat: this.#projectedUtgSeat(),
      seats: this.seats.map((s) => {
        if (!s) return null;
        const hp = handRunning ? this.#handPlayer(s.userId) : null;
        return {
          userId: s.userId,
          nickname: s.nickname,
          chips: hp ? hp.stack : s.chips,
          sittingOut: s.sittingOut,
          sitOutNext: s.sitOutNext ?? false,
          connected: s.connected,
          inHand: hp !== null && !hp.folded,
          straddleNext: s.straddleNext ?? false,
        };
      }),
      hand: this.hand ? this.hand.getState(viewerId) : null,
      // Availability only. The cards themselves go out one viewer at a time,
      // on request — putting them in the broadcast state would show the whole
      // table a runout that is meant to be looked at privately.
      runoutOffer: Boolean(this.hand?.wouldBeBoard),
      legal: handRunning ? this.hand.legalActions(viewerId) : null,
    };
  }
}
