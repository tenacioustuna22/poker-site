import { pool } from './pool.js';

// Chips are integer cents; token balances are NUMERIC dollars. 1 chip = 0.01 tokens.
export const chipsToTokens = (chips) => (chips / 100).toFixed(2);

async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function recordTransaction(client, userId, amount, type, tableId = null) {
  return client.query(
    `INSERT INTO token_transactions (user_id, amount, type, table_id) VALUES ($1, $2, $3, $4)`,
    [userId, amount, type, tableId]
  );
}

async function debitTokens(client, userId, chips, type, tableId) {
  const tokens = chipsToTokens(chips);
  const { rows } = await client.query(
    `UPDATE users SET token_balance = token_balance - $2
     WHERE id = $1 AND token_balance >= $2
     RETURNING token_balance`,
    [userId, tokens]
  );
  if (!rows[0]) throw new Error('Insufficient token balance');
  await recordTransaction(client, userId, `-${tokens}`, type, tableId);
  return rows[0].token_balance;
}

async function creditTokens(client, userId, chips, type, tableId) {
  const tokens = chipsToTokens(chips);
  const { rows } = await client.query(
    `UPDATE users SET token_balance = token_balance + $2 WHERE id = $1 RETURNING token_balance`,
    [userId, tokens]
  );
  await recordTransaction(client, userId, tokens, type, tableId);
  return rows[0].token_balance;
}

export async function buyIn({ tableId, seatIdx, userId, chips }) {
  return withTransaction(async (client) => {
    const balance = await debitTokens(client, userId, chips, 'buy_in', tableId);
    await client.query(
      `INSERT INTO table_seats (table_id, seat_idx, user_id, chips) VALUES ($1, $2, $3, $4)`,
      [tableId, seatIdx, userId, chips]
    );
    return balance;
  });
}

export async function topUp({ tableId, userId, chips }) {
  return withTransaction(async (client) => {
    const balance = await debitTokens(client, userId, chips, 'top_up', tableId);
    await client.query(
      `UPDATE table_seats SET chips = chips + $3, updated_at = now()
       WHERE table_id = $1 AND user_id = $2`,
      [tableId, userId, chips]
    );
    return balance;
  });
}

export async function cashOut({ tableId, userId, chips }) {
  return withTransaction(async (client) => {
    await client.query(`DELETE FROM table_seats WHERE table_id = $1 AND user_id = $2`, [
      tableId,
      userId,
    ]);
    return creditTokens(client, userId, chips, 'cash_out', tableId);
  });
}

// Called once per completed hand: persists every remaining stack and settles
// players who left mid-hand, atomically. This is the durable boundary that
// crash recovery reverts to.
export async function syncHandBoundary({ tableId, seats, settlements }) {
  await withTransaction(async (client) => {
    for (const seat of seats) {
      await client.query(
        `UPDATE table_seats SET chips = $3, updated_at = now()
         WHERE table_id = $1 AND user_id = $2`,
        [tableId, seat.userId, seat.chips]
      );
    }
    for (const s of settlements) {
      await client.query(`DELETE FROM table_seats WHERE table_id = $1 AND user_id = $2`, [
        tableId,
        s.userId,
      ]);
      await creditTokens(client, s.userId, s.chips, 'cash_out', tableId);
    }
  });
}

export async function deposit({ userId, amount }) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE users SET token_balance = token_balance + $2 WHERE id = $1 RETURNING token_balance`,
      [userId, amount]
    );
    if (!rows[0]) throw new Error('User not found');
    await recordTransaction(client, userId, amount, 'deposit');
    return rows[0].token_balance;
  });
}

export async function loadTables() {
  const { rows: tables } = await pool.query(`SELECT * FROM tables ORDER BY id`);
  const { rows: seats } = await pool.query(
    `SELECT ts.*, u.username FROM table_seats ts JOIN users u ON u.id = ts.user_id`
  );
  return tables.map((t) => ({
    ...t,
    seats: seats.filter((s) => s.table_id === t.id),
  }));
}

export async function seedTables(defs) {
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM tables`);
  if (rows[0].n > 0) return;
  for (const d of defs) {
    await pool.query(
      `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in, max_seats)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [d.name, d.smallBlind, d.bigBlind, d.minBuyIn, d.maxBuyIn, d.maxSeats ?? 8]
    );
  }
}
