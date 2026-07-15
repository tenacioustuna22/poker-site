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

// Called once per completed hand: persists every remaining stack, settles
// players who left mid-hand, and records the hand history, atomically. This
// is the durable boundary that crash recovery reverts to.
export async function syncHandBoundary({ tableId, seats, settlements, hand }) {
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
    if (hand) {
      const { rows } = await client.query(
        `INSERT INTO hands (table_id, board, pot, result) VALUES ($1, $2, $3, $4) RETURNING id`,
        [tableId, hand.board, hand.pot, JSON.stringify(hand.result)]
      );
      for (const p of hand.players) {
        await client.query(
          `INSERT INTO hand_players
             (hand_id, user_id, hole, folded_street, vpip, pfr, saw_flop, cbet_opp, cbet, showdown, won, chips_delta)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [rows[0].id, p.userId, p.hole, p.foldedStreet, p.vpip, p.pfr, p.sawFlop, p.cbetOpp, p.cbet, p.showdown, p.won, p.chipsDelta]
        );
      }
    }
  });
}

export async function userStats(userId) {
  const { rows } = await pool.query(
    `SELECT
       count(*)::int                              AS hands_played,
       count(*) FILTER (WHERE vpip)::int          AS hands_participated,
       count(*) FILTER (WHERE won)::int           AS hands_won,
       count(*) FILTER (WHERE pfr)::int           AS pfr_n,
       count(*) FILTER (WHERE saw_flop)::int      AS saw_flop_n,
       count(*) FILTER (WHERE cbet_opp)::int      AS cbet_opp_n,
       count(*) FILTER (WHERE cbet)::int          AS cbet_n,
       count(*) FILTER (WHERE showdown)::int      AS showdown_n,
       coalesce(sum(chips_delta), 0)::int         AS net_chips
     FROM hand_players WHERE user_id = $1`,
    [userId]
  );
  return rows[0];
}

// Net winnings from recorded hands — chips_delta is zero-sum across each
// hand, so this ranks who has taken chips off whom.
export async function leaderboard(limit = 5) {
  const board = (since) =>
    pool
      .query(
        `SELECT u.id, u.username,
                sum(hp.chips_delta)::int AS net,
                count(*)::int AS hands
         FROM hand_players hp
         JOIN hands h ON h.id = hp.hand_id
         JOIN users u ON u.id = hp.user_id
         ${since ? `WHERE h.played_at >= ${since}` : ''}
         GROUP BY u.id, u.username
         HAVING sum(hp.chips_delta) >= 0
         ORDER BY net DESC, hands DESC
         LIMIT $1`,
        [limit]
      )
      .then((r) => r.rows);
  const [monthly, allTime] = await Promise.all([
    board(`date_trunc('month', now())`),
    board(null),
  ]);
  return { monthly, allTime };
}

export async function userTransactions(userId, limit = 50) {
  const { rows } = await pool.query(
    `SELECT tt.id, tt.amount, tt.type, tt.note, tt.created_at, t.name AS table_name
     FROM token_transactions tt
     LEFT JOIN tables t ON t.id = tt.table_id
     WHERE tt.user_id = $1
     ORDER BY tt.id DESC
     LIMIT $2`,
    [userId, limit]
  );
  return rows;
}

export async function userHands(userId, limit = 25) {
  const { rows } = await pool.query(
    `SELECT h.id, h.board, h.pot, h.result, h.played_at, t.name AS table_name,
            hp.won, hp.vpip, hp.showdown, hp.chips_delta, hp.hole, hp.folded_street
     FROM hand_players hp
     JOIN hands h ON h.id = hp.hand_id
     JOIN tables t ON t.id = h.table_id
     WHERE hp.user_id = $1
     ORDER BY h.id DESC
     LIMIT $2`,
    [userId, limit]
  );
  const ids = new Set();
  for (const r of rows) {
    for (const w of r.result.winners ?? []) ids.add(w.playerId);
    for (const s of r.result.showdown ?? []) ids.add(s.playerId);
  }
  let names = {};
  if (ids.size > 0) {
    const res = await pool.query(`SELECT id, username FROM users WHERE id = ANY($1)`, [[...ids]]);
    names = Object.fromEntries(res.rows.map((u) => [u.id, u.username]));
  }
  return { hands: rows, names };
}

export async function loadTables() {
  const { rows: tables } = await pool.query(
    `SELECT * FROM tables WHERE closed_at IS NULL ORDER BY id`
  );
  const { rows: seats } = await pool.query(
    `SELECT ts.*, u.username FROM table_seats ts JOIN users u ON u.id = ts.user_id`
  );
  return tables.map((t) => ({
    ...t,
    seats: seats.filter((s) => s.table_id === t.id),
  }));
}

export async function createTable(def) {
  const { rows } = await pool.query(
    `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in, max_seats, is_private, invite_code, created_by, seven_deuce)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      def.name,
      def.smallBlind,
      def.bigBlind,
      def.minBuyIn,
      def.maxBuyIn,
      def.maxSeats ?? 8,
      def.isPrivate ?? false,
      def.inviteCode ?? null,
      def.createdBy ?? null,
      def.sevenDeuce ?? false,
    ]
  );
  return rows[0];
}

// Soft delete: the row stays so hands/hand_players (which cascade off
// tables) keep feeding hand history and the leaderboard.
export async function closeTable(tableId) {
  await pool.query(`UPDATE tables SET closed_at = now() WHERE id = $1`, [tableId]);
}

export async function seedTables(defs) {
  for (const d of defs) {
    const { rows } = await pool.query(
      `SELECT 1 FROM tables WHERE name = $1 AND is_private = false LIMIT 1`,
      [d.name]
    );
    if (rows.length) continue;
    await pool.query(
      `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in, max_seats)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [d.name, d.smallBlind, d.bigBlind, d.minBuyIn, d.maxBuyIn, d.maxSeats ?? 8]
    );
  }
}
