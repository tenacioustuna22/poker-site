import { Router } from 'express';
import { query } from '../db/pool.js';
import { createInvite } from '../services/admin.js';

// Test-harness helpers, mounted only outside production: smoke/e2e scripts
// bootstrap an admin and mint invite codes without touching real flows.
const router = Router();

router.post('/promote', async (req, res) => {
  const { rows } = await query(
    `UPDATE users SET is_admin = true, member_until = now() + interval '10 years'
     WHERE username = $1 RETURNING id, username`,
    [req.body?.username ?? '']
  );
  if (!rows[0]) return res.status(404).json({ error: 'No such user' });
  return res.json(rows[0]);
});

router.post('/invite', async (_req, res) => {
  const { rows } = await query(`SELECT id FROM users ORDER BY id LIMIT 1`);
  if (!rows[0]) return res.status(400).json({ error: 'No users yet — first signup needs no invite' });
  return res.status(201).json({ code: await createInvite(rows[0].id) });
});

export default router;
