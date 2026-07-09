import { randomBytes } from 'node:crypto';
import { pool } from '../db/pool.js';

// Simulated crypto gateway: deposits get a mock address and confirm after a
// short "network" delay; withdrawals debit immediately and confirm the same
// way. Swap this module for a real provider integration later.
const CONFIRM_AFTER_MS = Number(process.env.CRYPTO_CONFIRM_MS ?? 8000);
const MAX_AMOUNT = 10000;

const mockAddress = () => `nrc1q${randomBytes(14).toString('hex')}`;

function validAmount(amount) {
  const n = Number(amount);
  return Number.isFinite(n) && n > 0 && n <= MAX_AMOUNT ? n.toFixed(2) : null;
}

// Confirms every due pending transfer and credits deposits, exactly once:
// the status flip and the balance credit share one transaction.
async function confirmDue(userId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE crypto_transfers
       SET status = 'confirmed', confirmed_at = now()
       WHERE user_id = $1 AND status = 'pending'
         AND created_at <= now() - ($2::int * interval '1 millisecond')
       RETURNING id, direction, amount`,
      [userId, CONFIRM_AFTER_MS]
    );
    for (const t of rows) {
      if (t.direction !== 'deposit') continue;
      await client.query(
        `UPDATE users SET token_balance = token_balance + $2 WHERE id = $1`,
        [userId, t.amount]
      );
      await client.query(
        `INSERT INTO token_transactions (user_id, amount, type) VALUES ($1, $2, 'deposit')`,
        [userId, t.amount]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getWallet(userId) {
  await confirmDue(userId);
  const { rows } = await pool.query(
    `SELECT id, direction, amount, address, status, created_at
     FROM crypto_transfers WHERE user_id = $1
     ORDER BY created_at DESC, id DESC LIMIT 10`,
    [userId]
  );
  const balance = await pool.query(`SELECT token_balance FROM users WHERE id = $1`, [userId]);
  return { balance: balance.rows[0].token_balance, transfers: rows };
}

export async function userTransactions(userId, limit = 50) {
  const { rows } = await pool.query(
    `SELECT tt.id, tt.amount, tt.type, tt.created_at, t.name AS table_name
     FROM token_transactions tt
     LEFT JOIN tables t ON t.id = tt.table_id
     WHERE tt.user_id = $1
     ORDER BY tt.id DESC
     LIMIT $2`,
    [userId, limit]
  );
  return rows;
}

export async function requestDeposit(userId, amount) {
  const value = validAmount(amount);
  if (!value) throw new Error(`Deposit must be between 0.01 and ${MAX_AMOUNT} tokens`);
  const { rows } = await pool.query(
    `INSERT INTO crypto_transfers (user_id, direction, amount, address)
     VALUES ($1, 'deposit', $2, $3)
     RETURNING id, direction, amount, address, status, created_at`,
    [userId, value, mockAddress()]
  );
  return rows[0];
}

export async function requestWithdrawal(userId, amount, address) {
  const value = validAmount(amount);
  if (!value) throw new Error(`Withdrawal must be between 0.01 and ${MAX_AMOUNT} tokens`);
  if (typeof address !== 'string' || address.trim().length < 8) {
    throw new Error('Enter the address to send to');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const debit = await client.query(
      `UPDATE users SET token_balance = token_balance - $2
       WHERE id = $1 AND token_balance >= $2
       RETURNING token_balance`,
      [userId, value]
    );
    if (!debit.rows[0]) throw new Error('Insufficient token balance');
    await client.query(
      `INSERT INTO token_transactions (user_id, amount, type) VALUES ($1, $2, 'withdrawal')`,
      [userId, `-${value}`]
    );
    const { rows } = await client.query(
      `INSERT INTO crypto_transfers (user_id, direction, amount, address)
       VALUES ($1, 'withdrawal', $2, $3)
       RETURNING id, direction, amount, address, status, created_at`,
      [userId, value, address.trim()]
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
