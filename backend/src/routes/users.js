import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { query } from '../db/pool.js';
import { userStats, userHands, userTransactions, leaderboard } from '../db/tableStore.js';
import { setAutorenew } from '../services/membership.js';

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
    `SELECT id, username, token_balance, totp_enabled, is_admin, created_at,
            member_until, member_autorenew,
            (is_admin OR (member_until IS NOT NULL AND member_until > now())) AS is_member
     FROM users WHERE id = $1`,
    [req.userId]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  return res.json({ user: rows[0] });
});

// The auto-renew opt-in is the player's own switch: 5.00 tokens a month,
// taken from their balance when the term runs out. Never on by default.
router.post('/me/autorenew', requireAuth, async (req, res) => {
  try {
    return res.json(await setAutorenew(req.userId, Boolean(req.body?.on)));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

export default router;
