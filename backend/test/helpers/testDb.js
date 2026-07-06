import { readFileSync } from 'node:fs';
import pg from 'pg';

const PG_BASE = process.env.PG_BASE_URL ?? 'postgresql://postgres:postgres@localhost:5432';

// Each test file gets its own database because node --test runs files in
// parallel processes.
export async function setupTestDb(dbName) {
  const admin = new pg.Client({ connectionString: `${PG_BASE}/postgres` });
  await admin.connect();
  const { rows } = await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName]);
  if (!rows[0]) await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  process.env.DATABASE_URL = `${PG_BASE}/${dbName}`;
  const { pool } = await import('../../src/db/pool.js');
  const schema = readFileSync(new URL('../../src/db/schema.sql', import.meta.url), 'utf8');
  await pool.query(schema);
  await pool.query(
    'TRUNCATE crypto_transfers, hand_players, hands, token_transactions, table_seats, tables, users RESTART IDENTITY CASCADE'
  );
  return pool;
}

export async function createUser(pool, username, balance) {
  const { rows } = await pool.query(
    `INSERT INTO users (username, password_hash, token_balance) VALUES ($1, 'x', $2) RETURNING id`,
    [username, balance]
  );
  return rows[0].id;
}

export async function getBalance(pool, userId) {
  const { rows } = await pool.query(`SELECT token_balance FROM users WHERE id = $1`, [userId]);
  return rows[0].token_balance;
}

export async function getSeat(pool, tableId, userId) {
  const { rows } = await pool.query(
    `SELECT * FROM table_seats WHERE table_id = $1 AND user_id = $2`,
    [tableId, userId]
  );
  return rows[0] ?? null;
}
