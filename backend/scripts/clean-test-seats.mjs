// Dev-only: cash out every seat in the dev database, mirroring the app's own
// cashOut (credit the balance, write the ledger row, drop the seat). E2E runs
// that crash mid-hand leave test users seated, and the next run trips over
// them; this puts the room back the way a clean leave would have.
import pg from 'pg';

const url = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/poker';
if (url.includes('poker_club')) {
  console.error('refusing to run against the live database');
  process.exit(1);
}

const c = new pg.Client(url);
await c.connect();
await c.query('BEGIN');
const { rows } = await c.query('SELECT ts.table_id, ts.user_id, ts.chips FROM table_seats ts');
for (const r of rows) {
  const tokens = (r.chips / 100).toFixed(2);
  await c.query('UPDATE users SET token_balance = token_balance + $1 WHERE id = $2', [tokens, r.user_id]);
  await c.query(
    'INSERT INTO token_transactions (user_id, amount, type, table_id) VALUES ($1, $2, $3, $4)',
    [r.user_id, tokens, 'cash_out', r.table_id]
  );
  await c.query('DELETE FROM table_seats WHERE table_id = $1 AND user_id = $2', [r.table_id, r.user_id]);
}
await c.query('COMMIT');
console.log(`cashed out ${rows.length} stale seats`);
await c.end();
