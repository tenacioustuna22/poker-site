import 'dotenv/config';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import bcrypt from 'bcrypt';
import pg from 'pg';
import { generateSecret, totp } from '../src/services/totp.js';

// Dress-rehearse a restored club: can a granted player actually sit down and
// play, on this build, with this data?
//
// The smoke test proves the money path on a database it built itself. This
// proves it on a real club restored into a scratch copy — after a reset, a
// migration, a restore, or a dependency bump — using only the endpoints a
// person would use. Nothing is stubbed: invites are minted from /admin,
// players register against them, and the host grants a month and a balance
// exactly as they would on the night.
//
// It refuses any database whose name it does not consider disposable.
// Pointed at the live club, this would deal real hands.

const PORT = Number(process.env.REHEARSE_PORT || 4320);
const BASE = `http://localhost:${PORT}`;
const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dbName = decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.replace(/^\//, ''));
if (!/rehearsal|clone|scratch|test/i.test(dbName)) {
  console.error(
    `Refusing: "${dbName}" is not a disposable database.\n` +
      'This deals hands and mints invites. Point it at a restored copy, e.g.\n' +
      '  DATABASE_URL=postgresql://.../poker_rehearsal npm run rehearse'
  );
  process.exit(1);
}

let failures = 0;
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  const detail = ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail}`);
  if (!ok) failures++;
};

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let server;

// A restored club may already hold money. Everything below is asserted as a
// change from where it started, so this runs against any copy — and twice in
// a row against the same one.
const opening = (
  await pool.query(`
    SELECT coalesce((SELECT sum(token_balance) FROM users), 0)        AS wallets,
           coalesce((SELECT sum(amount) FROM token_transactions), 0)  AS ledger`)
).rows[0];

function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn('node', ['src/index.js'], {
      cwd: BACKEND,
      // The production build, serving frontend/dist, exactly as players get it.
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => d.toString().includes('listening') && resolve());
    server.stderr.on('data', (d) => console.error('[server]', d.toString().trim()));
    setTimeout(() => reject(new Error('server did not start')), 10000);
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

const connect = (token) =>
  new Promise((resolve, reject) => {
    const s = io(BASE, { transports: ['websocket'], auth: { token } });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
    setTimeout(() => reject(new Error('socket never connected')), 8000);
  });

const emit = (s, ev, payload) =>
  new Promise((resolve, reject) => {
    s.emit(ev, payload, (r) => (r && r.ok ? resolve(r) : reject(new Error(`${ev}: ${r && r.error}`))));
    setTimeout(() => reject(new Error(`${ev}: no answer`)), 8000);
  });

// The host's password is the host's. The clone is disposable, so it gets one
// we know. This is the only thing here a real night would not do.
const HOST_PW = 'rehearsal-password-1';
// The host has two-factor enabled — correctly — and in production the admin
// controls refuse to work without it. So the rehearsal completes a real 2FA
// login rather than standing the gate down, which tests more, not less.
//
// The clone gets a freshly generated secret of our own: the host's real seed
// stays untouched and unread.
const HOST_TOTP = generateSecret();
const hostRows = (
  await pool.query(
    `UPDATE users SET password_hash = $1, totp_enabled = true, totp_secret = $2
      WHERE is_admin = true RETURNING username, id`,
    [await bcrypt.hash(HOST_PW, 12), HOST_TOTP]
  )
).rows;
if (!hostRows[0]) throw new Error('the restored club has no admin');
const hostName = hostRows[0].username;
console.log(`rehearsing "${dbName}" as host ${hostName} on :${PORT}`);
console.log('');

await startServer();

// A password alone must not be enough for an account with 2FA on. The server
// answers 200 with a challenge rather than an error — that is deliberate, so
// the client knows to ask for a code — so the thing to assert is that no token
// came back with it.
const challenge = await api('/auth/login', { username: hostName, password: HOST_PW });
check('a password alone only earns a 2FA challenge', challenge.requires2fa, true);
check('and no token comes with it', challenge.token, undefined);

let badCode = null;
try {
  await api('/auth/login', { username: hostName, password: HOST_PW, code: '000000' });
} catch (err) {
  badCode = err.message;
}
check('a wrong 2FA code is refused', Boolean(badCode), true);

const host = await api('/auth/login', {
  username: hostName,
  password: HOST_PW,
  code: totp(HOST_TOTP),
});
check('the host signs in with a valid 2FA code', Boolean(host.token), true);
console.log(`   club opens with ${opening.wallets} in wallets, ${opening.ledger} in the ledger`);

// --- the exact flow the host performs on the night ---
const invite = await api('/admin/invites', {}, host.token);
check('the host can mint an invite', typeof invite.code === 'string' && invite.code.length > 0, true);

const guestName = `reh${Date.now() % 100000}`;
const player = await api('/auth/register', {
  username: guestName,
  password: 'password1',
  invite: invite.code,
});
check('a new player registers against it', player.user.username, guestName);
check('and arrives with nothing', player.user.token_balance, '0.00');

const { tables } = await api('/tables', null, host.token);
const table = tables.find((t) => t.seats.filter(Boolean).length === 0 && !t.handRunning);
if (!table) throw new Error('no empty table to rehearse on');
const [seatA, seatB] = [0, 1];

// A player with no month and no money must not get a seat.
let refused = null;
const sBroke = await connect(player.token);
await emit(sBroke, 'table:join', { tableId: table.id });
try {
  await emit(sBroke, 'table:sit', { tableId: table.id, seatIdx: seatA, buyIn: 2000 });
} catch (err) {
  refused = err.message;
}
check('an ungranted player cannot sit', Boolean(refused), true);
console.log(`   refused with: ${refused}`);
sBroke.disconnect();

// --- the host grants a month and a balance ---
await api(`/admin/players/${player.user.id}/member`, { member: true }, host.token);
await api(`/admin/players/${player.user.id}/adjust`, { amount: 50, note: 'rehearsal stake' }, host.token);
await api(`/admin/players/${host.user.id}/adjust`, { amount: 50, note: 'rehearsal stake' }, host.token);
const granted = await api('/users/me', null, player.token);
check('the granted player now has a balance', granted.user.token_balance, '50.00');
check('and a membership', granted.user.is_member, true);

// --- they play ---
const sHost = await connect(host.token);
const sPlayer = await connect(player.token);
const states = {};
sHost.on('table:state', (st) => (states.host = st));
sPlayer.on('table:state', (st) => (states.player = st));
await emit(sHost, 'table:join', { tableId: table.id });
await emit(sPlayer, 'table:join', { tableId: table.id });
await emit(sHost, 'table:sit', { tableId: table.id, seatIdx: seatA, buyIn: 2000 });
const sat = await emit(sPlayer, 'table:sit', { tableId: table.id, seatIdx: seatB, buyIn: 2000 });
check('a granted player can sit down', sat.balance, '30.00');

await sleep(4600);
check('a hand deals itself', states.host && states.host.hand && states.host.hand.phase, 'acting');

// Play hands out so real money moves between them.
let played = 0;
for (let i = 0; i < 40 && played < 3; i++) {
  const st = states.host;
  if (st && st.hand && st.hand.phase === 'acting') {
    const actor = st.hand.actor;
    const mine = actor === host.user.id;
    const sock = mine ? sHost : sPlayer;
    const legal = mine ? st.legal : states.player && states.player.legal;
    try {
      if (legal && legal.check) await emit(sock, 'table:act', { tableId: table.id, action: { type: 'check' } });
      else if (legal && legal.call) await emit(sock, 'table:act', { tableId: table.id, action: { type: 'call' } });
      else await emit(sock, 'table:act', { tableId: table.id, action: { type: 'fold' } });
    } catch {
      // The action clock may have moved on; the loop re-reads state.
    }
  } else if (st && st.hand && st.hand.phase === 'complete') {
    played++;
    await sleep(4600);
  }
  await sleep(350);
}
check('hands played through to completion', played >= 1, true);
console.log(`   ${played} hand(s) completed`);

// --- everyone cashes out ---
await emit(sHost, 'table:leave', { tableId: table.id });
await emit(sPlayer, 'table:leave', { tableId: table.id });
sHost.disconnect();
sPlayer.disconnect();
await sleep(800);

// --- the books ---
const books = (
  await pool.query(`
    SELECT
      (SELECT coalesce(sum(token_balance), 0) FROM users)                       AS wallets,
      (SELECT coalesce(sum(amount), 0) FROM token_transactions)                 AS ledger,
      (SELECT coalesce(sum(chips), 0) FROM table_seats)                         AS chips,
      (SELECT count(*)::int FROM (
         SELECT u.id FROM users u LEFT JOIN token_transactions t ON t.user_id = u.id
         GROUP BY u.id HAVING u.token_balance <> coalesce(sum(t.amount), 0)) x) AS adrift,
      (SELECT count(*)::int FROM hands)                                         AS hands`)
).rows[0];
console.log(`   wallets ${books.wallets}  ledger ${books.ledger}  chips ${books.chips}  hands ${books.hands}`);
check('every wallet matches its own ledger', books.adrift, 0);
check('wallets equal the ledger in total', Number(books.wallets), Number(books.ledger));
check('no chips stranded on a table', Number(books.chips), 0);
// 100.00 of grants went in and a night of poker moved it around. Poker is
// zero-sum, so the club should be exactly 100.00 richer and not a cent more,
// whatever the players did to each other in between.
check('the club grew by exactly what was granted', Number(books.wallets) - Number(opening.wallets), 100);
check('and the ledger grew by the same', Number(books.ledger) - Number(opening.ledger), 100);
check('hands were recorded', books.hands > 0, true);

server.kill('SIGKILL');
await pool.end();
console.log('');
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
