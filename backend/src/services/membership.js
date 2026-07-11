import { pool, query } from '../db/pool.js';

// Monthly membership: the host grants months, the term expires on its own,
// and players who explicitly opted in are auto-renewed for 5.00 tokens from
// their balance. Every charge lands in the ledger (type 'membership').

export const MEMBERSHIP_PRICE = '5.00';

const ACTIVE = `(u.is_admin OR (u.member_until IS NOT NULL AND u.member_until > now()))`;

export async function membershipOf(userId) {
  const { rows } = await query(
    `SELECT u.member_until, u.member_autorenew, ${ACTIVE} AS is_member
     FROM users u WHERE u.id = $1`,
    [userId]
  );
  return rows[0] ?? null;
}

// The opt-in is the player's own, explicit call. Turning it on while lapsed
// (but not revoked) settles the renewal right away.
export async function setAutorenew(userId, on) {
  const { rows } = await query(
    `UPDATE users SET member_autorenew = $2 WHERE id = $1 RETURNING id`,
    [userId, Boolean(on)]
  );
  if (!rows[0]) throw new Error('No such player');
  if (on) await renewOne(userId);
  return membershipOf(userId);
}

// One renewal, one transaction: extend the term a month past its end (or
// from now, if it lapsed a while ago) and take the fee — but only if the
// term exists, has run out, the opt-in is on, and the balance covers it.
export async function renewOne(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE users
       SET token_balance = token_balance - $2,
           member_until = GREATEST(member_until, now()) + interval '1 month'
       WHERE id = $1 AND member_autorenew
         AND member_until IS NOT NULL AND member_until <= now()
         AND token_balance >= $2
       RETURNING id`,
      [userId, MEMBERSHIP_PRICE]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `INSERT INTO token_transactions (user_id, amount, type, note)
       VALUES ($1, $2, 'membership', 'Monthly membership auto-renewal')`,
      [userId, `-${MEMBERSHIP_PRICE}`]
    );
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function renewDue() {
  const { rows } = await query(
    `SELECT id FROM users
     WHERE member_autorenew AND member_until IS NOT NULL AND member_until <= now()
       AND token_balance >= $1`,
    [MEMBERSHIP_PRICE]
  );
  const renewed = [];
  for (const { id } of rows) {
    if (await renewOne(id)) renewed.push(id);
  }
  return renewed;
}

// Seated players whose membership ran out keep their seat for a grace
// window (or until they stand up); past it they get cashed out.
export async function lapsedSeated(graceMs) {
  const { rows } = await query(
    `SELECT ts.table_id, ts.user_id FROM table_seats ts
     JOIN users u ON u.id = ts.user_id
     WHERE NOT u.is_admin
       AND (u.member_until IS NULL
            OR u.member_until < now() - ($1::bigint || ' milliseconds')::interval)`,
    [graceMs]
  );
  return rows;
}
