import { Router } from 'express';
import bcrypt from 'bcrypt';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import {
  signToken,
  registerUser,
  flagResetRequest,
  resetPassword,
  changePassword,
  revokeAllSessions,
  setupTotp,
  enableTotp,
  disableTotp,
} from '../services/auth.js';
import { verifyTotp } from '../services/totp.js';
import { recordLogin } from '../services/activity.js';

const router = Router();

router.post('/register', async (req, res) => {
  const { username, password, invite } = req.body ?? {};
  try {
    return res.status(201).json(await registerUser(username, password, invite));
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Username is already taken' });
    }
    return res.status(400).json({ error: err.message });
  }
});

router.post('/login', async (req, res) => {
  const { username, password, code } = req.body ?? {};
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }

  const { rows } = await query(
    `SELECT id, username, password_hash, token_balance, token_version, totp_enabled, totp_secret,
            is_admin, member_until, stats_public, banned_at,
            (is_admin OR (member_until IS NOT NULL AND member_until > now())) AS is_member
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

  // Checked only once the password (and 2FA) is right, so the message can't be
  // used to work out which accounts exist or which are banned.
  if (user.banned_at) {
    return res.status(403).json({ error: 'Your account is not active — contact the host.' });
  }

  // Only a login that actually cleared 2FA counts as one.
  await recordLogin(user.id);

  return res.json({
    token: signToken(user),
    user: {
      id: user.id,
      username: user.username,
      token_balance: user.token_balance,
      is_admin: user.is_admin,
      is_member: user.is_member,
      member_until: user.member_until,
      stats_public: user.stats_public,
    },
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
    await flagResetRequest(username.trim());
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
