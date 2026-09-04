import { decodeToken, assertTokenCurrent } from '../services/auth.js';
import { assertMember } from '../services/admin.js';
import { touchActivity } from '../services/activity.js';
import { isHalted, isPaused } from '../services/halt.js';

const room = (tableId) => `table:${tableId}`;
// Guests watch from their own room so that everything emitted to the members'
// room — chat, the dealer's calls, anything that names a player — can never
// reach them by construction rather than by filtering.
const guestRoom = (tableId) => `table:${tableId}:guests`;

// A hard ceiling on anonymous connections: guests cost broadcast fan-out and
// memory, and unlike members there is no account to ban if someone opens a
// thousand of them.
const GUEST_MAX = 100;

const CHAT_KEEP = 30;

// What a signed-out visitor is allowed to say to the server: walk into a
// room, walk out of a room. Everything else answers "sign in".
const GUEST_OK = new Set(['table:join', 'table:leaveRoom']);

// The felt as a guest sees it: the game itself — cards, pots, actions — with
// every player identity replaced by their chair. The lobby already shows
// outsiders only seat counts; this keeps the table view telling the same
// story. Numeric ids stay (nothing public resolves them to a person), and
// hole cards were never in a null viewer's state to begin with.
function anonymizeForGuest(state) {
  return {
    ...state,
    seats: state.seats.map((s, i) => (s ? { ...s, nickname: `Seat ${i + 1}` } : null)),
  };
}

const VOID_MSG =
  'That hand was voided — the chips did not add up, so it did not count. ' +
  'Every stack is back where it started and nothing has been lost.';

const HALT_MSG = 'The club is paused while the host checks the books. Nothing has been lost.';

const PAUSE_MSG =
  'The host has paused the club — the current hand finishes, and seats and top-ups reopen when play resumes.';

// While paused, only what *starts* something is refused. The live hand still
// plays out (acting must work), and leaving always works — a pause never traps
// anyone's chips at a table.
const PAUSED_BLOCKED = new Set(['table:sit', 'table:topUp']);

const RANK_WORDS = {
  A: 'ace', K: 'king', Q: 'queen', J: 'jack', T: 'ten', 9: 'nine', 8: 'eight',
  7: 'seven', 6: 'six', 5: 'five', 4: 'four', 3: 'three', 2: 'deuce',
};
const RANK_ORDER = 'AKQJT98765432';
const pluralRank = (word) => (word === 'six' ? 'sixes' : `${word}s`);

// 'Ks','6d' -> 'king-six offsuit'; '7h','7c' -> 'pocket sevens'
export function holeWords(hole) {
  if (!hole || hole.length !== 2) return null;
  const [a, b] = hole;
  const ra = a.slice(0, -1);
  const rb = b.slice(0, -1);
  if (ra === rb) return `pocket ${pluralRank(RANK_WORDS[ra])}`;
  const [hi, lo] = RANK_ORDER.indexOf(ra) <= RANK_ORDER.indexOf(rb) ? [ra, rb] : [rb, ra];
  const suited = a.slice(-1) === b.slice(-1) ? 'suited' : 'offsuit';
  return `${RANK_WORDS[hi]}-${RANK_WORDS[lo]} ${suited}`;
}

const fmtChips = (chips) => (chips / 100).toFixed(2);

export function attachTableSockets(io, manager) {
  // Ephemeral per-table chat: late joiners get the recent scrollback.
  const chatHistory = new Map();
  const pushChat = (tableId, msg) => {
    const arr = chatHistory.get(tableId) ?? [];
    arr.push(msg);
    if (arr.length > CHAT_KEEP) arr.shift();
    chatHistory.set(tableId, arr);
  };
  io.use(async (socket, next) => {
    // No token at all is a guest at the rail: watch-only, capped, anonymous.
    // A token that is present but bad is still refused outright — an expired
    // member should be told to sign in again, not silently demoted to a
    // spectator of their own game.
    if (!socket.handshake.auth?.token) {
      const guests = [...io.of('/').sockets.values()].filter((s) => s.data.userId == null).length;
      if (guests >= GUEST_MAX) return next(new Error('The rail is full — try again in a bit'));
      socket.data.userId = null;
      socket.data.username = null;
      return next();
    }
    try {
      const decoded = decodeToken(socket.handshake.auth.token);
      await assertTokenCurrent(decoded);
      socket.data.userId = decoded.userId;
      socket.data.username = decoded.username;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  // Hole cards are viewer-specific, so state goes out per socket, never to
  // the room as a whole. Every guest socket counts as a watcher; members are
  // deduped by account.
  function watcherCount(tableId, memberSockets, guestSockets) {
    const seated = new Set(
      manager.tables.get(tableId)?.seats.filter(Boolean).map((s) => s.userId) ?? []
    );
    const members = new Set(
      memberSockets.map((s) => s.data.userId).filter((id) => !seated.has(id))
    ).size;
    return members + guestSockets.length;
  }

  async function broadcast(tableId) {
    const members = await io.in(room(tableId)).fetchSockets();
    const guests = await io.in(guestRoom(tableId)).fetchSockets();
    const watchers = watcherCount(tableId, members, guests);
    for (const s of members) {
      s.emit('table:state', { ...manager.state(tableId, s.data.userId), watchers, paused: isPaused() });
    }
    if (guests.length > 0) {
      // One anonymized state serves every guest — there is nothing
      // viewer-specific left in it.
      const state = { ...anonymizeForGuest(manager.state(tableId, null)), watchers, paused: isPaused() };
      for (const s of guests) s.emit('table:state', state);
    }
    return watchers;
  }
  manager.onChange = (tableId) => broadcast(tableId).catch((err) => console.error(err));

  // The dealer announces a pause and a resume in every room, so the table
  // itself says why nothing is being dealt.
  const dealerSays = (tableId, text) => {
    const msg = { system: true, userId: null, username: null, text, at: Date.now() };
    pushChat(tableId, msg);
    io.to(room(tableId)).emit('chat:message', { tableId, ...msg });
  };

  manager.onPauseChanged = (on) => {
    for (const tableId of manager.tables.keys()) {
      dealerSays(
        tableId,
        on
          ? PAUSE_MSG
          : 'The host has resumed play — hit "Deal me back in" when you\'re at your seat.'
      );
    }
  };

  // The creator's own pause on their own table.
  manager.onTablePauseChanged = (tableId, on, auto) => {
    dealerSays(
      tableId,
      on
        ? 'The host paused the table — the current hand finishes, and play is back within 3 minutes.'
        : auto
          ? 'Break\'s over — hit "Deal me back in" when you\'re at your seat.'
          : 'The host resumed the table — hit "Deal me back in" when you\'re at your seat.'
    );
  };

  // A voided hand is money-safe but it is not invisible: the table is told
  // plainly that the hand did not count and that nobody lost anything.
  manager.onHandVoided = (tableId) => {
    io.to(room(tableId)).emit('table:voided', { tableId, message: VOID_MSG });
    dealerSays(tableId, VOID_MSG);
  };
  // The dealer calls every pot in chat: winner, amount, and — at showdown —
  // the hand and the hole cards that made it. Fold wins reveal nothing.
  manager.onHandComplete = (tableId, summary) => {
    for (const w of summary.winners) {
      const withHand = w.hand ? ` with ${w.hand}` : '';
      const hole = holeWords(w.hole);
      const tail = summary.reason === 'folds' ? ' — everyone folded' : hole ? ` — ${hole}` : '';
      const msg = {
        system: true,
        userId: null,
        username: null,
        text: `${w.nickname} won ${fmtChips(w.amount)}${withHand}${tail}`,
        at: Date.now(),
      };
      pushChat(tableId, msg);
      io.to(room(tableId)).emit('chat:message', { tableId, ...msg });
    }
  };
  manager.onAfkCashOut = async (tableId, userId) => {
    const sockets = await io.in(room(tableId)).fetchSockets().catch(() => []);
    for (const s of sockets) {
      if (s.data.userId === userId) s.emit('table:afkCashOut', { tableId });
    }
  };

  async function hasOtherSocketInRoom(socket, tableId) {
    const sockets = await io.in(room(tableId)).fetchSockets();
    return sockets.some((s) => s.id !== socket.id && s.data.userId === socket.data.userId);
  }

  io.on('connection', (socket) => {
    const { userId, username } = socket.data;
    const isGuest = userId == null;

    // A player deep in a session talks over the socket, not HTTP, so without
    // this a three-hour game would look like three hours of idleness.
    // Guests have no account to keep warm.
    if (!isGuest) {
      touchActivity(userId);
      socket.onAny(() => touchActivity(userId));
    }

    // Flood guard: no legitimate client emits anywhere near this rate.
    const bucket = { count: 0, since: Date.now() };
    const flooded = () => {
      const now = Date.now();
      if (now - bucket.since > 2000) {
        bucket.since = now;
        bucket.count = 0;
      }
      return ++bucket.count > 25;
    };

    const handle = (event, fn) => {
      socket.on(event, async (payload, cb) => {
        const ack = typeof cb === 'function' ? cb : () => {};
        if (flooded()) return ack({ ok: false, error: 'Slow down' });
        // A guest can watch and stop watching. Every other event — sitting,
        // acting, chatting, showing, buying time — answers the same way, so
        // there is exactly one gate to reason about.
        if (isGuest && !GUEST_OK.has(event)) {
          return ack({ ok: false, error: 'Sign in to play' });
        }
        // Joining still works so a player can see the table and read why it is
        // stopped; nothing that could move a chip does.
        if (isHalted() && event !== 'table:join') return ack({ ok: false, error: HALT_MSG });
        if (isPaused() && PAUSED_BLOCKED.has(event)) return ack({ ok: false, error: PAUSE_MSG });
        try {
          const tableId = Number(payload?.tableId);
          if (!manager.has(tableId)) throw new Error('Table not found');
          ack({ ok: true, ...(await fn(tableId, payload ?? {})) });
        } catch (err) {
          ack({ ok: false, error: err.message });
        }
      });
    };

    // Private by design: the answer goes back on this one ack and is never
    // emitted to the room, so nobody learns that someone looked — nor gets to
    // needle the player who folded.
    handle('table:runout', async (tableId) => ({ board: manager.runout(tableId) }));

    handle('table:join', async (tableId) => {
      if (isGuest) {
        // A private room stays private: knowing its id is not an invitation.
        // Guests get the anonymized view, no chat scrollback, and leave no
        // presence footprint.
        if (manager.meta.get(tableId)?.isPrivate) {
          throw new Error('This is a private game — sign in to join it');
        }
        await socket.join(guestRoom(tableId));
        const watchers = (await broadcast(tableId).catch(() => 0)) ?? 0;
        return {
          state: { ...anonymizeForGuest(manager.state(tableId, null)), watchers },
          chat: [],
        };
      }
      await socket.join(room(tableId));
      await manager.setPresence(tableId, userId, true);
      await manager.reclaimSeat(tableId, userId);
      // Spectators don't trigger a presence broadcast, so push one so
      // everyone's watcher count updates — and the ack state matches the
      // broadcast shape.
      const watchers = (await broadcast(tableId).catch(() => 0)) ?? 0;
      return {
        state: { ...manager.state(tableId, userId), watchers },
        chat: chatHistory.get(tableId) ?? [],
      };
    });

    handle('chat:send', async (tableId, { text }) => {
      if (!socket.rooms.has(room(tableId))) throw new Error('Join the table first');
      const clean = String(text ?? '').trim().slice(0, 200);
      if (!clean) throw new Error('Say something first');
      const msg = { userId, username, text: clean, at: Date.now() };
      pushChat(tableId, msg);
      io.to(room(tableId)).emit('chat:message', { tableId, ...msg });
    });

    handle('table:leaveRoom', async (tableId) => {
      if (isGuest) {
        await socket.leave(guestRoom(tableId));
        broadcast(tableId).catch(() => {});
        return;
      }
      await socket.leave(room(tableId));
      if (!(await hasOtherSocketInRoom(socket, tableId))) {
        await manager.setPresence(tableId, userId, false);
      }
      broadcast(tableId).catch(() => {});
    });

    handle('table:sit', async (tableId, { seatIdx, buyIn }) => {
      await assertMember(userId);
      const balance = await manager.sit(tableId, userId, username, Number(seatIdx), Number(buyIn));
      await socket.join(room(tableId));
      return { balance, state: manager.state(tableId, userId) };
    });

    handle('table:topUp', async (tableId, { chips }) => {
      const balance = await manager.topUp(tableId, userId, Number(chips));
      return { balance };
    });

    handle('table:leave', async (tableId) => {
      return manager.leave(tableId, userId);
    });

    handle('table:pause', async (tableId) => {
      await manager.pauseTable(tableId, userId);
      return {};
    });

    handle('table:resume', async (tableId) => {
      await manager.resumeTable(tableId, userId);
      return {};
    });

    handle('table:kick', async (tableId, { userId: target }) => {
      const targetId = Number(target);
      const result = await manager.kick(tableId, userId, targetId);
      const sockets = await io.in(room(tableId)).fetchSockets();
      for (const s of sockets) {
        if (s.data.userId === targetId) {
          s.emit('table:kicked', { tableId, pending: result.pending });
        }
      }
      return result;
    });

    handle('table:sitIn', async (tableId) => {
      await manager.sitIn(tableId, userId);
    });

    handle('table:sitOut', async (tableId, { on }) => {
      await manager.sitOut(tableId, userId, Boolean(on));
    });

    handle('table:straddle', async (tableId, { on }) => {
      await manager.setStraddle(tableId, userId, Boolean(on));
    });

    handle('table:rit', async (tableId, { twice }) => {
      await manager.respondRit(tableId, userId, Boolean(twice));
    });

    // Showing is irreversible once seen, so the dealer calls it in chat too —
    // the between-hands pause is short, and scrollback outlives it.
    handle('table:show', async (tableId, { cards }) => {
      const indices = (Array.isArray(cards) ? cards : []).map(Number);
      const revealed = await manager.showCards(tableId, userId, indices);
      if (revealed.length) {
        const pretty = revealed
          .map((c) => c.slice(0, -1).replace('T', '10') + { s: '♠', h: '♥', d: '♦', c: '♣' }[c.slice(-1)])
          .join(' ');
        dealerSays(tableId, `${username} shows ${pretty}`);
      }
    });

    handle('table:time', async (tableId) => {
      await manager.useTimeBank(tableId, userId);
    });

    handle('table:act', async (tableId, { action }) => {
      if (action && action.to !== undefined) action = { ...action, to: Number(action.to) };
      await manager.act(tableId, userId, action);
      return { state: manager.state(tableId, userId) };
    });

    socket.on('disconnecting', () => {
      for (const r of socket.rooms) {
        if (!r.startsWith('table:')) continue;
        if (r.endsWith(':guests')) {
          // A departing guest only moves the watcher count.
          const tableId = Number(r.slice(6, -7));
          setTimeout(() => broadcast(tableId).catch(() => {}), 0);
          continue;
        }
        const tableId = Number(r.slice(6));
        hasOtherSocketInRoom(socket, tableId)
          .then((other) => (other ? null : manager.setPresence(tableId, userId, false)))
          .then(() => broadcast(tableId))
          .catch((err) => console.error(err));
      }
    });
  });
}
