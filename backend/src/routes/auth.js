import { Router } from 'express';
import bcrypt from 'bcrypt';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import {
  signToken,
  requestPasswordReset,
  resetPassword,
  changePassword,
  revokeAllSessions,
  setupTotp,
  enableTotp,
  disableTotp,
} from '../services/auth.js';
import { verifyTotp } from '../services/totp.js';

const router = Router();

const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;

router.post('/register', async (req, res) => {
  const { username, password } = req.body ?? {};

  if (!USERNAME_RE.test(username ?? '')) {
    return res.status(400).json({ error: 'Username must be 3-32 characters: letters, numbers, underscore' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  try {
    const { rows } = await query(
      `INSERT INTO users (username, password_hash)
       VALUES ($1, $2)
       RETURNING id, username, token_balance, token_version`,
      [username, passwordHash]
    );
    const user = rows[0];
    return res.status(201).json({
      token: signToken(user),
      user: { id: user.id, username: user.username, token_balance: user.token_balance },
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Username is already taken' });
    }
    throw err;
  }
});

router.post('/login', async (req, res) => {
  const { username, password, code } = req.body ?? {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const { rows } = await query(
    `SELECT id, username, password_hash, token_balance, token_version, totp_enabled, totp_secret
     FROM users WHERE username = $1`,
    [username]
  );
  const user = rows[0];

  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  if (user.totp_enabled) {
    if (!code) return res.json({ requires2fa: true });
    if (!verifyTotp(user.totp_secret, code)) {
      return res.status(401).json({ error: 'That code didn’t match — check your authenticator app' });
    }
  }

  return res.json({
    token: signToken(user),
    user: { id: user.id, username: user.username, token_balance: user.token_balance },
  });
});

router.post('/2fa/setup', requireAuth, async (req, res) => {
  try {
    return res.json(await setupTotp(req.userId));
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/2fa/enable', requireAuth, async (req, res) => {
  try {
    await enableTotp(req.userId, req.body?.code);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/2fa/disable', requireAuth, async (req, res) => {
  try {
    await disableTotp(req.userId, req.body?.code);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/forgot', async (req, res) => {
  const { username } = req.body ?? {};
  if (typeof username === 'string' && username.length > 0) {
    const baseUrl = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
    await requestPasswordReset(username, baseUrl);
  }
  return res.json({ ok: true });
});

router.post('/reset', async (req, res) => {
  const { token, password } = req.body ?? {};
  try {
    await resetPassword(token ?? '', password);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  try {
    const token = await changePassword(req.userId, currentPassword, newPassword);
    return res.json({ token });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.post('/logout-all', requireAuth, async (req, res) => {
  await revokeAllSessions(req.userId);
  return res.json({ ok: true });
});

export default router;
