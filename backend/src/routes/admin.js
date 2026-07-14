import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  assertAdmin,
  listPlayers,
  supply,
  recentAdjustments,
  setMember,
  setBanned,
  seatedTables,
  adjustBalance,
  createInvite,
  listInvites,
} from '../services/admin.js';
import { issueResetCode } from '../services/auth.js';
import { haltState, lastAudit, auditSilenceMs, setPaused, pauseState } from '../services/halt.js';
import { log } from '../log.js';

export default function adminRoutes(manager, io) {
const router = Router();

router.use(requireAuth, async (req, res, next) => {
  try {
    await assertAdmin(req.userId);
    next();
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// The host's pause. The current hand finishes and cash-outs keep working —
// only what starts something is held: new hands, new seats, buy-ins, top-ups.
router.post('/pause', async (req, res) => {
  const on = Boolean(req.body?.on);
  try {
    const paused = await setPaused(on);
    manager.onPauseChanged?.(on);
    // Resuming sits everyone out first: after a break, presence is proven by a
    // click, not assumed — nobody gets blinded for having stepped away.
    if (on) manager.nudgeAll();
    else manager.sitOutAll();
    log.info({ admin: req.userId, on }, 'host pause toggled');
    res.json({ paused });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Banning has to reach three places at once, or it isn't a ban: the flag stops
// the next login, bumping token_version kills every JWT they hold, and their
// live sockets have to be cut — a socket authenticates once at handshake, so an
// open one would otherwise keep working. Cashing them out first means their
// chips land back in their (frozen) balance instead of stranding on a felt.
router.post('/players/:id/ban', async (req, res) => {
  const playerId = Number(req.params.id);
  const banned = Boolean(req.body?.banned);
  try {
    const result = await setBanned(playerId, banned);
    if (banned) {
      for (const tableId of await seatedTables(playerId)) {
        await manager.leave(tableId, playerId).catch(() => {});
      }
      for (const socket of await io.fetchSockets()) {
        if (socket.data.userId === playerId) socket.disconnect(true);
      }
    }
    log.info({ admin: req.userId, player: playerId, banned }, 'player access changed');
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/overview', async (_req, res) => {
  const [players, supplyTotals, adjustments, invites] = await Promise.all([
    listPlayers(),
    supply(),
    recentAdjustments(),
    listInvites(),
  ]);
  res.json({
    players,
    supply: supplyTotals,
    adjustments,
    invites,
    halt: haltState(),
    paused: pauseState(),
    audit: { lastAt: lastAudit(), silentHours: auditSilenceMs() / 3600000 },
  });
});

router.post('/players/:id/member', async (req, res) => {
  try {
    const result = await setMember(Number(req.params.id), req.body?.member);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/players/:id/adjust', async (req, res) => {
  try {
    const balance = await adjustBalance(Number(req.params.id), req.body?.amount, req.body?.note);
    log.info(
      { admin: req.userId, player: Number(req.params.id), amount: req.body?.amount },
      'admin balance adjustment'
    );
    res.json({ token_balance: balance });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/invites', async (req, res) => {
  res.status(201).json({ code: await createInvite(req.userId) });
});

router.post('/players/:id/reset-code', async (req, res) => {
  try {
    const result = await issueResetCode(Number(req.params.id));
    log.info({ admin: req.userId, player: Number(req.params.id) }, 'password reset code issued');
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

  return router;
}
