import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { query } from '../db/pool.js';
import { deposit, userStats, userHands } from '../db/tableStore.js';

const router = Router();

const MAX_DEPOSIT = 10000;

// Dev/test shortcut that mints tokens instantly — the simulated gateway at
// /api/wallet is the real flow. Never available in production.
router.post('/deposit', requireAuth, async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(404).json({ error: 'Not available' });
  }
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_DEPOSIT) {
    return res.status(400).json({ error: `Deposit must be between 0.01 and ${MAX_DEPOSIT} tokens` });
  }
  const balance = await deposit({ userId: req.userId, amount: amount.toFixed(2) });
  return res.json({ token_balance: balance });
});

router.get('/me/stats', requireAuth, async (req, res) => {
  return res.json({ stats: await userStats(req.userId) });
});

router.get('/me/hands', requireAuth, async (req, res) => {
  return res.json(await userHands(req.userId));
});

router.get('/me', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT id, username, token_balance, totp_enabled, created_at FROM users WHERE id = $1`,
    [req.userId]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  return res.json({ user: rows[0] });
});

export default router;
