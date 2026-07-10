import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { query } from '../db/pool.js';
import { userStats, userHands, userTransactions, leaderboard } from '../db/tableStore.js';

const router = Router();

router.get('/me/transactions', requireAuth, async (req, res) => {
  return res.json({ transactions: await userTransactions(req.userId) });
});

router.get('/leaderboard', requireAuth, async (_req, res) => {
  return res.json(await leaderboard());
});

router.get('/me/stats', requireAuth, async (req, res) => {
  return res.json({ stats: await userStats(req.userId) });
});

router.get('/me/hands', requireAuth, async (req, res) => {
  return res.json(await userHands(req.userId));
});

router.get('/me', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT id, username, token_balance, totp_enabled, is_admin, is_member, created_at
     FROM users WHERE id = $1`,
    [req.userId]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  return res.json({ user: rows[0] });
});

export default router;
