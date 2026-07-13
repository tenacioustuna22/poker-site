import { pool, query } from '../db/pool.js';
import { newCode } from './codes.js';

// The admin account is the only mint. Every balance change lands in the
// ledger (type 'admin'), so balance == ledger-sum stays provable.

export async function assertAdmin(userId) {
  const { rows } = await query(`SELECT is_admin, totp_enabled FROM users WHERE id = $1`, [userId]);
  if (!rows[0]?.is_admin) throw new Error('Admin only');
  // The admin account is the mint — in production it must carry 2FA.
  if (process.env.NODE_ENV === 'production' && !rows[0].totp_enabled) {
    throw new Error('Enable two-factor sign-in on your account before using admin controls');
  }
}

export async function assertMember(userId) {
  const { rows } = await query(
    `SELECT (is_admin OR (member_until IS NOT NULL AND member_until > now())) AS active
     FROM users WHERE id = $1`,
    [userId]
  );
  if (!rows[0]?.active) {
    throw new Error('Membership required — ask the host to switch you on');
  }
}

export async function listPlayers() {
  const { rows } = await query(
    `SELECT u.id, u.username, u.token_balance, u.member_until,
            (u.member_until IS NOT NULL AND u.member_until > now()) AS is_member,
            u.is_admin, u.totp_enabled, u.last_login_at, u.last_active_at, u.banned_at,
            u.created_at, u.reset_requested_at, coalesce(sum(ts.chips), 0)::int AS chips_in_play
     FROM users u
     LEFT JOIN table_seats ts ON ts.user_id = u.id
     GROUP BY u.id
     ORDER BY u.username`
  );
  return rows;
}

export async function supply() {
  const { rows } = await query(
    `SELECT
       (SELECT coalesce(sum(token_balance), 0) FROM users) AS in_balances,
       (SELECT coalesce(sum(chips), 0) FROM table_seats) AS on_tables,
       (SELECT coalesce(sum(amount), 0) FROM token_transactions WHERE type = 'admin') AS granted`
  );
  const s = rows[0];
  return {
    inBalances: s.in_balances,
    onTables: (Number(s.on_tables) / 100).toFixed(2),
    granted: s.granted,
  };
}

export async function recentAdjustments(limit = 20) {
  const { rows } = await query(
    `SELECT tt.id, tt.amount, tt.note, tt.created_at, u.username
     FROM token_transactions tt
     JOIN users u ON u.id = tt.user_id
     WHERE tt.type = 'admin'
     ORDER BY tt.id DESC
     LIMIT $1`,
    [limit]
  );
  return rows;
}

// Granting adds a month on top of whatever term remains (or starts one now);
// revoking ends the term immediately. Neither moves a token, but both land in
// the ledger at 0.00 so every membership the host touches leaves a trace — a
// revoke is the one thing that lets a player buy a second month the same day,
// so without it the books can't explain the charge.
export async function setMember(userId, member) {
  if (!member) return revokeMember(userId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE users
       SET member_until = GREATEST(coalesce(member_until, now()), now()) + interval '1 month'
       WHERE id = $1
       RETURNING id, member_until`,
      [userId]
    );
    if (!rows[0]) throw new Error('No such player');
    await client.query(
      `INSERT INTO token_transactions (user_id, amount, type, note)
       VALUES ($1, '0.00', 'membership_grant', 'Host-granted month')`,
      [userId]
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Only a term that actually existed is worth recording — revoking a player who
// was already lapsed is a no-op, and logging it would be noise in the books.
async function revokeMember(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: before } = await client.query(
      `SELECT member_until FROM users WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    if (!before[0]) throw new Error('No such player');
    const { rows } = await client.query(
      `UPDATE users SET member_until = NULL WHERE id = $1 RETURNING id, member_until`,
      [userId]
    );
    if (before[0].member_until) {
      await client.query(
        `INSERT INTO token_transactions (user_id, amount, type, note)
         VALUES ($1, '0.00', 'membership_revoke', 'Host revoked the remaining term')`,
        [userId]
      );
    }
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Banning bumps token_version in the same statement, which is what actually
// ends the session — every live JWT stops verifying at once. The balance is
// deliberately untouched: a banned player is still owed their tokens, and the
// host still has to be able to settle up.
export async function setBanned(userId, banned) {
  const { rows: target } = await query(`SELECT is_admin FROM users WHERE id = $1`, [userId]);
  if (!target[0]) throw new Error('No such player');
  if (target[0].is_admin && banned) throw new Error('The host cannot be banned');

  const { rows } = await query(
    banned
      ? `UPDATE users
         SET banned_at = coalesce(banned_at, now()), token_version = token_version + 1
         WHERE id = $1 RETURNING id, banned_at`
      : `UPDATE users SET banned_at = NULL WHERE id = $1 RETURNING id, banned_at`,
    [userId]
  );
  return rows[0];
}

export async function seatedTables(userId) {
  const { rows } = await query(`SELECT table_id FROM table_seats WHERE user_id = $1`, [userId]);
  return rows.map((r) => r.table_id);
}

// Positive credits, negative debits; a debit can't take the balance below
// zero and never touches chips already at a table.
export async function adjustBalance(userId, amount, note) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value === 0 || Math.abs(value) > 100000) {
    throw new Error('Enter a non-zero amount up to 100000');
  }
  const signed = value.toFixed(2);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE users SET token_balance = token_balance + $2
       WHERE id = $1 AND token_balance + $2 >= 0
       RETURNING token_balance`,
      [userId, signed]
    );
    if (!rows[0]) {
      throw new Error('That would take the balance below zero (chips at tables are untouched)');
    }
    await client.query(
      `INSERT INTO token_transactions (user_id, amount, type, note) VALUES ($1, $2, 'admin', $3)`,
      [userId, signed, String(note ?? '').trim().slice(0, 200) || null]
    );
    await client.query('COMMIT');
    return rows[0].token_balance;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function createInvite(adminId) {
  for (let attempt = 0; ; attempt++) {
    try {
      const code = newCode();
      await query(`INSERT INTO invite_codes (code, created_by) VALUES ($1, $2)`, [code, adminId]);
      return code;
    } catch (err) {
      if (err.code !== '23505' || attempt >= 2) throw err;
    }
  }
}

export async function listInvites() {
  const { rows } = await query(
    `SELECT ic.code, ic.created_at, ic.used_at, u.username AS used_by
     FROM invite_codes ic
     LEFT JOIN users u ON u.id = ic.used_by
     ORDER BY ic.created_at DESC
     LIMIT 30`
  );
  return rows;
}
