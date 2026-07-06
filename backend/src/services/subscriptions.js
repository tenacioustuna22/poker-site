import { pool } from '../db/pool.js';

export const PRICES = { monthly: '9.99', yearly: '100.00' };
const PERIODS = { monthly: '1 month', yearly: '1 year' };

// Charges the plan price from the token balance; returns false when the
// balance can't cover it (the membership simply stays lapsed).
async function chargeAndExtend(client, userId, plan) {
  const price = PRICES[plan];
  const { rows } = await client.query(
    `UPDATE users
     SET token_balance = token_balance - $2,
         sub_plan = $3,
         sub_period_end = now() + $4::interval,
         sub_trial_ends_at = NULL,
         sub_auto_renew = true
     WHERE id = $1 AND token_balance >= $2
     RETURNING id`,
    [userId, price, plan, PERIODS[plan]]
  );
  if (!rows[0]) return false;
  await client.query(
    `INSERT INTO token_transactions (user_id, amount, type) VALUES ($1, $2, 'subscription')`,
    [userId, `-${price}`]
  );
  return true;
}

function toStatus(row) {
  const now = Date.now();
  const periodEnd = row.sub_period_end ? new Date(row.sub_period_end) : null;
  const trialEnd = row.sub_trial_ends_at ? new Date(row.sub_trial_ends_at) : null;
  const active = Boolean(periodEnd && periodEnd.getTime() > now);
  return {
    plan: row.sub_plan,
    active,
    inTrial: active && Boolean(trialEnd && trialEnd.getTime() > now),
    autoRenew: row.sub_auto_renew,
    trialAvailable: row.sub_plan === null,
    periodEnd: periodEnd?.toISOString() ?? null,
    prices: PRICES,
  };
}

// The free month is never started silently: the player accepts it (and its
// auto-renewal terms) explicitly. One per account.
export async function startTrial(userId) {
  const { rows } = await pool.query(
    `UPDATE users
     SET sub_plan = 'monthly',
         sub_period_end = now() + interval '1 month',
         sub_trial_ends_at = now() + interval '1 month',
         sub_auto_renew = true
     WHERE id = $1 AND sub_plan IS NULL
     RETURNING id`,
    [userId]
  );
  if (!rows[0]) throw new Error('The free month has already been used on this account');
  return getSubscription(userId);
}

// Lazy renewal: a lapsed auto-renewing member is charged from their balance
// the next time their status matters. No clocks or cron — crash-safe.
export async function getSubscription(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, sub_plan, sub_period_end, sub_trial_ends_at, sub_auto_renew
       FROM users WHERE id = $1 FOR UPDATE`,
      [userId]
    );
    let user = rows[0];
    if (!user) throw new Error('User not found');

    if (user.sub_plan && new Date(user.sub_period_end) <= new Date() && user.sub_auto_renew) {
      if (await chargeAndExtend(client, userId, user.sub_plan)) {
        const renewed = await client.query(
          `SELECT sub_plan, sub_period_end, sub_trial_ends_at, sub_auto_renew FROM users WHERE id = $1`,
          [userId]
        );
        user = renewed.rows[0];
      }
    }
    await client.query('COMMIT');
    return toStatus(user);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Cancel during the free month terminates immediately (per the PRD);
// afterwards the paid period runs out and simply doesn't renew.
export async function cancelSubscription(userId) {
  await pool.query(
    `UPDATE users
     SET sub_auto_renew = false,
         sub_period_end = CASE
           WHEN sub_trial_ends_at IS NOT NULL AND sub_trial_ends_at > now() THEN now()
           ELSE sub_period_end
         END
     WHERE id = $1`,
    [userId]
  );
  return getSubscription(userId);
}

export async function resumeSubscription(userId) {
  await pool.query(
    `UPDATE users SET sub_auto_renew = true
     WHERE id = $1 AND sub_period_end > now()`,
    [userId]
  );
  return getSubscription(userId);
}

// Buying a plan charges the balance now and starts the period now — used to
// renew a lapsed membership or to switch to yearly (which ends any trial).
export async function purchaseSubscription(userId, plan) {
  if (!PRICES[plan]) throw new Error('Unknown plan');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const charged = await chargeAndExtend(client, userId, plan);
    if (!charged) {
      throw new Error(`You need ${PRICES[plan]} tokens for the ${plan} plan — add tokens first`);
    }
    await client.query('COMMIT');
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return getSubscription(userId);
}

export async function assertActiveMember(userId) {
  const sub = await getSubscription(userId);
  if (!sub.active) {
    throw new Error(
      sub.trialAvailable
        ? 'Start your free month in the lobby to take a seat'
        : 'Your membership has ended — renew it in the lobby to take a seat'
    );
  }
}
