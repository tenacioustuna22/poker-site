import { createHash } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { pool, query } from '../db/pool.js';
import { newCode } from './codes.js';
import { generateSecret, verifyTotp, otpauthUrl } from './totp.js';

const hashToken = (t) => createHash('sha256').update(t).digest('hex');
const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;

// Friends-only: registration consumes a single-use invite from the host.
// The first account on an empty database becomes the admin (and a member).
export async function registerUser(username, password, inviteCode) {
  if (!USERNAME_RE.test(username ?? '')) {
    throw new Error('Username must be 3-32 characters: letters, numbers, underscore');
  }
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: count } = await client.query(`SELECT count(*)::int AS n FROM users`);
    const first = count[0].n === 0;
    let claimedCode = null;
    if (!first) {
      const code = String(inviteCode ?? '').trim().toUpperCase();
      if (!code) throw new Error('An invite code from the host is required');
      const claim = await client.query(
        `UPDATE invite_codes SET used_at = now()
         WHERE code = $1 AND used_by IS NULL
         RETURNING code`,
        [code]
      );
      if (!claim.rows[0]) throw new Error('That invite code is invalid or already used');
      claimedCode = claim.rows[0].code;
    }
    // Signing up hands back a token, so it is a login — and without stamping the
    // clocks here a brand-new account reads as never-seen, which sorts it
    // straight into the inactive pile the moment it is created.
    const { rows } = await client.query(
      `INSERT INTO users (username, password_hash, is_admin, last_login_at, last_active_at)
       VALUES ($1, $2, $3, now(), now())
       RETURNING id, username, token_balance, token_version, is_admin`,
      [username, passwordHash, first]
    );
    const user = rows[0];
    if (claimedCode) {
      await client.query(`UPDATE invite_codes SET used_by = $2 WHERE code = $1`, [
        claimedCode,
        user.id,
      ]);
    }
    await client.query('COMMIT');
    return {
      token: signToken(user),
      user: {
        id: user.id,
        username: user.username,
        token_balance: user.token_balance,
        is_admin: user.is_admin,
        is_member: user.is_admin,
        member_until: null,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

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

// Every authenticated path — HTTP and socket handshake alike — comes through
// here, so a ban checked here holds everywhere, even if some future caller
// forgets about it.
export async function assertTokenCurrent({ userId, tokenVersion }) {
  const { rows } = await query(
    `SELECT token_version, banned_at FROM users WHERE id = $1`,
    [userId]
  );
  if (!rows[0] || rows[0].token_version !== tokenVersion) {
    throw new Error('Session revoked');
  }
  if (rows[0].banned_at) {
    throw new Error('Account is not active');
  }
}

export async function revokeAllSessions(userId) {
  await query(`UPDATE users SET token_version = token_version + 1 WHERE id = $1`, [userId]);
}

// There is no mail: a forgotten password raises a hand on the host's admin
// page. Always resolves the same way so usernames can't be probed.
export async function flagResetRequest(username) {
  await query(`UPDATE users SET reset_requested_at = now() WHERE username = $1`, [username]);
}

// The host mints a one-time code and relays it out-of-band (text, Discord).
// Only the hash is stored; a fresh code retires any outstanding one.
export async function issueResetCode(userId) {
  const code = newCode();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE users SET reset_requested_at = NULL WHERE id = $1 RETURNING username`,
      [userId]
    );
    if (!rows[0]) throw new Error('No such player');
    await client.query(
      `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
      [userId]
    );
    await client.query(
      `INSERT INTO password_resets (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 hour')`,
      [userId, hashToken(code)]
    );
    await client.query('COMMIT');
    return { code, username: rows[0].username };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function resetPassword(code, newPassword) {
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
      [hashToken(String(code ?? '').trim().toUpperCase())]
    );
    if (!rows[0]) throw new Error('That reset code is invalid or has expired');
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
