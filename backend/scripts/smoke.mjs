// End-to-end money-path smoke test against the real server, sockets, and DB:
// buy in, play a hand, kill the server mid-hand, restart, verify chips
// reverted to the last hand boundary and no tokens were created or lost.
// Run with: npm run smoke (requires Postgres running and a migrated dev DB).
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import pg from 'pg';

// Not 4100: that is the port the live club listens on. A smoke run started
// while the service is up would either fail to bind or, worse, aim its socket
// half at the real ledger. 4310 keeps it beside the soak's 4300.
const PORT = 4310;
const BASE = `http://localhost:${PORT}`;
const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server;
// The server's own log is the only place the drain reports whether it finished
// cleanly or gave up, so it is captured rather than discarded.
let serverLog = '';

function startServer(extraEnv = {}) {
  serverLog = '';
  return new Promise((resolve, reject) => {
    server = spawn('node', ['src/index.js'], {
      cwd: BACKEND,
      env: { ...process.env, PORT: String(PORT), ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => {
      serverLog += d.toString();
      if (d.toString().includes('listening')) resolve();
    });
    server.stderr.on('data', (d) => console.error('[server]', d.toString().trim()));
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
}

// A graceful shutdown ends with the process leaving of its own accord.
function waitForExit(ms = 15000) {
  return new Promise((resolve, reject) => {
    if (server.exitCode !== null) return resolve(server.exitCode);
    const timer = setTimeout(() => reject(new Error('server never exited')), ms);
    server.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function api(path, body, token) {
  const res = await fetch(`${BASE}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${json.error}`);
  return json;
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const socket = io(BASE, { auth: { token }, transports: ['websocket'] });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

const emit = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    socket.emit(event, payload, (res) =>
      res.ok ? resolve(res) : reject(new Error(`${event}: ${res.error}`))
    );
  });

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`
  );
  if (!ok) process.exitCode = 1;
}

async function dbRow(sql, params) {
  const { rows } = await pool.query(sql, params);
  return rows[0];
}

async function cleanup() {
  await pool.query(
    `DELETE FROM hand_players WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'smoke_%')`
  );
  await pool.query(
    `DELETE FROM player_notes
     WHERE owner_id IN (SELECT id FROM users WHERE username LIKE 'smoke_%')
        OR subject_id IN (SELECT id FROM users WHERE username LIKE 'smoke_%')`
  );
  await pool.query(
    `DELETE FROM token_transactions WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'smoke_%')`
  );
  await pool.query(
    `DELETE FROM table_seats WHERE user_id IN (SELECT id FROM users WHERE username LIKE 'smoke_%')`
  );
  await pool.query(
    `DELETE FROM invite_codes
     WHERE used_by IN (SELECT id FROM users WHERE username LIKE 'smoke_%')
        OR created_by IN (SELECT id FROM users WHERE username LIKE 'smoke_%')`
  );
  await pool.query(`DELETE FROM users WHERE username LIKE 'smoke_%'`);
}

const suffix = Date.now() % 100000;

await startServer();
console.log('server up');

// Admin-controlled economy: bootstrap an admin via the dev route, then run
// invites, membership, and funding through the real admin API.
// On a fresh database — CI's, every time — there is no user yet to mint an
// invite, and the first signup is precisely the one that needs none. On a dev
// box with players already registered, mint one the normal way. Asking for the
// invite unconditionally is what has failed every CI run since July.
let inviteA = null;
try {
  inviteA = (await api('/dev/invite', {})).code;
} catch (err) {
  if (!/No users yet/.test(err.message)) throw err;
  console.log('empty database: registering the first account without an invite');
}
const a = await api('/auth/register', {
  username: `smoke_a_${suffix}`,
  password: 'password1',
  ...(inviteA ? { invite: inviteA } : {}),
});
await api('/dev/promote', { username: `smoke_a_${suffix}` });
const inviteB = (await api('/admin/invites', {}, a.token)).code;
const b = await api('/auth/register', {
  username: `smoke_b_${suffix}`,
  password: 'password1',
  invite: inviteB,
});
await api(`/admin/players/${a.user.id}/adjust`, { amount: 50, note: 'smoke stake' }, a.token);
await api(`/admin/players/${b.user.id}/adjust`, { amount: 50, note: 'smoke stake' }, a.token);
await api(`/admin/players/${b.user.id}/member`, { member: true }, a.token);

const { tables } = await api('/tables', null, a.token);
console.log('lobby:', tables.map((t) => `${t.id}:${t.name} ${t.players}p`).join(', '));
// Real players may be seated on the dev DB — pick a table with room and
// whatever seats are actually open.
const table = tables.find((t) => t.seats.filter((taken) => !taken).length >= 2 && !t.handRunning);
if (!table) throw new Error('No table with two open seats');
const tableId = table.id;
const [seatA, seatB] = table.seats.flatMap((taken, i) => (taken ? [] : [i]));
console.log(`using ${table.name} (${table.smallBlind}/${table.bigBlind}), seats ${seatA} and ${seatB}`);

const sa = await connect(a.token);
const sb = await connect(b.token);

const states = { a: null, b: null };
sa.on('table:state', (s) => (states.a = s));
sb.on('table:state', (s) => (states.b = s));

await emit(sa, 'table:join', { tableId });
await emit(sb, 'table:join', { tableId });
await emit(sa, 'table:sit', { tableId, seatIdx: seatA, buyIn: 2000 });
const sitB = await emit(sb, 'table:sit', { tableId, seatIdx: seatB, buyIn: 2000 });
check('buy-in balance after two 20.00 buy-ins', sitB.balance, '30.00');

await sleep(4600);
check('hand auto-started', states.a?.hand?.phase, 'acting');
check('own hole cards visible to A', states.a.hand.players.find((p) => p.id === a.user.id).hole?.length, 2);
check('B hole cards hidden from A', states.a.hand.players.find((p) => p.id === b.user.id).hole, null);

const actorId = states.a.hand.actor;
const actorSocket = actorId === a.user.id ? sa : sb;
await emit(actorSocket, 'table:act', { tableId, action: { type: 'raise', to: 100 } });
console.log('raised to 100 mid-hand; killing server now');

server.kill('SIGKILL');
await sleep(500);

const rowA = await dbRow(`SELECT chips FROM table_seats WHERE table_id=$1 AND user_id=$2`, [tableId, a.user.id]);
const rowB = await dbRow(`SELECT chips FROM table_seats WHERE table_id=$1 AND user_id=$2`, [tableId, b.user.id]);
check('crash: A chips reverted to boundary', rowA.chips, 2000);
check('crash: B chips reverted to boundary', rowB.chips, 2000);
const balA = await dbRow(`SELECT token_balance FROM users WHERE id=$1`, [a.user.id]);
check('crash: A token balance intact', balA.token_balance, '30.00');

sa.disconnect();
sb.disconnect();

console.log('restarting server...');
await startServer();

const sa2 = await connect(a.token);
const sb2 = await connect(b.token);
sa2.on('table:state', (s) => (states.a = s));
sb2.on('table:state', (s) => (states.b = s));

const joinA = await emit(sa2, 'table:join', { tableId });
check('restore: hand voided', joinA.state.hand, null);
check('restore: A seat chips at boundary', joinA.state.seats[seatA].chips, 2000);
check('restore: B still sitting out', joinA.state.seats[seatB].sittingOut, true);

await emit(sb2, 'table:join', { tableId });
await sleep(4600);
check('hand restarted after both returned', states.a?.hand?.phase, 'acting');

const actor2 = states.a.hand.actor;
const actorSock2 = actor2 === a.user.id ? sa2 : sb2;
await emit(actorSock2, 'table:act', { tableId, action: { type: 'fold' } });
await sleep(300);
check('hand complete after fold', states.a.hand.phase, 'complete');

const winnerId = actor2 === a.user.id ? b.user.id : a.user.id;
const wSeat = await dbRow(`SELECT chips FROM table_seats WHERE table_id=$1 AND user_id=$2`, [tableId, winnerId]);
const lSeat = await dbRow(`SELECT chips FROM table_seats WHERE table_id=$1 AND user_id=$2`, [tableId, actor2]);
// Heads-up the folder is the small blind, so the pot they hand over is exactly
// one small blind. Derived from the table rather than hardcoded: this script
// takes whichever table has two free seats, which on a fresh database is Micro
// (5) and on a busy dev box is usually Small (10).
const blind = table.smallBlind;
check('winner stack synced to DB', wSeat.chips, 2000 + blind);
check('loser stack synced to DB', lSeat.chips, 2000 - blind);

const leaveA = await emit(sa2, 'table:leave', { tableId });
const leaveB = await emit(sb2, 'table:leave', { tableId });
console.log('cash-outs:', JSON.stringify(leaveA), JSON.stringify(leaveB));

const finalA = await dbRow(`SELECT token_balance FROM users WHERE id=$1`, [a.user.id]);
const finalB = await dbRow(`SELECT token_balance FROM users WHERE id=$1`, [b.user.id]);
check('tokens conserved across everything', Number(finalA.token_balance) + Number(finalB.token_balance), 100);
const seats = await pool.query(
  `SELECT 1 FROM table_seats WHERE table_id=$1 AND user_id IN ($2, $3)`,
  [tableId, a.user.id, b.user.id]
);
check('no seats left', seats.rows.length, 0);

sa2.disconnect();
sb2.disconnect();

// ---------------------------------------------------------------------------
// The graceful drain. Everything above tests the violent path — SIGKILL, no
// warning. This is the path every nssm restart and every deploy actually
// takes, and until now nothing covered it.
//
// Signals cannot be delivered between processes on Windows, which is why the
// server exposes a dev-only POST /api/dev/drain that drives the real
// shutdown() directly. It is mounted only outside production.
// ---------------------------------------------------------------------------

async function seatBoth(tok) {
  const s1 = await connect(tok.a);
  const s2 = await connect(tok.b);
  s1.on('table:state', (st) => (states.a = st));
  s2.on('table:state', (st) => (states.b = st));
  const joined = await emit(s1, 'table:join', { tableId });
  await emit(s2, 'table:join', { tableId });
  // Seats survive a restart, and joining is enough to come back to one. Only
  // buy in where the chair is actually empty.
  if (!joined.state.seats[seatA]) await emit(s1, 'table:sit', { tableId, seatIdx: seatA, buyIn: 2000 });
  if (!joined.state.seats[seatB]) await emit(s2, 'table:sit', { tableId, seatIdx: seatB, buyIn: 2000 });
  // Same 4.6s the first phase waits: the manager holds a 4s gap between hands.
  await sleep(4600);
  return [s1, s2];
}

// The server from the crash-recovery phase is still up; retire it before
// standing a new one on the same port.
server.kill('SIGKILL');
await waitForExit().catch(() => {});
await sleep(400);

// --- a hand that finishes inside the budget: drains clean, settles for real
await startServer();
console.log('');
console.log('drain: server back up for the graceful-shutdown checks');
const tok = { a: a.token, b: b.token };
let [sd1, sd2] = await seatBoth(tok);
check('drain: a hand is running before the drain', states.a?.hand?.phase, 'acting');

await api('/dev/drain', {});
await sleep(200);
// Folding ends the hand well inside the budget, so the drain should get the
// clean exit it waits for.
const foldId = states.a.hand.actor;
await emit(foldId === a.user.id ? sd1 : sd2, 'table:act', { tableId, action: { type: 'fold' } });
check('drain: server exited on its own', await waitForExit(), 0);
check('drain: it reported a clean drain', /"clean":true/.test(serverLog), true);
check('drain: no hand was voided', /drain timed out/.test(serverLog), false);

const afterClean = await pool.query(
  `SELECT sum(chips)::int AS total FROM table_seats WHERE table_id=$1 AND user_id IN ($2,$3)`,
  [tableId, a.user.id, b.user.id]
);
check('drain: both stacks settled to the database', afterClean.rows[0].total, 4000);
sd1.disconnect();
sd2.disconnect();

// --- a hand that outruns the budget: voided back to its boundary
await startServer({ DRAIN_MS: '1500' });
console.log('drain: restarted with a 1.5s budget for the timeout case');
[sd1, sd2] = await seatBoth(tok);
check('drain: a hand is running before the short drain', states.a?.hand?.phase, 'acting');

// Put real money in the middle, so a void that failed would show up as chips
// stranded away from the boundary.
const raiserId = states.a.hand.actor;
await emit(raiserId === a.user.id ? sd1 : sd2, 'table:act', { tableId, action: { type: 'raise', to: 300 } });
await sleep(200);

await api('/dev/drain', {});
// Nobody acts. The budget runs out with the hand still up.
check('drain: server exited after giving up', await waitForExit(), 0);
check('drain: it reported the timeout', /drain timed out/.test(serverLog), true);
check('drain: and did not claim a clean drain', /"clean":true/.test(serverLog), false);
sd1.disconnect();
sd2.disconnect();

// The whole point: an overrun hand is voided, not half-settled.
const afterVoid = await pool.query(
  `SELECT sum(chips)::int AS total FROM table_seats WHERE table_id=$1 AND user_id IN ($2,$3)`,
  [tableId, a.user.id, b.user.id]
);
check('drain: the voided hand left every chip at its boundary', afterVoid.rows[0].total, 4000);

await startServer();
const sc1 = await connect(a.token);
const sc2 = await connect(b.token);
await emit(sc1, 'table:join', { tableId });
await emit(sc2, 'table:join', { tableId });
await emit(sc1, 'table:leave', { tableId });
await emit(sc2, 'table:leave', { tableId });
const drained = await dbRow(`SELECT token_balance FROM users WHERE id=$1`, [a.user.id]);
const drainedB = await dbRow(`SELECT token_balance FROM users WHERE id=$1`, [b.user.id]);
check(
  'drain: tokens still conserved after both shutdowns',
  Number(drained.token_balance) + Number(drainedB.token_balance),
  100
);
sc1.disconnect();
sc2.disconnect();

server.kill('SIGKILL');
await cleanup();
await pool.end();
console.log('done');
