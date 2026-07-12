import { pool, query } from '../db/pool.js';

// Monthly membership: the player buys a month at a time by hand, the host can
// grant one, and the term expires on its own. Every charge lands in the ledger
// (type 'membership'); a host grant lands there too (type 'membership_grant').

export const MEMBERSHIP_PRICE = '5.00';

const ACTIVE = `(u.is_admin OR (u.member_until IS NOT NULL AND u.member_until > now()))`;

export async function membershipOf(userId) {
  const { rows } = await query(
    `SELECT u.member_until, ${ACTIVE} AS is_member FROM users u WHERE u.id = $1`,
    [userId]
  );
  return rows[0] ?? null;
}

// One click buys one month: 5.00 tokens off the balance, a month from now, one
// ledger row. Only once the term has actually run out — renewing early would
// bill a player for time they aren't using, so the guard is in the UPDATE
// itself and can't be raced.
export async function renewMembership(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE users
       SET token_balance = token_balance - $2,
           member_until = now() + interval '1 month'
       WHERE id = $1
         AND (member_until IS NULL OR member_until <= now())
         AND token_balance >= $2
       RETURNING id, token_balance`,
      [userId, MEMBERSHIP_PRICE]
    );
    if (!rows[0]) {
      await client.query('ROLLBACK');
      throw await renewalRefusal(userId);
    }
    await client.query(
      `INSERT INTO token_transactions (user_id, amount, type, note)
       VALUES ($1, $2, 'membership', 'Monthly membership')`,
      [userId, `-${MEMBERSHIP_PRICE}`]
    );
    await client.query('COMMIT');
    return { ...(await membershipOf(userId)), token_balance: rows[0].token_balance };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// The UPDATE matching nothing is ambiguous — say which of the three it was.
async function renewalRefusal(userId) {
  const { rows } = await query(
    `SELECT member_until, token_balance FROM users WHERE id = $1`,
    [userId]
  );
  if (!rows[0]) return new Error('No such player');
  if (rows[0].member_until && new Date(rows[0].member_until) > new Date()) {
    return new Error('Your membership is still active — renew it once it runs out');
  }
  return new Error(`You need ${MEMBERSHIP_PRICE} tokens to renew — top up first`);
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
