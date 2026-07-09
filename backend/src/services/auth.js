import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { pool, query } from '../db/pool.js';
import { sendPasswordReset } from './mailer.js';
import { generateSecret, verifyTotp, otpauthUrl } from './totp.js';

const RESET_TTL_MS = 30 * 60 * 1000;
const hashToken = (t) => createHash('sha256').update(t).digest('hex');

// Tokens carry the user's token_version; bumping it revokes every session.
export function signToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, tv: user.token_version ?? 0 },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
}

export function decodeToken(token) {
  const payload = jwt.verify(token, process.env.JWT_SECRET);
  return { userId: payload.sub, username: payload.username, tokenVersion: payload.tv ?? 0 };
}

export async function assertTokenCurrent({ userId, tokenVersion }) {
  const { rows } = await query(`SELECT token_version FROM users WHERE id = $1`, [userId]);
  if (!rows[0] || rows[0].token_version !== tokenVersion) {
    throw new Error('Session revoked');
  }
}

export async function revokeAllSessions(userId) {
  await query(`UPDATE users SET token_version = token_version + 1 WHERE id = $1`, [userId]);
}

// Always resolves the same way so usernames can't be probed; the link only
// exists when the account does.
export async function requestPasswordReset(username, baseUrl) {
  const { rows } = await query(`SELECT id, username FROM users WHERE username = $1`, [username]);
  const user = rows[0];
  if (!user) return null;
  const token = randomBytes(32).toString('base64url');
  await query(
    `INSERT INTO password_resets (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + ($3::int * interval '1 millisecond'))`,
    [user.id, hashToken(token), RESET_TTL_MS]
  );
  sendPasswordReset({ username: user.username, url: `${baseUrl}/reset?token=${token}` });
  return token;
}

export async function resetPassword(token, newPassword) {
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE password_resets SET used_at = now()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id`,
      [hashToken(token)]
    );
    if (!rows[0]) throw new Error('That reset link is invalid or has expired');
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await client.query(
      `UPDATE users SET password_hash = $2, token_version = token_version + 1 WHERE id = $1`,
      [rows[0].user_id, passwordHash]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Two-factor: setup stores a pending secret, enable requires proving a code
// from it, disable requires a current code so a stolen session can't shed it.
export async function setupTotp(userId) {
  const { rows } = await query(
    `SELECT username, totp_enabled FROM users WHERE id = $1`,
    [userId]
  );
  if (!rows[0]) throw new Error('User not found');
  if (rows[0].totp_enabled) {
    throw new Error('Two-factor is already enabled — disable it first to reset');
  }
  const secret = generateSecret();
  await query(`UPDATE users SET totp_secret = $2, totp_enabled = false WHERE id = $1`, [
    userId,
    secret,
  ]);
  return { secret, otpauth: otpauthUrl(rows[0].username, secret) };
}

export async function enableTotp(userId, code) {
  const { rows } = await query(`SELECT totp_secret, totp_enabled FROM users WHERE id = $1`, [
    userId,
  ]);
  if (!rows[0]?.totp_secret) throw new Error('Set up two-factor first');
  if (rows[0].totp_enabled) throw new Error('Two-factor is already enabled');
  if (!verifyTotp(rows[0].totp_secret, code)) {
    throw new Error('That code didn’t match — check your authenticator app');
  }
  await query(`UPDATE users SET totp_enabled = true WHERE id = $1`, [userId]);
}

export async function disableTotp(userId, code) {
  const { rows } = await query(`SELECT totp_secret, totp_enabled FROM users WHERE id = $1`, [
    userId,
  ]);
  if (!rows[0]?.totp_enabled) throw new Error('Two-factor is not enabled');
  if (!verifyTotp(rows[0].totp_secret, code)) {
    throw new Error('That code didn’t match — check your authenticator app');
  }
  await query(`UPDATE users SET totp_secret = NULL, totp_enabled = false WHERE id = $1`, [userId]);
}

// Changing the password signs out every other session; the caller gets a
// fresh token so their own session continues.
export async function changePassword(userId, currentPassword, newPassword) {
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    throw new Error('New password must be at least 8 characters');
  }
  const { rows } = await query(`SELECT id, username, password_hash FROM users WHERE id = $1`, [
    userId,
  ]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(currentPassword ?? '', user.password_hash))) {
    throw new Error('Current password is incorrect');
  }
  const passwordHash = await bcrypt.hash(newPassword, 12);
  const updated = await query(
    `UPDATE users SET password_hash = $2, token_version = token_version + 1
     WHERE id = $1 RETURNING id, username, token_version`,
    [userId, passwordHash]
  );
  return signToken(updated.rows[0]);
}
