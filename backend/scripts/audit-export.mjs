import 'dotenv/config';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { STALE_AUDIT_REASON } from '../src/services/haltReason.js';

// Read-only snapshot of the whole economy, appended to CSVs that Excel reads.
// The books only balance if every token that exists was minted by the host and
// every one that vanished was spent on a membership:
//
//   wallets + chips on tables  ==  sum(admin) + sum(membership)
//
// Anything else means a balance moved outside the ledger, which is the one
// thing this file exists to catch.

const OUT_DIR = process.env.AUDIT_DIR || 'C:\\poker-audit';

const PLAYERS = `
  SELECT u.id,
         u.username,
         round(u.token_balance, 2)                         AS wallet,
         round(coalesce(s.chips, 0)::numeric / 100, 2)     AS chips_in_play,
         round(u.token_balance + coalesce(s.chips, 0)::numeric / 100, 2) AS total_tokens,
         round(coalesce(t.deposits, 0), 2)                 AS net_deposits,
         round(coalesce(t.withdrawals, 0), 2)              AS net_withdrawals,
         round(coalesce(t.table_realized, 0), 2)           AS table_realized,
         round(coalesce(t.table_realized, 0) + coalesce(s.chips, 0)::numeric / 100, 2) AS table_lifetime,
         round(coalesce(t.membership_paid, 0), 2)          AS membership_paid,
         coalesce(t.months_paid, 0)                        AS membership_months_paid,
         coalesce(t.months_comped, 0)                      AS membership_months_comped,
         u.member_until,
         u.last_active_at,
         u.banned_at,
         (u.is_admin OR (u.member_until IS NOT NULL AND u.member_until > now())) AS is_member
    FROM users u
    LEFT JOIN (SELECT user_id, sum(chips) AS chips FROM table_seats GROUP BY user_id) s
           ON s.user_id = u.id
    LEFT JOIN (
      SELECT user_id,
             sum(amount) FILTER (WHERE type = 'admin' AND amount > 0)          AS deposits,
             -sum(amount) FILTER (WHERE type = 'admin' AND amount < 0)         AS withdrawals,
             sum(amount) FILTER (WHERE type IN ('buy_in', 'top_up', 'cash_out')) AS table_realized,
             -sum(amount) FILTER (WHERE type = 'membership')                   AS membership_paid,
             count(*) FILTER (WHERE type = 'membership')                       AS months_paid,
             count(*) FILTER (WHERE type = 'membership_grant')                 AS months_comped
        FROM token_transactions GROUP BY user_id
    ) t ON t.user_id = u.id
   ORDER BY u.username`;

// Every token in circulation must trace back to a ledger row, and the only
// rows that create or destroy supply are the non-table ones (a buy-in just
// turns tokens into chips, so table flows cancel against chips on felt).
// Summing "everything that isn't a table flow" rather than naming types keeps
// the check honest if a type is ever added — an unrecognised one shows up in
// unknown_rows instead of silently unbalancing the books.
const TABLE_TYPES = `('buy_in', 'top_up', 'cash_out')`;
const KNOWN_TYPES = `('admin', 'membership', 'membership_grant', 'membership_revoke',
                      'buy_in', 'top_up', 'cash_out')`;

const ECONOMY = `
  WITH t AS (
    SELECT coalesce(sum(amount), 0)                                            AS ledger_total,
           coalesce(sum(amount) FILTER (WHERE type IN ${TABLE_TYPES}), 0)       AS table_flow,
           coalesce(sum(amount) FILTER (WHERE type NOT IN ${TABLE_TYPES}), 0)   AS external_supply,
           coalesce(sum(amount) FILTER (WHERE type = 'admin' AND amount > 0), 0)  AS minted,
           coalesce(-sum(amount) FILTER (WHERE type = 'admin' AND amount < 0), 0) AS redeemed,
           coalesce(-sum(amount) FILTER (WHERE type = 'membership'), 0)        AS membership_revenue,
           count(*) FILTER (WHERE type = 'membership')                         AS months_paid,
           count(*) FILTER (WHERE type = 'membership_grant')                   AS months_comped,
           count(*) FILTER (WHERE type NOT IN ${KNOWN_TYPES})                  AS unknown_rows,
           coalesce(sum(amount) FILTER (WHERE type NOT IN ${KNOWN_TYPES}), 0)  AS unknown_total
      FROM token_transactions
  ), b AS (SELECT coalesce(sum(token_balance), 0) AS wallets FROM users),
     s AS (SELECT coalesce(sum(chips), 0)::numeric / 100 AS chips FROM table_seats),
     -- Per wallet, not in total: two players drifting +100 and -100 cancel out
     -- of a grand total and would read as balanced while both are wrong.
     d AS (SELECT count(*)::int AS adrift FROM (
             SELECT u.id FROM users u
             LEFT JOIN token_transactions t ON t.user_id = u.id
             GROUP BY u.id
             HAVING u.token_balance <> coalesce(sum(t.amount), 0)
           ) x)
  SELECT round(b.wallets, 2)              AS wallets,
         round(s.chips, 2)                AS chips_on_tables,
         round(b.wallets + s.chips, 2)    AS circulation,
         round(t.external_supply, 2)      AS external_supply,
         round(t.minted, 2)               AS minted,
         round(t.redeemed, 2)             AS redeemed,
         round(t.membership_revenue, 2)   AS membership_revenue,
         t.months_paid,
         t.months_comped,
         t.unknown_rows,
         round(t.unknown_total, 2)        AS unknown_total,
         d.adrift = 0                     AS balances_backed,
         s.chips = -t.table_flow          AS chips_backed,
         (b.wallets + s.chips = t.external_supply AND d.adrift = 0) AS reconciles,
         d.adrift
    FROM t, b, s, d`;

const LEDGER = `
  SELECT tt.id, tt.created_at, u.username, tt.amount, tt.type, tt.table_id, tt.note
    FROM token_transactions tt
    JOIN users u ON u.id = tt.user_id
   ORDER BY tt.id`;

const cell = (v) => {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
const toRow = (cols, row) => cols.map((c) => cell(row[c])).join(',');

function append(file, cols, rows) {
  const path = join(OUT_DIR, file);
  const header = cols.join(',');
  if (!existsSync(path)) {
    writeFileSync(path, `${header}\n`);
  } else {
    // The history files are append-only, so a new column can't just change the
    // header — the old rows would be narrower than it claims. Widen in place:
    // new header, old rows padded with empty cells. Only appending columns is
    // supported; anything else is a rewrite of history and refuses.
    const lines = readFileSync(path, 'utf8').split('\n');
    if (lines[0] !== header) {
      if (!header.startsWith(`${lines[0]},`)) {
        throw new Error(`${file} has header "${lines[0]}" which cannot be widened to "${header}"`);
      }
      const pad = ','.repeat(cols.length - lines[0].split(',').length);
      writeFileSync(path, lines.map((l, i) => (i === 0 ? header : l && l + pad)).join('\n'));
    }
  }
  if (rows.length) appendFileSync(path, `${rows.map((r) => toRow(cols, r)).join('\n')}\n`);
}

function overwrite(file, cols, rows) {
  const body = rows.map((r) => toRow(cols, r)).join('\n');
  writeFileSync(join(OUT_DIR, file), `${cols.join(',')}\n${body}${rows.length ? '\n' : ''}`);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  // READ ONLY so the export physically cannot touch the ledger, and REPEATABLE
  // READ so all three queries see the same instant. Without it each statement
  // would get its own snapshot, and a buy-in landing between them would leave
  // players.csv not summing to circulation — a mismatch that was never real.
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const players = await client.query(PLAYERS);
  const economy = await client.query(ECONOMY);
  const ledger = await client.query(LEDGER);
  await client.query('COMMIT');

  const at = new Date().toISOString();
  const econ = economy.rows[0];

  // Heartbeat first, and it lifts a halt that was raised *for silence* — the
  // audit is plainly running, so the reason for that halt is gone.
  //
  // The order here is load-bearing. Do this second and it undoes the halt the
  // check below is about to decline to re-raise (the club is already stopped, so
  // the imbalance halt is a no-op), and the club would go back to dealing on
  // books this very run had just proved were broken. Clear the old reason, then
  // decide afresh.
  //
  // A halt raised by a real imbalance is untouched: only repair-balances lifts
  // that one. Missing money is not forgiven by time passing.
  await pool.query(
    `UPDATE system_state
        SET last_audit_at = now(),
            halted_at = CASE WHEN reason = $1 THEN NULL ELSE halted_at END,
            reason    = CASE WHEN reason = $1 THEN NULL ELSE reason    END
      WHERE id`,
    [STALE_AUDIT_REASON]
  );

  // Stopping the club comes before a single byte is written. Excel can hold a
  // lock on a CSV, a disk can fill, a sync can collide — any of those throws. If
  // the halt lived after the writing, broken books plus a locked file would mean
  // the club kept dealing, which is the one outcome this file exists to prevent.
  // Reporting is allowed to fail. The kill switch is not.
  if (!econ.reconciles) {
    const reason =
      `audit found the books do not balance: circulation ${Number(econ.circulation).toFixed(2)} ` +
      `vs supply ${Number(econ.external_supply).toFixed(2)}` +
      (econ.balances_backed ? '' : `; ${econ.adrift} wallet(s) do not match their ledger`) +
      (econ.chips_backed ? '' : '; chips exist that no buy-in paid for');
    const { rows } = await pool.query(
      `UPDATE system_state SET halted_at = now(), reason = $1
        WHERE id AND halted_at IS NULL
        RETURNING halted_at`,
      [reason]
    );
    console.log(
      rows[0]
        ? 'CLUB HALTED - no further play until `npm run repair-balances -- --fix`'
        : '(already halted for a reason of its own)'
    );
  }

  mkdirSync(OUT_DIR, { recursive: true });

  append(
    'balances_history.csv',
    ['snapshot_at', 'username', 'wallet', 'chips_in_play', 'total_tokens', 'is_member', 'table_lifetime'],
    players.rows.map((p) => ({ ...p, snapshot_at: at }))
  );

  append(
    'economy_history.csv',
    [
      'snapshot_at',
      'circulation',
      'wallets',
      'chips_on_tables',
      'minted',
      'redeemed',
      'membership_revenue',
      'months_paid',
      'months_comped',
      'external_supply',
      'balances_backed',
      'chips_backed',
      'unknown_rows',
      'reconciles',
    ],
    [{ ...econ, snapshot_at: at }]
  );

  overwrite(
    'players.csv',
    [
      'username',
      'total_tokens',
      'wallet',
      'chips_in_play',
      'net_deposits',
      'net_withdrawals',
      'table_realized',
      'table_lifetime',
      'membership_paid',
      'membership_months_paid',
      'membership_months_comped',
      'is_member',
      'member_until',
      'last_active_at',
      'banned_at',
    ],
    players.rows
  );

  overwrite(
    'ledger_export.csv',
    ['id', 'created_at', 'username', 'amount', 'type', 'table_id', 'note'],
    ledger.rows
  );

  const n = (v) => Number(v).toFixed(2);
  console.log(
    `${at}  players=${players.rows.length}  circulation=${n(econ.circulation)}  ` +
      `minted=${n(econ.minted)}  redeemed=${n(econ.redeemed)}  ` +
      `membership=${n(econ.membership_revenue)} (${econ.months_paid} paid, ${econ.months_comped} comped)`
  );

  // Plain ASCII: this goes to audit.log through a PowerShell redirect, which
  // mangles anything fancier.
  if (econ.reconciles) {
    console.log('BALANCED - every token in circulation traces to a ledger row');
    if (Number(econ.unknown_rows) > 0) {
      // The books still add up, so this is a bookkeeping gap rather than missing
      // money: not worth stopping the club over, but worth saying out loud.
      console.log(
        `  note: ${econ.unknown_rows} ledger rows of an unrecognised type, totalling ${n(econ.unknown_total)}`
      );
    }
  } else {
    console.log(`MISMATCH - circulation ${n(econ.circulation)} vs supply ${n(econ.external_supply)}`);
    if (!econ.balances_backed) {
      console.log(`  * ${econ.adrift} wallet(s) do not match the sum of their own ledger rows`);
    }
    if (!econ.chips_backed) {
      console.log('  * chips are on a table that no buy-in paid for');
    }
    if (Number(econ.unknown_rows) > 0) {
      console.log(
        `  * ${econ.unknown_rows} ledger rows of an unrecognised type, totalling ${n(econ.unknown_total)}`
      );
    }
    // The club was already stopped, above, before any of this was written.
    process.exitCode = 1;
  }
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('audit export failed:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
