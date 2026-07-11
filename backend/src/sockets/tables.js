import { decodeToken, assertTokenCurrent } from '../services/auth.js';
import { assertMember } from '../services/admin.js';

const room = (tableId) => `table:${tableId}`;

const CHAT_KEEP = 30;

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
    try {
      const decoded = decodeToken(socket.handshake.auth?.token);
      await assertTokenCurrent(decoded);
      socket.data.userId = decoded.userId;
      socket.data.username = decoded.username;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  // Hole cards are viewer-specific, so state goes out per socket, never to
  // the room as a whole.
  function watcherCount(tableId, sockets) {
    const seated = new Set(
      manager.tables.get(tableId)?.seats.filter(Boolean).map((s) => s.userId) ?? []
    );
    return new Set(sockets.map((s) => s.data.userId).filter((id) => !seated.has(id))).size;
  }

  async function broadcast(tableId) {
    const sockets = await io.in(room(tableId)).fetchSockets();
    const watchers = watcherCount(tableId, sockets);
    for (const s of sockets) {
      s.emit('table:state', { ...manager.state(tableId, s.data.userId), watchers });
    }
    return watchers;
  }
  manager.onChange = (tableId) => broadcast(tableId).catch((err) => console.error(err));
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
        try {
          const tableId = Number(payload?.tableId);
          if (!manager.has(tableId)) throw new Error('Table not found');
          ack({ ok: true, ...(await fn(tableId, payload ?? {})) });
        } catch (err) {
          ack({ ok: false, error: err.message });
        }
      });
    };

    handle('table:join', async (tableId) => {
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

    handle('table:straddle', async (tableId, { on }) => {
      await manager.setStraddle(tableId, userId, Boolean(on));
    });

    handle('table:rit', async (tableId, { twice }) => {
      await manager.respondRit(tableId, userId, Boolean(twice));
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
        const tableId = Number(r.slice(6));
        hasOtherSocketInRoom(socket, tableId)
          .then((other) => (other ? null : manager.setPresence(tableId, userId, false)))
          .then(() => broadcast(tableId))
          .catch((err) => console.error(err));
      }
    });
  });
}
