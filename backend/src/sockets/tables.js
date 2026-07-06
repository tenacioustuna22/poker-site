import { verifyToken } from '../middleware/auth.js';
import { assertActiveMember } from '../services/subscriptions.js';

const room = (tableId) => `table:${tableId}`;

export function attachTableSockets(io, manager) {
  io.use((socket, next) => {
    try {
      const { userId, username } = verifyToken(socket.handshake.auth?.token);
      socket.data.userId = userId;
      socket.data.username = username;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  // Hole cards are viewer-specific, so state goes out per socket, never to
  // the room as a whole.
  async function broadcast(tableId) {
    const sockets = await io.in(room(tableId)).fetchSockets();
    for (const s of sockets) {
      s.emit('table:state', manager.state(tableId, s.data.userId));
    }
  }
  manager.onChange = (tableId) => broadcast(tableId).catch((err) => console.error(err));

  async function hasOtherSocketInRoom(socket, tableId) {
    const sockets = await io.in(room(tableId)).fetchSockets();
    return sockets.some((s) => s.id !== socket.id && s.data.userId === socket.data.userId);
  }

  io.on('connection', (socket) => {
    const { userId, username } = socket.data;

    const handle = (event, fn) => {
      socket.on(event, async (payload, cb) => {
        const ack = typeof cb === 'function' ? cb : () => {};
        try {
          const tableId = Number(payload?.tableId);
          if (!manager.has(tableId)) throw new Error('Table not found');
          ack({ ok: true, ...((await fn(tableId, payload ?? {})) ?? {}) });
        } catch (err) {
          ack({ ok: false, error: err.message });
        }
      });
    };

    handle('table:join', async (tableId) => {
      await socket.join(room(tableId));
      await manager.setPresence(tableId, userId, true);
      return { state: manager.state(tableId, userId) };
    });

    handle('table:leaveRoom', async (tableId) => {
      await socket.leave(room(tableId));
      if (!(await hasOtherSocketInRoom(socket, tableId))) {
        await manager.setPresence(tableId, userId, false);
      }
    });

    handle('table:sit', async (tableId, { seatIdx, buyIn }) => {
      await assertActiveMember(userId);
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
          .catch((err) => console.error(err));
      }
    });
  });
}
