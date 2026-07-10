import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  assertAdmin,
  listPlayers,
  supply,
  recentAdjustments,
  setMember,
  adjustBalance,
  createInvite,
  listInvites,
} from '../services/admin.js';
import { issueResetCode } from '../services/auth.js';
import { log } from '../log.js';

const router = Router();

router.use(requireAuth, async (req, res, next) => {
  try {
    await assertAdmin(req.userId);
    next();
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

router.get('/overview', async (_req, res) => {
  const [players, supplyTotals, adjustments, invites] = await Promise.all([
    listPlayers(),
    supply(),
    recentAdjustments(),
    listInvites(),
  ]);
  res.json({ players, supply: supplyTotals, adjustments, invites });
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

export default router;
