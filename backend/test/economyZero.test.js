import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestDb, createUser, getBalance } from './helpers/testDb.js';

const run = promisify(execFile);

process.env.JWT_SECRET ??= 'test-secret';

// A port nothing in dev or CI listens on, so the server-up probe is ours to
// control: tests that want a refusal open a listener here themselves.
const PORT = '4977';

let pool;

before(async () => {
  pool = await setupTestDb('poker_test_economy_zero');
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE hand_players, hands, token_transactions, table_seats, tables, users RESTART IDENTITY CASCADE`
  );
  await pool.query(`UPDATE system_state SET halted_at = NULL, reason = NULL WHERE id`);
});

// A club in full swing: money, history, memberships, and a halt on the books.
async function seedEconomy() {
  const a = await createUser(pool, 'ez_alice', '120.00');
  const b = await createUser(pool, 'ez_bob', '30.00');
  await pool.query(
    `UPDATE users SET totp_secret = 'SECRETA', totp_enabled = true,
       member_until = now() + interval '20 days' WHERE id = $1`,
    [a]
  );
  await pool.query(
    `INSERT INTO token_transactions (user_id, amount, type)
     VALUES ($1, '125.00', 'admin'), ($1, '-5.00', 'membership'), ($2, '30.00', 'admin')`,
    [a, b]
  );
  await pool.query(
    `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in)
     VALUES ('Seeded', 10, 20, 1000, 4000)`
  );
  await pool.query(
    `INSERT INTO hands (table_id, board, pot, result) VALUES (1, '{As,Kd,2c}', 40, '{}')`
  );
  await pool.query(
    `INSERT INTO hand_players (hand_id, user_id, vpip, pfr, saw_flop, cbet_opp, cbet, showdown, won, chips_delta)
     VALUES (1, $1, true, false, true, false, false, true, true, 20),
            (1, $2, true, false, true, false, false, true, false, -20)`,
    [a, b]
  );
  return { a, b };
}

function zeroScript(args = []) {
  return run(process.execPath, ['scripts/economy-zero.mjs', ...args], {
    env: { ...process.env, PORT },
  }).catch((err) => err); // refusals exit non-zero, which execFile reports as an error
}

async function snapshot() {
  const { rows } = await pool.query(`
    SELECT
      (SELECT count(*)::int FROM users)                   AS accounts,
      (SELECT count(*)::int FROM token_transactions)      AS ledger_rows,
      (SELECT coalesce(sum(token_balance), 0) FROM users) AS balances,
      (SELECT count(*)::int FROM hands)                   AS hands,
      (SELECT count(*)::int FROM hand_players)            AS hand_players`);
  return rows[0];
}

test('the default run is a dry run that touches nothing', async () => {
  await seedEconomy();
  const beforeState = await snapshot();

  const out = await zeroScript();
  assert.equal(out.code ?? 0, 0, String(out.stderr));
  assert.match(String(out.stdout), /Dry run\. Nothing was touched\./);
  assert.match(String(out.stdout), /--erase poker_test_economy_zero/);

  assert.deepEqual(await snapshot(), beforeState, 'the dry run changed the database');
});

test('--erase without the exact database name refuses and changes nothing', async () => {
  await seedEconomy();
  const beforeState = await snapshot();

  for (const args of [['--erase'], ['--erase', 'poker_club'], ['--erase', 'poker_test_economy']]) {
    const out = await zeroScript(args);
    assert.notEqual(out.code, 0, `${args.join(' ')} should refuse`);
    assert.match(String(out.stderr), /must name the database/);
  }

  assert.deepEqual(await snapshot(), beforeState, 'a refused erase changed the database');
});

test('a named erase zeroes the economy, keeps the people, and leaves a backup', async () => {
  const { a, b } = await seedEconomy();
  await pool.query(
    `UPDATE system_state SET halted_at = now(), reason = 'pre-reset test halt' WHERE id`
  );
  const backupDir = mkdtempSync(join(tmpdir(), 'ez-backup-'));

  const out = await zeroScript(['--erase', 'poker_test_economy_zero', '--backup-dir', backupDir]);
  assert.equal(out.code ?? 0, 0, String(out.stderr));
  assert.match(String(out.stdout), /Economy erased\. 2 account\(s\) kept, books at zero\./);

  // The money is gone…
  const after = await snapshot();
  assert.equal(after.ledger_rows, 0, 'ledger survived');
  assert.equal(Number(after.balances), 0, 'balances survived');
  assert.equal(after.hands, 0, 'hand history survived');
  assert.equal(after.hand_players, 0, 'hand stats survived');
  assert.equal(await getBalance(pool, a), '0.00');
  assert.equal(await getBalance(pool, b), '0.00');

  // …the people are not.
  const { rows: people } = await pool.query(
    `SELECT username, password_hash, totp_secret, totp_enabled, member_until
       FROM users ORDER BY id`
  );
  assert.equal(people.length, 2);
  assert.equal(people[0].username, 'ez_alice');
  assert.equal(people[0].password_hash, 'x', 'password was touched');
  assert.equal(people[0].totp_secret, 'SECRETA', '2FA enrollment was touched');
  assert.equal(people[0].totp_enabled, true);
  assert.equal(people[0].member_until, null, 'membership term survived the reset');

  // The halt is lifted — empty books balance by construction.
  const { rows: state } = await pool.query(`SELECT halted_at FROM system_state WHERE id`);
  assert.equal(state[0].halted_at, null);

  // And the state it destroyed is one file away from coming back.
  const dumps = readdirSync(backupDir).filter((f) => f.startsWith('pre-zero-'));
  assert.equal(dumps.length, 1, 'no pre-erase backup was written');
  assert.ok(statSync(join(backupDir, dumps[0])).size > 0, 'the pre-erase backup is empty');
});

test('refuses to run while the server is listening', async () => {
  await seedEconomy();
  const beforeState = await snapshot();

  const listener = createServer();
  await new Promise((r) => listener.listen(Number(PORT), '127.0.0.1', r));
  try {
    const out = await zeroScript(['--erase', 'poker_test_economy_zero']);
    assert.notEqual(out.code, 0);
    assert.match(String(out.stderr), /still listening/);
  } finally {
    await new Promise((r) => listener.close(r));
  }

  assert.deepEqual(await snapshot(), beforeState, 'an erase ran under a live server');
});
