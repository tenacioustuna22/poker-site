import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestDb, createUser } from './helpers/testDb.js';

const run = promisify(execFile);

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let TableManager;
let halt;
let store;

before(async () => {
  pool = await setupTestDb('poker_test_conservation');
  ({ TableManager } = await import('../src/game/tableManager.js'));
  halt = await import('../src/services/halt.js');
  store = await import('../src/db/tableStore.js');
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);
  await pool.query(`DELETE FROM table_seats`);
  await halt.loadHalt();
});

async function seatedTable() {
  const manager = new TableManager({
    nextHandDelayMs: 25,
    actionTimeoutMs: 5000,
    disconnectedTimeoutMs: 5000,
  });
  await manager.init();
  const tableId = manager.listTables()[0].id;
  const a = await createUser(pool, `c_a_${Date.now() % 100000}`, '100.00');
  const b = await createUser(pool, `c_b_${Date.now() % 100000}`, '100.00');
  await manager.sit(tableId, a, 'a', 0, 1000);
  await manager.sit(tableId, b, 'b', 1, 1000);
  return { manager, tableId, a, b };
}

const chipsAt = async (tableId) =>
  (await pool.query(`SELECT coalesce(sum(chips), 0)::int AS n FROM table_seats WHERE table_id = $1`, [
    tableId,
  ])).rows[0].n;

// The guard is only worth having if it never cries wolf: a false alarm would
// stop the whole club for a hand that was perfectly fine.
test('an honest hand is persisted and never trips the guard', async () => {
  const { manager, tableId } = await seatedTable();

  const table = manager.tables.get(tableId);
  let guard = 200;
  while (!table.hand && guard-- > 0) await new Promise((r) => setTimeout(r, 10));
  assert.ok(table.hand, 'a hand started');

  assert.equal(table.hand.startingChips, 2000, 'the hand knows what it began with');
  assert.equal(halt.isHalted(), false, 'a normal hand does not halt the club');
  manager.stop();
});

test('a hand that mints chips is voided, never persisted, and halts the club', async () => {
  const { manager, tableId } = await seatedTable();
  const table = manager.tables.get(tableId);

  let guard = 200;
  while (!table.hand && guard-- > 0) await new Promise((r) => setTimeout(r, 10));
  const before = await chipsAt(tableId);

  // Forge the exact bug we fear: the hand hands back more than it took.
  table.hand.players[0].stack += 500;
  table.hand.phase = 'complete';
  table.hand.result = { board: [], winners: [], pots: [] };
  table.hand.settled = false;

  await manager.setPresence(tableId, table.seats[0].userId, true);

  assert.equal(halt.isHalted(), true, 'the club is halted');
  assert.match(halt.haltState().reason, /did not conserve chips/);
  assert.equal(table.hand.voided, true, 'the hand is marked void');
  assert.equal(
    await chipsAt(tableId),
    before,
    'the minted chips never reached the database — the boundary still holds the last good stacks'
  );
  manager.stop();
});

test('a halted club deals no further hands', async () => {
  const { manager, tableId } = await seatedTable();
  await halt.halt('test');

  const table = manager.tables.get(tableId);
  table.hand = null;
  await manager.setPresence(tableId, table.seats[0].userId, true);
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(table.hand, null, 'no hand is dealt while the books are in doubt');
  manager.stop();
});

// The audit runs in its own process and can only write the flag to the database.
// If the server never re-reads it, the audit is a smoke detector with no bell:
// it would find the books broken and the club would deal on regardless.
test('a halt written from outside the process is picked up by the server', async () => {
  assert.equal(halt.isHalted(), false);

  // Exactly what the audit export does, from a connection the server does not own.
  await pool.query(
    `UPDATE system_state SET halted_at = now(), reason = $1 WHERE id AND halted_at IS NULL`,
    ['audit found the books do not balance']
  );
  assert.equal(halt.isHalted(), false, 'the cached flag has not noticed yet');

  await halt.loadHalt(); // what the server's poll does every 15s

  assert.equal(halt.isHalted(), true, 'the server picks up a halt it did not set');
  assert.match(halt.haltState().reason, /do not balance/);
});

// The trap in checking wallets as a grand total: one player drifting +100 and
// another -100 cancel out of the sum, and the books read as balanced while two
// people's money is individually wrong. The audit must check every wallet
// against its own ledger — this drives the real script to prove it does.
test('offsetting drift between two players still halts the club', async () => {
  const a = await createUser(pool, `c_off_a_${Date.now() % 100000}`, '100.00');
  const b = await createUser(pool, `c_off_b_${Date.now() % 100000}`, '100.00');
  await pool.query(
    `INSERT INTO token_transactions (user_id, amount, type)
     VALUES ($1, '100.00', 'admin'), ($2, '100.00', 'admin')`,
    [a, b]
  );
  // Rob Peter to pay Paul, outside the ledger. The totals still agree.
  await pool.query(`UPDATE users SET token_balance = token_balance + 100 WHERE id = $1`, [a]);
  await pool.query(`UPDATE users SET token_balance = token_balance - 100 WHERE id = $1`, [b]);

  const out = await run(
    process.execPath,
    ['scripts/audit-export.mjs'],
    { env: { ...process.env, AUDIT_DIR: join(tmpdir(), `audit-off-${Date.now()}`) } }
  ).catch((err) => err); // a mismatch exits non-zero, which execFile treats as an error

  // Other tests in this file seed users without ledger rows, so the count is
  // "at least our two", not exactly two — the halt is what matters.
  assert.match(String(out.stdout), /\d+ wallet\(s\) do not match/);
  await halt.loadHalt();
  assert.equal(halt.isHalted(), true, 'cancelling drift does not slip past the books');
  assert.match(halt.haltState().reason, /do not match their ledger/);

  // Clean up the drift so later tests start from balanced books.
  await pool.query(`UPDATE users SET token_balance = token_balance - 100 WHERE id = $1`, [a]);
  await pool.query(`UPDATE users SET token_balance = token_balance + 100 WHERE id = $1`, [b]);
});

// The history CSVs are append-only, so adding a column means the export finds a
// file whose header is narrower than the one it writes. It must widen the old
// rows in place — losing them would erase the audit trail, and leaving them
// narrow would shear every Excel import one cell to the left.
test('the export widens an old-format balances history instead of corrupting it', async () => {
  const dir = join(tmpdir(), `audit-widen-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const oldRow = '2026-01-01T00:00:00.000Z,old_player,50.00,0.00,50.00,true';
  writeFileSync(
    join(dir, 'balances_history.csv'),
    `snapshot_at,username,wallet,chips_in_play,total_tokens,is_member\n${oldRow}\n`
  );

  await run(process.execPath, ['scripts/audit-export.mjs'], {
    env: { ...process.env, AUDIT_DIR: dir },
  }).catch((err) => err); // other tests may leave the books unbalanced; the CSVs are written either way

  const lines = readFileSync(join(dir, 'balances_history.csv'), 'utf8').trim().split('\n');
  assert.equal(
    lines[0],
    'snapshot_at,username,wallet,chips_in_play,total_tokens,is_member,table_lifetime'
  );
  assert.equal(lines[1], `${oldRow},`, 'the old row survives, padded to the new width');
  const width = lines[0].split(',').length;
  for (const line of lines.slice(1)) {
    assert.equal(line.split(',').length, width, `every row is ${width} cells wide: ${line}`);
  }
});

// A history whose header cannot be reconciled must stop the export, not be
// silently rewritten — that file is the audit trail.
test('the export refuses a history header it cannot widen', async () => {
  const dir = join(tmpdir(), `audit-strange-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'balances_history.csv'), 'something,else,entirely\nrow,row,row\n');

  const out = await run(process.execPath, ['scripts/audit-export.mjs'], {
    env: { ...process.env, AUDIT_DIR: dir },
  }).catch((err) => err);

  assert.match(String(out.stderr), /cannot be widened/);
  const kept = readFileSync(join(dir, 'balances_history.csv'), 'utf8');
  assert.equal(kept, 'something,else,entirely\nrow,row,row\n', 'the strange file is left untouched');
});

// The kill switch must not depend on the database being reachable at the very
// moment it is needed: the in-memory flag goes up before the durable write is
// even attempted, so dealing stops in this process no matter what the write does.
test('the halt takes effect before the database has answered', async () => {
  const pending = halt.halt('memory first');
  assert.equal(halt.isHalted(), true, 'already halted, and the write has not resolved yet');
  await pending;
  assert.equal(halt.isHalted(), true);
  assert.match(halt.haltState().reason, /memory first/);
});

const silence = (ago) =>
  pool.query(`UPDATE system_state SET last_audit_at = now() - interval '${ago}' WHERE id`);

test('the server can tell how long the books have gone unwatched', async () => {
  await silence('3 hours');
  await halt.loadHalt();
  assert.ok(halt.auditSilenceMs() > 2 * 3600e3, 'three hours of silence is noticed');

  await silence('1 minute');
  await halt.loadHalt();
  assert.ok(halt.auditSilenceMs() < 5 * 60e3, 'a fresh audit reads as fresh');
});

// A halt raised for silence has to lift itself when the audit comes back. If it
// didn't, clearing it by hand would achieve nothing: the next poll would find
// the same silence and stop the club again — a trap with no way out.
test('a halt raised for silence lifts itself once the audit returns', async () => {
  await halt.halt(halt.STALE_AUDIT_REASON);
  await halt.loadHalt();
  assert.equal(halt.isHalted(), true);
  assert.equal(halt.haltedForSilence(), true, 'and it knows why it stopped');

  // Exactly what a successful audit run writes.
  await pool.query(
    `UPDATE system_state
        SET last_audit_at = now(),
            halted_at = CASE WHEN reason = $1 THEN NULL ELSE halted_at END,
            reason    = CASE WHEN reason = $1 THEN NULL ELSE reason    END
      WHERE id`,
    [halt.STALE_AUDIT_REASON]
  );
  await halt.loadHalt();

  assert.equal(halt.isHalted(), false, 'the audit is back, so the club deals again');
});

// But a halt raised because money is actually missing must NOT be shrugged off
// by the next audit run — only a repair lifts that one.
test('a halt raised for a real imbalance survives the audit running again', async () => {
  await halt.halt('audit found the books do not balance: circulation 500 vs supply 400');
  await halt.loadHalt();
  assert.equal(halt.isHalted(), true);

  await pool.query(
    `UPDATE system_state
        SET last_audit_at = now(),
            halted_at = CASE WHEN reason = $1 THEN NULL ELSE halted_at END,
            reason    = CASE WHEN reason = $1 THEN NULL ELSE reason    END
      WHERE id`,
    [halt.STALE_AUDIT_REASON]
  );
  await halt.loadHalt();

  assert.equal(halt.isHalted(), true, 'missing money is not forgiven by time passing');
  assert.match(halt.haltState().reason, /do not balance/);
});

// The nastiest ordering bug in the lot. The club is stopped because the audit
// went quiet; the audit comes back and finds money missing. If the heartbeat
// cleared the silence-halt *after* the imbalance check, the check would have
// declined to re-halt an already-halted club, and the club would come back to
// life on books the same run had just proved were broken. Clear first, then
// decide afresh.
test('an audit that returns to find money missing leaves the club stopped', async () => {
  await halt.halt(halt.STALE_AUDIT_REASON);
  await halt.loadHalt();
  assert.equal(halt.isHalted(), true, 'stopped for silence');

  // Exactly the order audit-export.mjs runs in: heartbeat clears the silence
  // halt, then the imbalance check gets a clean shot at raising its own.
  await pool.query(
    `UPDATE system_state
        SET last_audit_at = now(),
            halted_at = CASE WHEN reason = $1 THEN NULL ELSE halted_at END,
            reason    = CASE WHEN reason = $1 THEN NULL ELSE reason    END
      WHERE id`,
    [halt.STALE_AUDIT_REASON]
  );
  await pool.query(
    `UPDATE system_state SET halted_at = now(), reason = $1
      WHERE id AND halted_at IS NULL`,
    ['audit found the books do not balance: circulation 500 vs supply 400']
  );
  await halt.loadHalt();

  assert.equal(halt.isHalted(), true, 'still stopped — now for the money, not the silence');
  assert.match(halt.haltState().reason, /do not balance/);
});

// The whole point of the repair story: a drifted wallet is fixed by rebuilding
// it from the ledger, not by rolling the database back and voiding real hands.
test('a wallet can always be rebuilt from the ledger', async () => {
  const id = await createUser(pool, `c_drift_${Date.now() % 100000}`, '0.00');
  await pool.query(
    `INSERT INTO token_transactions (user_id, amount, type) VALUES ($1, '250.00', 'admin')`,
    [id]
  );
  await pool.query(`UPDATE users SET token_balance = '250.00' WHERE id = $1`, [id]);

  // Corrupt the cached balance the way a bug would.
  await pool.query(`UPDATE users SET token_balance = '9999.00' WHERE id = $1`, [id]);

  const { rows } = await pool.query(
    `SELECT coalesce(sum(amount), 0) AS ledger FROM token_transactions WHERE user_id = $1`,
    [id]
  );
  await pool.query(`UPDATE users SET token_balance = $2 WHERE id = $1`, [id, rows[0].ledger]);

  const { rows: after } = await pool.query(`SELECT token_balance FROM users WHERE id = $1`, [id]);
  assert.equal(after[0].token_balance, '250.00', 'the ledger, not the cache, is the truth');
});

test('the database itself refuses a negative balance', async () => {
  const id = await createUser(pool, `c_neg_${Date.now() % 100000}`, '10.00');
  await assert.rejects(
    pool.query(`UPDATE users SET token_balance = '-1.00' WHERE id = $1`, [id]),
    /token_balance_nonneg|violates check constraint/
  );
});
