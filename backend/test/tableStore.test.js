import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser, getBalance, getSeat } from './helpers/testDb.js';

let pool;
let store;
let alice;
let bob;
let tableId;

before(async () => {
  pool = await setupTestDb('poker_test_store');
  store = await import('../src/db/tableStore.js');
  alice = await createUser(pool, 'alice', '100.00');
  bob = await createUser(pool, 'bob', '5.00');
  const { rows } = await pool.query(
    `INSERT INTO tables (name, small_blind, big_blind, min_buy_in, max_buy_in)
     VALUES ('Test', 10, 20, 1000, 4000) RETURNING id`
  );
  tableId = rows[0].id;
});

after(async () => {
  await pool.end();
});

test('buyIn debits tokens, seats the player, and records a transaction', async () => {
  const balance = await store.buyIn({ tableId, seatIdx: 0, userId: alice, chips: 2000 });
  assert.equal(balance, '80.00');
  assert.equal((await getSeat(pool, tableId, alice)).chips, 2000);
  const { rows } = await pool.query(
    `SELECT amount, type FROM token_transactions WHERE user_id = $1`,
    [alice]
  );
  assert.deepEqual(rows, [{ amount: '-20.00', type: 'buy_in' }]);
});

test('buyIn with insufficient balance changes nothing', async () => {
  await assert.rejects(
    store.buyIn({ tableId, seatIdx: 1, userId: bob, chips: 1000 }),
    /Insufficient token balance/
  );
  assert.equal(await getBalance(pool, bob), '5.00');
  assert.equal(await getSeat(pool, tableId, bob), null);
  const { rows } = await pool.query(`SELECT 1 FROM token_transactions WHERE user_id = $1`, [bob]);
  assert.equal(rows.length, 0);
});

test('topUp debits tokens and grows the stack', async () => {
  const balance = await store.topUp({ tableId, userId: alice, chips: 1000 });
  assert.equal(balance, '70.00');
  assert.equal((await getSeat(pool, tableId, alice)).chips, 3000);
});

test('syncHandBoundary persists stacks and settles leavers atomically', async () => {
  await pool.query(
    `UPDATE users SET token_balance = '10.00' WHERE id = $1`, [bob]
  );
  await store.buyIn({ tableId, seatIdx: 1, userId: bob, chips: 1000 });

  await store.syncHandBoundary({
    tableId,
    seats: [{ userId: alice, chips: 3500 }],
    settlements: [{ userId: bob, chips: 500 }],
  });

  assert.equal((await getSeat(pool, tableId, alice)).chips, 3500);
  assert.equal(await getSeat(pool, tableId, bob), null);
  assert.equal(await getBalance(pool, bob), '5.00');
});

test('cashOut removes the seat and credits tokens', async () => {
  const balance = await store.cashOut({ tableId, userId: alice, chips: 3500 });
  assert.equal(balance, '105.00');
  assert.equal(await getSeat(pool, tableId, alice), null);
});

test('userTransactions lists the ledger newest-first with table names', async () => {
  const rows = await store.userTransactions(alice);
  assert.equal(rows[0].type, 'cash_out');
  assert.equal(rows[0].table_name, 'Test');
  assert.equal(rows.at(-1).type, 'buy_in');
});

test('syncHandBoundary records hand history and userStats aggregates it', async () => {
  const hand = {
    board: ['As', 'Kd', '7c'],
    pot: 120,
    result: { reason: 'folds', winners: [{ playerId: alice, amount: 120 }] },
    players: [
      { userId: alice, vpip: true, pfr: true, sawFlop: true, cbetOpp: true, cbet: true, showdown: false, won: true, chipsDelta: 60 },
      { userId: bob, vpip: true, pfr: false, sawFlop: true, cbetOpp: false, cbet: false, showdown: false, won: false, chipsDelta: -60 },
    ],
  };
  await store.syncHandBoundary({ tableId, seats: [], settlements: [], hand });
  await store.syncHandBoundary({ tableId, seats: [], settlements: [], hand });

  const { rows } = await pool.query(`SELECT board, pot FROM hands WHERE table_id = $1`, [tableId]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].board, ['As', 'Kd', '7c']);

  const stats = await store.userStats(alice);
  assert.equal(stats.hands_played, 2);
  assert.equal(stats.hands_participated, 2);
  assert.equal(stats.hands_won, 2);
  assert.equal(stats.pfr_n, 2);
  assert.equal(stats.cbet_opp_n, 2);
  assert.equal(stats.net_chips, 120);

  const fresh = await store.userStats(999999);
  assert.equal(fresh.hands_played, 0);
  assert.equal(fresh.net_chips, 0);
});

test('userHands returns recent hands newest-first with names resolved', async () => {
  const { hands, names } = await store.userHands(alice);
  assert.equal(hands.length, 2);
  assert.ok(hands[0].id > hands[1].id, 'newest first');
  assert.equal(hands[0].table_name, 'Test');
  assert.deepEqual(hands[0].board, ['As', 'Kd', '7c']);
  assert.equal(hands[0].won, true);
  assert.equal(hands[0].chips_delta, 60);
  assert.equal(names[alice], 'alice');
  const { hands: none } = await store.userHands(999999);
  assert.equal(none.length, 0);
});

test('leaderboard splits monthly and all-time windows', async () => {
  const { rows } = await pool.query(
    `INSERT INTO hands (table_id, board, pot, result, played_at)
     VALUES ($1, '{}', 1000, '{}', now() - interval '45 days') RETURNING id`,
    [tableId]
  );
  await pool.query(
    `INSERT INTO hand_players (hand_id, user_id, vpip, pfr, saw_flop, cbet_opp, cbet, showdown, won, chips_delta)
     VALUES ($1, $2, true, false, false, false, false, false, true, 500),
            ($1, $3, true, false, false, false, false, false, false, -500)`,
    [rows[0].id, bob, alice]
  );

  const { monthly, allTime } = await store.leaderboard();
  assert.equal(monthly[0].username, 'alice', 'this month alice is up');
  assert.equal(monthly[0].net, 120);
  assert.equal(monthly.find((r) => r.username === 'bob'), undefined, 'bob is down this month, excluded');
  assert.equal(allTime[0].username, 'bob', 'all-time bob is up thanks to the old pot');
  assert.equal(allTime[0].net, 380);
  assert.equal(allTime.find((r) => r.username === 'alice'), undefined, 'alice is down all-time, excluded');
});

test('leaderboard caps each window at the top 5', async () => {
  const users = [];
  for (let i = 0; i < 7; i++) users.push(await createUser(pool, `lb_${i}`, '0.00'));
  const { rows } = await pool.query(
    `INSERT INTO hands (table_id, board, pot, result, played_at)
     VALUES ($1, '{}', 1000, '{}', now()) RETURNING id`,
    [tableId]
  );
  const values = users.map((_, i) => `($1, $${i + 2}, true, false, false, false, false, false, true, ${(i + 1) * 100})`).join(', ');
  await pool.query(
    `INSERT INTO hand_players (hand_id, user_id, vpip, pfr, saw_flop, cbet_opp, cbet, showdown, won, chips_delta)
     VALUES ${values}`,
    [rows[0].id, ...users]
  );

  const { monthly, allTime } = await store.leaderboard();
  assert.equal(monthly.length, 5);
  assert.equal(allTime.length, 5);
  assert.equal(monthly[0].username, 'lb_6', 'highest net leads');
});
