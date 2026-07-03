import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { query } from '../db/pool.js';

const router = Router();

router.get('/me', requireAuth, async (req, res) => {
  const { rows } = await query(
    `SELECT id, username, token_balance, created_at FROM users WHERE id = $1`,
    [req.userId]
  );
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  return res.json({ user: rows[0] });
});

export default router;
