import { randomInt } from 'node:crypto';
import { Table } from './table.js';
import { deriveHandStats } from './handStats.js';
import * as store from '../db/tableStore.js';
import { halt, isHalted, isPaused } from '../services/halt.js';
import { log } from '../log.js';

// The four tiers, in chip cents. These are both the house tables and the
// presets offered when a player opens their own game, so "Medium" means the
// same thing wherever you meet it — the two used to be defined separately and
// had already drifted apart.
export const STAKE_TIERS = [
  { tier: 'Micro', name: 'Micro Stakes', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000 },
  { tier: 'Small', name: 'Small Stakes', smallBlind: 10, bigBlind: 20, minBuyIn: 1000, maxBuyIn: 4000 },
  { tier: 'Medium', name: 'Medium Stakes', smallBlind: 25, bigBlind: 50, minBuyIn: 1000, maxBuyIn: 4000 },
  { tier: 'Large', name: 'Large Stakes', smallBlind: 50, bigBlind: 100, minBuyIn: 2000, maxBuyIn: 8000 },
];

const DEFAULT_TABLES = STAKE_TIERS;

// The one hard money line, in chip cents: no table, whatever its blinds, takes
// more than this for a single buy-in. It is an absolute number on purpose — the
// old cap was measured in big blinds, which meant anyone free to raise the
// blinds was quietly free to raise the ceiling on real dollars too.
export const BUY_IN_CAP = 30000;

// Blinds are otherwise the creator's to shape: any whole-cent small blind, any
// big blind at or above it, up to this ceiling. Nothing in the engine assumes
// big = 2 x small; the blinds are posted independently and the raise math works
// from the current bet.
export const BIG_BLIND_MAX = 200;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const inviteCode = () =>
  Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

export class TableManager {
  constructor({
    actionTimeoutMs = 15000,
    disconnectedTimeoutMs = 5000,
    nextHandDelayMs = 4000,
    timeBankMs = 60000,
    timeBankChunkMs = 15000,
    ritOfferMs = 12000,
    runoutStepMs = 1600,
    emptyRoomGraceMs = 5 * 60000,
    emptyRoomSweepMs = 60000,
    afkCashOutMs = 15 * 60000,
    tablePauseMs = 3 * 60000,
  } = {}) {
    this.actionTimeoutMs = actionTimeoutMs;
    this.disconnectedTimeoutMs = disconnectedTimeoutMs;
    this.nextHandDelayMs = nextHandDelayMs;
    this.timeBankMs = timeBankMs;
    this.timeBankChunkMs = timeBankChunkMs;
    this.ritOfferMs = ritOfferMs;
    this.runoutStepMs = runoutStepMs;
    this.emptyRoomGraceMs = emptyRoomGraceMs;
    this.emptyRoomSweepMs = emptyRoomSweepMs;
    this.afkCashOutMs = afkCashOutMs;
    this.tablePauseMs = tablePauseMs;
    this.tablePauseTimers = new Map();
    this.onAfkCashOut = null;
    this.emptySince = new Map();
    this.sweepTimer = null;
    this.timeBanks = new Map();
    this.tables = new Map();
    this.meta = new Map();
    this.queues = new Map();
    this.actionTimers = new Map();
    this.actionDeadlines = new Map();
    this.nextHandTimers = new Map();
    this.onChange = null;
    this.onHandComplete = null;
    this.draining = false;
    this.stopped = false;
  }

  // Deploy drain: no new hands start, live hands play out (action timeouts
  // still auto-act), and this resolves once every table is between hands —
  // the moment all chips are at a durable DB boundary.
  async drain(timeoutMs = 120000) {
    this.draining = true;
    for (const t of this.nextHandTimers.values()) clearTimeout(t);
    this.nextHandTimers.clear();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ([...this.tables.values()].every((t) => !t.handRunning())) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    log.warn('drain timed out with hands still running; they will void on restart');
    return false;
  }

  // In-flight hands are memory-only; the DB always holds the last hand
  // boundary. A crash voids the running hand and this restore brings every
  // stack back to that boundary, with players sat out until they reconnect.
  async init() {
    await store.seedTables(DEFAULT_TABLES);
    for (const row of await store.loadTables()) {
      const table = this.#registerTable(row);
      for (const seat of row.seats ?? []) {
        table.restoreSeat(seat.seat_idx, {
          userId: seat.user_id,
          nickname: seat.username,
          chips: seat.chips,
        });
      }
    }
    this.sweepTimer = setInterval(() => this.#sweep(), this.emptyRoomSweepMs);
    this.sweepTimer.unref?.();
  }

  // Housekeeping on a slow clock: player-created rooms that sit empty past
  // the grace close themselves (house rooms never do), and anyone sitting
  // out long enough is cashed out to their token balance — chips shouldn't
  // idle at a table nobody is coming back to.
  #sweep() {
    const now = Date.now();
    for (const [tableId, table] of this.tables) {
      for (const seat of table.seats) {
        if (!seat?.sittingOut || !seat.sitOutSince) continue;
        if (now - seat.sitOutSince < this.afkCashOutMs) continue;
        const userId = seat.userId;
        this.leave(tableId, userId)
          .then((res) => {
            if (!res.pending) this.onAfkCashOut?.(tableId, userId);
          })
          .catch((err) => log.error({ tableId, userId, err: err.message }, 'afk cash-out failed'));
      }

      if (!this.meta.get(tableId)?.createdBy) continue;
      if (table.seats.some(Boolean) || table.handRunning()) {
        this.emptySince.delete(tableId);
        continue;
      }
      const since = this.emptySince.get(tableId);
      if (since === undefined) {
        this.emptySince.set(tableId, now);
      } else if (now - since >= this.emptyRoomGraceMs) {
        this.#closeRoom(tableId);
      }
    }
  }

  sitIn(tableId, userId) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      table.sitIn(userId);
      await this.#postProcess(table);
    });
  }

  // A requested sit-out mid-hand is only a flag until the boundary, but it can
  // also land between hands — either way the timers get a fresh look.
  sitOut(tableId, userId, on) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      table.sitOut(userId, on);
      await this.#postProcess(table);
    });
  }

  #closeRoom(tableId) {
    this.#run(tableId, async () => {
      const table = this.tables.get(tableId);
      if (!table || table.seats.some(Boolean) || table.handRunning()) return;
      await store.closeTable(tableId);
      clearTimeout(this.actionTimers.get(tableId));
      clearTimeout(this.nextHandTimers.get(tableId));
      this.actionTimers.delete(tableId);
      this.actionDeadlines.delete(tableId);
      this.nextHandTimers.delete(tableId);
      this.tables.delete(tableId);
      this.meta.delete(tableId);
      this.emptySince.delete(tableId);
      log.info({ tableId, name: table.name }, 'empty room closed');
    }).catch((err) => log.error({ tableId, err: err.message }, 'room close failed'));
  }

  #registerTable(row) {
    const table = new Table({
      id: row.id,
      name: row.name,
      smallBlind: row.small_blind,
      bigBlind: row.big_blind,
      minBuyIn: row.min_buy_in,
      maxBuyIn: row.max_buy_in,
      maxSeats: row.max_seats,
      sevenDeuce: row.seven_deuce ?? false,
    });
    this.tables.set(row.id, table);
    this.meta.set(row.id, {
      isPrivate: row.is_private ?? false,
      inviteCode: row.invite_code ?? null,
      createdBy: row.created_by ?? null,
    });
    return table;
  }

  async createTable({ name, smallBlind, bigBlind, isPrivate, sevenDeuce, minBuyIn, maxBuyIn, maxSeats, createdBy }) {
    const trimmed = (name ?? '').trim();
    if (trimmed.length < 3 || trimmed.length > 40) {
      throw new Error('Game name must be 3-40 characters');
    }
    const sb = Number(smallBlind);
    const bb = bigBlind == null ? sb * 2 : Number(bigBlind);
    // A zero small blind is a real structure — big blind only — and the engine
    // posts blinds independently, so it deals fine. Only the big blind must be
    // an actual bet, or no hand would ever have a pot to fight over.
    if (!Number.isInteger(sb) || !Number.isInteger(bb) || sb < 0 || bb < Math.max(sb, 1) || bb > BIG_BLIND_MAX) {
      throw new Error(
        `Blinds must be whole cents, small at or below big, big blind from 0.01 to ${BIG_BLIND_MAX / 100} tokens`
      );
    }

    // Land exactly on a tier and say nothing else, and you get that tier: the
    // same buy-ins as the house table of that name. Anywhere else, a sane
    // default the creator is free to override.
    const preset = STAKE_TIERS.find((t) => t.smallBlind === sb && t.bigBlind === bb);
    const min = minBuyIn == null ? (preset?.minBuyIn ?? bb * 50) : Number(minBuyIn);
    const max =
      maxBuyIn == null ? (preset?.maxBuyIn ?? Math.min(bb * 200, BUY_IN_CAP)) : Number(maxBuyIn);
    // Two limits only: the hard money cap, and one big blind at the bottom —
    // not a taste in table depth, just the smallest stack that can be dealt a
    // hand. A min buy-in under the blind would sell seats that never play.
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < bb || max > BUY_IN_CAP || max < min) {
      throw new Error(
        `Buy-ins must be between ${bb / 100} (one big blind) and ${BUY_IN_CAP / 100} tokens, with min at or below max`
      );
    }
    const seats = maxSeats == null ? 8 : Number(maxSeats);
    if (!Number.isInteger(seats) || seats < 2 || seats > 12) {
      throw new Error('A table seats between 2 and 12 players');
    }
    const def = {
      name: trimmed,
      smallBlind: sb,
      bigBlind: bb,
      minBuyIn: min,
      maxBuyIn: max,
      maxSeats: seats,
      isPrivate: Boolean(isPrivate),
      sevenDeuce: Boolean(sevenDeuce),
      createdBy,
    };
    // Codes are unique in the DB; retry the freak collision.
    for (let attempt = 0; ; attempt++) {
      try {
        const row = await store.createTable({
          ...def,
          inviteCode: def.isPrivate ? inviteCode() : null,
        });
        this.#registerTable(row);
        return this.#entry(this.tables.get(row.id));
      } catch (err) {
        if (err.code !== '23505' || attempt >= 2) throw err;
      }
    }
  }

  findByCode(code) {
    for (const [tableId, meta] of this.meta) {
      if (meta.inviteCode && meta.inviteCode === (code ?? '').trim().toUpperCase()) {
        return this.#entry(this.tables.get(tableId));
      }
    }
    return null;
  }

  // Wake every table: re-run timers and rebroadcast state. Resuming from a
  // pause needs this — nothing else would deal the next hand until a player
  // happened to act, and the pause banner would linger until then too.
  nudgeAll() {
    for (const table of this.tables.values()) {
      this.#run(table.id, async () => {
        await this.#postProcess(table);
      }).catch((err) => log.error({ tableId: table.id, err: err.message }, 'nudge failed'));
    }
  }

  // Resume after a pause: everyone proves they came back before being dealt.
  // The fresh sit-out clock also means a player who wandered off for good gets
  // their chips walked home by the ordinary AFK cash-out.
  sitOutAll() {
    for (const table of this.tables.values()) {
      this.#run(table.id, async () => {
        table.sitOutEveryone();
        await this.#postProcess(table);
      }).catch((err) => log.error({ tableId: table.id, err: err.message }, 'sit-out-all failed'));
    }
  }

  // Terminal: in-flight queue tasks may still land after this, but the
  // stopped flag keeps them from re-arming timers and dealing on.
  stop() {
    this.stopped = true;
    for (const t of this.tablePauseTimers.values()) clearTimeout(t);
    this.tablePauseTimers.clear();
    for (const t of this.actionTimers.values()) clearTimeout(t);
    for (const t of this.nextHandTimers.values()) clearTimeout(t);
    this.actionTimers.clear();
    this.nextHandTimers.clear();
    clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  has(tableId) {
    return this.tables.has(tableId);
  }

  #get(tableId) {
    const table = this.tables.get(tableId);
    if (!table) throw new Error('Table not found');
    return table;
  }

  #run(tableId, fn) {
    const prev = this.queues.get(tableId) ?? Promise.resolve();
    const p = prev.then(fn);
    this.queues.set(tableId, p.then(() => {}, () => {}));
    return p;
  }

  #entry(t) {
    const meta = this.meta.get(t.id);
    return {
      id: t.id,
      name: t.name,
      smallBlind: t.smallBlind,
      bigBlind: t.bigBlind,
      minBuyIn: t.minBuyIn,
      maxBuyIn: t.maxBuyIn,
      maxSeats: t.maxSeats,
      sevenDeuce: t.sevenDeuce,
      players: t.seats.filter(Boolean).length,
      seats: t.seats.map((s) => s !== null),
      handRunning: t.handRunning(),
      isPrivate: meta?.isPrivate ?? false,
      inviteCode: meta?.inviteCode ?? null,
    };
  }

  listTables() {
    // The house tables anchor the top of the lobby; player-made rooms follow.
    // Both halves read smallest stakes first, which for the house four is
    // exactly Micro / Small / Medium / Large.
    const isHouse = (t) => !this.meta.get(t.id)?.createdBy;
    return [...this.tables.values()]
      .filter((t) => !this.meta.get(t.id)?.isPrivate)
      .sort(
        (a, b) =>
          Number(isHouse(b)) - Number(isHouse(a)) ||
          a.smallBlind - b.smallBlind ||
          a.id - b.id
      )
      .map((t) => {
        const { inviteCode: _omit, ...entry } = this.#entry(t);
        return entry;
      });
  }

  // Served one viewer at a time by the socket, never broadcast.
  runout(tableId) {
    const board = this.#get(tableId).runout();
    if (!board) throw new Error('There is no run-out to show for that hand');
    return board;
  }

  state(tableId, viewerId) {
    const meta = this.meta.get(tableId);
    const table = this.#get(tableId);
    const clock = this.actionDeadlines.get(tableId);
    const phase = table.hand?.phase;
    return {
      ...table.state(viewerId),
      isPrivate: meta?.isPrivate ?? false,
      inviteCode: meta?.isPrivate ? meta.inviteCode : null,
      isHost: meta?.createdBy != null && meta.createdBy === viewerId,
      tablePausedUntil: table.pausedAt ? table.pausedAt + this.tablePauseMs : null,
      acting:
        clock && (phase === 'acting' || phase === 'ritOffer')
          ? {
              deadline: clock.deadline,
              total: clock.total,
              timeBank: clock.timeBank ?? false,
              bank:
                phase === 'acting'
                  ? this.timeBanks.get(this.#bankKey(tableId, table.hand.currentActorId())) ??
                    this.timeBankMs
                  : 0,
            }
          : null,
    };
  }

  #bankKey(tableId, userId) {
    return `${tableId}:${userId}`;
  }

  sit(tableId, userId, nickname, seatIdx, chips) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      table.sit(seatIdx, { userId, nickname, chips });
      this.timeBanks.delete(this.#bankKey(tableId, userId));
      let balance;
      try {
        balance = await store.buyIn({ tableId, seatIdx, userId, chips });
      } catch (err) {
        table.seats[seatIdx] = null;
        this.onChange?.(tableId);
        throw err;
      }
      await this.#postProcess(table);
      return balance;
    });
  }

  topUp(tableId, userId, chips) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      const seat = table.getSeat(userId);
      if (!seat) throw new Error('Not seated at this table');
      const before = { chips: seat.chips, sittingOut: seat.sittingOut };
      table.addChips(userId, chips);
      let balance;
      try {
        balance = await store.topUp({ tableId, userId, chips });
      } catch (err) {
        Object.assign(seat, before);
        this.onChange?.(tableId);
        throw err;
      }
      await this.#postProcess(table);
      return balance;
    });
  }

  leave(tableId, userId) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      const seat = table.getSeat(userId);
      const seatIdx = table.seats.indexOf(seat);
      const result = table.leave(userId);
      if (result === null) {
        // Mid-hand: cashed out in the boundary sync once the hand completes,
        // which #postProcess picks up if the auto-fold chain just ended it.
        await this.#postProcess(table);
        return { pending: true };
      }
      let balance;
      try {
        balance = await store.cashOut({ tableId, userId, chips: result.chips });
      } catch (err) {
        table.seats[seatIdx] = seat;
        throw err;
      }
      this.timeBanks.delete(this.#bankKey(tableId, userId));
      await this.#postProcess(table);
      return { pending: false, chips: result.chips, balance };
    });
  }

  // Standing a player up is the creator's call on their own table; the
  // chips travel through the same settle-or-cash-out path as a leave.
  async kick(tableId, byUserId, targetUserId) {
    const meta = this.meta.get(tableId);
    if (!meta?.createdBy || meta.createdBy !== byUserId) {
      throw new Error('Only the table creator can remove players');
    }
    if (byUserId === targetUserId) throw new Error('Use “Leave table” instead');
    return this.leave(tableId, targetUserId);
  }

  // A break, not an absence: the creator can hold the next deal on their own
  // table. The live hand always finishes — the pause only stops new cards —
  // and the room resumes on its own after a few minutes, because a host who
  // needs longer than that should stand up like anyone else.
  async pauseTable(tableId, userId) {
    const table = this.#get(tableId);
    const meta = this.meta.get(tableId);
    if (!meta?.createdBy || meta.createdBy !== userId) {
      throw new Error('Only the table creator can pause the table');
    }
    return this.#run(tableId, async () => {
      if (table.pausedAt) throw new Error('The table is already paused');
      table.pausedAt = Date.now();
      const timer = setTimeout(() => {
        this.tablePauseTimers.delete(tableId);
        this.#run(tableId, async () => {
          if (!table.pausedAt) return;
          this.#endTablePause(table, true);
          await this.#postProcess(table);
        }).catch((err) => log.error({ tableId, err: err.message }, 'auto-resume failed'));
      }, this.tablePauseMs);
      this.tablePauseTimers.set(tableId, timer);
      this.onTablePauseChanged?.(tableId, true, false);
      await this.#postProcess(table);
    });
  }

  async resumeTable(tableId, userId) {
    const table = this.#get(tableId);
    const meta = this.meta.get(tableId);
    if (!meta?.createdBy || meta.createdBy !== userId) {
      throw new Error('Only the table creator can resume the table');
    }
    return this.#run(tableId, async () => {
      if (!table.pausedAt) throw new Error('The table is not paused');
      this.#endTablePause(table, false);
      await this.#postProcess(table);
    });
  }

  // Same posture as the club-wide resume: presence is proven, not assumed.
  #endTablePause(table, auto) {
    clearTimeout(this.tablePauseTimers.get(table.id));
    this.tablePauseTimers.delete(table.id);
    table.pausedAt = null;
    table.sitOutEveryone();
    this.onTablePauseChanged?.(table.id, false, auto);
  }

  act(tableId, userId, action) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      table.act(userId, action);
      await this.#postProcess(table);
    });
  }

  setStraddle(tableId, userId, on) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      table.setStraddle(userId, on);
      this.onChange?.(tableId);
    });
  }

  // Showing cards touches no chips and no clocks — a broadcast is all it needs.
  showCards(tableId, userId, indices) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      const revealed = table.showCards(userId, indices);
      this.onChange?.(tableId);
      return revealed;
    });
  }

  respondRit(tableId, userId, twice) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      table.respondRit(userId, twice);
      await this.#postProcess(table);
    });
  }

  // Big decisions get a longer leash: the base clock grows with the pot,
  // measured in big blinds so the tiers mean the same thing at every stake.
  #decisionMs(table) {
    const potBB = table.bigBlind > 0 ? table.hand.pot / table.bigBlind : 0;
    const bonus = potBB >= 100 ? 30000 : potBB >= 50 ? 20000 : potBB >= 20 ? 10000 : 0;
    return this.actionTimeoutMs + bonus;
  }

  // The extra-time button: manual, deliberate, and finite. A press winds the
  // clock back up to exactly one chunk — never past it, so pressing early
  // buys nothing and the only way to maximize time is to press near zero.
  // The bank refills every hand.
  useTimeBank(tableId, userId) {
    const table = this.#get(tableId);
    return this.#run(tableId, async () => {
      if (table.hand?.phase !== 'acting' || table.hand.currentActorId() !== userId) {
        throw new Error('Not your turn');
      }
      const clock = this.actionDeadlines.get(tableId);
      const remaining = Math.max(0, (clock?.deadline ?? Date.now()) - Date.now());
      if (remaining >= this.timeBankChunkMs) {
        throw new Error('You already have that much time on the clock');
      }
      const key = this.#bankKey(tableId, userId);
      const bank = this.timeBanks.get(key) ?? this.timeBankMs;
      if (bank < this.timeBankChunkMs) throw new Error('No extra time left this hand');
      this.timeBanks.set(key, bank - this.timeBankChunkMs);
      this.#armTimers(table, true, this.timeBankChunkMs);
      this.onChange?.(tableId);
    });
  }

  // Re-entering the table page before the hand ends takes the seat off the
  // leave path.
  reclaimSeat(tableId, userId) {
    const table = this.tables.get(tableId);
    if (!table) return Promise.resolve();
    return this.#run(tableId, async () => {
      table.cancelLeave(userId);
      this.onChange?.(tableId);
    });
  }

  setPresence(tableId, userId, connected) {
    const table = this.tables.get(tableId);
    if (!table) return Promise.resolve();
    return this.#run(tableId, async () => {
      if (!table.getSeat(userId)) return;
      table.setConnected(userId, connected);
      await this.#postProcess(table);
    });
  }

  async #postProcess(table) {
    if (table.handComplete() && !table.hand.announced) {
      table.hand.announced = true;
      this.onHandComplete?.(table.id, this.#winSummary(table));
    }
    if (table.handComplete() && !table.hand.settled) {
      const hand = table.hand;

      // The last gate before a number becomes permanent. A hand that gives back
      // more or less than it took has minted or burned money, so it never
      // reaches the ledger: the hand is voided to the boundary the database
      // already holds, and the club stops dealing until a human has looked.
      const ended = hand.players.reduce((sum, p) => sum + p.stack, 0);
      if (hand.startingChips !== undefined && ended !== hand.startingChips) {
        const reason =
          `table ${table.id} hand did not conserve chips: ` +
          `started ${hand.startingChips}, ended ${ended}`;
        log.fatal({ tableId: table.id, started: hand.startingChips, ended }, 'HAND VOIDED — chips not conserved');
        hand.voided = true;
        hand.settled = true;
        await halt(reason);
        this.onHandVoided?.(table.id, reason);
        this.onChange?.(table.id);
        return;
      }

      const seats = table.seats
        .filter(Boolean)
        .map((s) => ({ userId: s.userId, chips: s.chips }));
      const record = {
        board: hand.result.board,
        pot: hand.players.reduce((sum, p) => sum + p.contributed, 0),
        result: hand.result,
        players: deriveHandStats(hand),
      };
      try {
        await store.syncHandBoundary({
          tableId: table.id,
          seats,
          settlements: table.settlements,
          hand: record,
        });
        hand.settled = true;
        table.takeSettlements();
        log.info({ tableId: table.id, pot: record.pot, players: seats.length }, 'hand boundary synced');
      } catch (err) {
        // Settlements and the unsettled flag stay in place; the next boundary
        // sync persists a superseding snapshot, so no funds are lost.
        log.error({ tableId: table.id, err: err.message }, 'boundary sync failed, will retry');
      }
    }
    this.#armTimers(table);
    this.onChange?.(table.id);
  }

  // What the table talker needs to call the hand: who won, how much, and —
  // only when cards were shown — what they had.
  #winSummary(table) {
    const { result } = table.hand;
    const nick = (id) =>
      table.seats.find((s) => s?.userId === id)?.nickname ??
      table.hand.nicknames?.get(id) ??
      'Player';
    const shown = new Map((result.showdown ?? []).map((s) => [s.playerId, s.hole]));
    return {
      reason: result.reason,
      winners: result.winners
        .filter((w) => w.amount > 0)
        .map((w) => ({
          userId: w.playerId,
          nickname: nick(w.playerId),
          amount: w.amount,
          hand: w.hand ?? null,
          hole: shown.get(w.playerId) ?? null,
        })),
    };
  }

  #armTimers(table, usingBank = false, bankDelay = 0) {
    if (this.stopped) return;

    // The clock belongs to the actor, not to the table's chatter. Re-arming on
    // every pass would hand a fresh full delay out whenever anything happened
    // at the table — a leave retry, a reconnect, a top-up — so a spectator
    // hopping in and out could reset the actor's countdown forever and no
    // timeout would ever land. Same actor still thinking: leave their clock be.
    const phase = table.hand?.phase;
    if (phase === 'acting' && !usingBank && this.actionTimers.has(table.id)) {
      const running = this.actionDeadlines.get(table.id);
      if (running?.actorId === table.hand.currentActorId()) return;
    }

    clearTimeout(this.actionTimers.get(table.id));
    this.actionTimers.delete(table.id);
    this.actionDeadlines.delete(table.id);

    if (phase === 'acting' || phase === 'ritOffer' || phase === 'runout') {
      clearTimeout(this.nextHandTimers.get(table.id));
      this.nextHandTimers.delete(table.id);
    }

    if (phase === 'acting') {
      const actorId = table.hand.currentActorId();
      const delay = usingBank
        ? bankDelay
        : table.getSeat(actorId)?.connected
          ? this.#decisionMs(table)
          : this.disconnectedTimeoutMs;
      this.actionDeadlines.set(table.id, {
        deadline: Date.now() + delay,
        total: delay,
        timeBank: usingBank,
        actorId,
      });
      const timer = setTimeout(() => {
        this.#run(table.id, async () => {
          if (table.hand?.currentActorId() !== actorId) return;
          if (table.autoAct(actorId)) await this.#postProcess(table);
        }).catch((err) => log.error({ tableId: table.id, err: err.message }, 'autoAct failed'));
      }, delay);
      this.actionTimers.set(table.id, timer);
      return;
    }

    if (phase === 'ritOffer') {
      this.actionDeadlines.set(table.id, {
        deadline: Date.now() + this.ritOfferMs,
        total: this.ritOfferMs,
        timeBank: false,
      });
      const timer = setTimeout(() => {
        this.#run(table.id, async () => {
          if (table.hand?.phase !== 'ritOffer') return;
          table.resolveRitTimeout();
          await this.#postProcess(table);
        }).catch((err) => log.error({ tableId: table.id, err: err.message }, 'rit timeout failed'));
      }, this.ritOfferMs);
      this.actionTimers.set(table.id, timer);
      return;
    }

    // The suspense beat: each tick reveals the next street of an all-in
    // runout (and the second board, and finally the showdown).
    if (phase === 'runout') {
      const timer = setTimeout(() => {
        this.#run(table.id, async () => {
          if (table.hand?.phase !== 'runout') return;
          table.advanceRunout();
          await this.#postProcess(table);
        }).catch((err) => log.error({ tableId: table.id, err: err.message }, 'runout step failed'));
      }, this.runoutStepMs);
      this.actionTimers.set(table.id, timer);
      return;
    }

    if (
      !this.draining &&
      !isHalted() &&
      !isPaused() &&
      !table.pausedAt &&
      table.canStartHand() &&
      !this.nextHandTimers.has(table.id)
    ) {
      const timer = setTimeout(() => {
        this.nextHandTimers.delete(table.id);
        this.#run(table.id, async () => {
          if (this.draining || isHalted() || isPaused() || table.pausedAt || !table.canStartHand())
            return;
          table.startHand();
          // A fresh hand refills every seat's extra-time budget.
          for (const s of table.seats) {
            if (s) this.timeBanks.delete(this.#bankKey(table.id, s.userId));
          }
          await this.#postProcess(table);
        }).catch((err) => log.error({ tableId: table.id, err: err.message }, 'startHand failed'));
      }, this.nextHandDelayMs);
      this.nextHandTimers.set(table.id, timer);
    }
  }
}
