// Soak test: bot players hammer an isolated server + database, then the
// ledger must balance to the cent. Usage:
//   node scripts/soak.mjs [--bots 12] [--seconds 180]
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { io } from 'socket.io-client';
import pg from 'pg';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? def : Number(process.argv[i + 1]);
};
const BOTS = arg('bots', 12);
const SECONDS = arg('seconds', 180);

const PORT = 4300;
const API = `http://localhost:${PORT}`;
const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const PG_BASE = process.env.PG_BASE_URL ?? 'postgresql://postgres:postgres@localhost:5432';
const DB = 'poker_soak';
const DB_URL = `${PG_BASE}/${DB}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => Math.floor(Math.random() * n);
const failures = [];
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures.push(label);
};

// ---- fresh database ----
const admin = new pg.Client({ connectionString: `${PG_BASE}/postgres` });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${DB}`);
await admin.end();
process.env.DATABASE_URL = DB_URL;
const { pool } = await import('../src/db/pool.js');
const { runMigrations } = await import('../src/db/migrate.js');
await runMigrations(pool);
console.log(`fresh ${DB} migrated`);

// ---- server ----
const server = spawn('node', ['src/index.js'], {
  cwd: BACKEND,
  env: { ...process.env, PORT: String(PORT), DATABASE_URL: DB_URL, LOG_LEVEL: 'warn' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverErrors = '';
server.stderr.on('data', (d) => (serverErrors += d.toString()));
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d.toString()));
{
  const deadline = Date.now() + 10000;
  let up = false;
  while (Date.now() < deadline && !up) {
    try {
      up = (await fetch(`${API}/api/health`)).ok;
    } catch {
      await sleep(200);
    }
  }
  if (!up) {
    console.error(serverErrors || serverLog);
    throw new Error('server did not start');
  }
}
console.log(`soak server on :${PORT}, ${BOTS} bots for ${SECONDS}s`);

// ---- bots ----
const stats = { acts: 0, sits: 0, leaves: 0, errors: 0 };

async function api(path, body, token) {
  const res = await fetch(`${API}/api${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res.json();
}

class Bot {
  constructor(i) {
    this.name = `soak_${i}`;
    this.tableId = null;
    this.acting = false;
    this.stopped = false;
  }

  async start(invite) {
    const reg = await api('/auth/register', {
      username: this.name,
      password: 'password1',
      invite,
    });
    this.token = reg.token;
    this.id = reg.user.id;
    this.socket = io(API, { auth: { token: this.token }, transports: ['websocket'] });
    this.socket.on('table:state', (st) => this.onState(st));
    await new Promise((r) => this.socket.on('connect', r));
  }

  emit(event, payload) {
    return new Promise((resolve) => {
      this.socket.emit(event, payload, (res) => {
        if (!res.ok) stats.errors++;
        resolve(res);
      });
    });
  }

  async onState(st) {
    if (this.stopped || this.acting || !st.legal) return;
    this.acting = true;
    await sleep(30 + rand(120));
    const legal = st.legal;
    let action;
    const roll = Math.random();
    if (legal.raise && roll < 0.22) {
      const spread = Math.min(legal.raise.maxTo - legal.raise.minTo, 200);
      action = { type: 'raise', to: legal.raise.minTo + rand(spread + 1) };
    } else if (legal.call && roll < 0.85) action = { type: 'call' };
    else if (legal.check) action = { type: 'check' };
    else action = { type: 'fold' };
    const res = await this.emit('table:act', { tableId: this.tableId, action });
    if (res.ok) stats.acts++;
    this.acting = false;
  }

  async loop() {
    while (!this.stopped) {
      try {
        if (!this.tableId) {
          const { tables } = await api('/tables', null, this.token);
          const open = tables.filter((t) => t.seats.some((taken) => !taken));
          if (open.length) {
            const t = open[rand(open.length)];
            const free = t.seats.flatMap((taken, i) => (taken ? [] : [i]));
            const seatIdx = free[rand(free.length)];
            const buyIn = (10 + rand(31)) * 100;
            await this.emit('table:join', { tableId: t.id });
            const res = await this.emit('table:sit', { tableId: t.id, seatIdx, buyIn });
            if (res.ok) {
              this.tableId = t.id;
              stats.sits++;
            } else if (String(res.error).includes('need') || String(res.error).includes('Buy-in')) {
              await api(`/admin/players/${this.id}/adjust`, { amount: 100, note: 'rebuy' }, Bot.adminToken);
            }
          }
        } else if (Math.random() < 0.04) {
          const res = await this.emit('table:leave', { tableId: this.tableId });
          if (res.ok) {
            stats.leaves++;
            this.tableId = null;
          }
        }
      } catch {
        stats.errors++;
      }
      await sleep(1500 + rand(2000));
    }
  }

  async shutdown() {
    this.stopped = true;
    // Leave until the seat is actually gone (mid-hand leaves settle at the
    // hand boundary, so retry while the hand plays out).
    for (let i = 0; i < 40; i++) {
      if (!this.tableId) break;
      const res = await this.emit('table:leave', { tableId: this.tableId });
      if (res.ok && !res.pending) break;
      if (!res.ok && String(res.error).includes('Not seated')) break;
      await sleep(1500);
    }
    this.socket.disconnect();
  }
}

// The first account on the fresh database bootstraps as admin; it invites,
// funds, and enrolls every other bot through the real admin API.
const bots = Array.from({ length: BOTS }, (_, i) => new Bot(i));
await bots[0].start(undefined);
Bot.adminToken = bots[0].token;
for (let i = 1; i < bots.length; i++) {
  const { code } = await api('/admin/invites', {}, Bot.adminToken);
  await bots[i].start(code);
}
for (const b of bots) {
  await api(`/admin/players/${b.id}/adjust`, { amount: 500, note: 'soak stake' }, Bot.adminToken);
  await api(`/admin/players/${b.id}/member`, { member: true }, Bot.adminToken);
  b.loop();
}

await sleep(SECONDS * 1000);
console.log('winding down: everyone cashes out…');
await Promise.all(bots.map((b) => b.shutdown()));
await sleep(2000);

// ---- invariants ----
const q = (sql, params) => pool.query(sql, params).then((r) => r.rows);

const seats = await q(`SELECT count(*)::int n FROM table_seats`);
check('no chips left on any table', seats[0].n === 0, `${seats[0].n} seats remain`);

const perUser = await q(`
  SELECT u.id, u.username, u.token_balance,
         coalesce((SELECT sum(amount) FROM token_transactions tt WHERE tt.user_id = u.id), 0) AS ledger
  FROM users u`);
let ledgerOk = true;
for (const u of perUser) {
  if (Number(u.token_balance) !== Number(u.ledger)) {
    ledgerOk = false;
    console.log(`  ${u.username}: balance ${u.token_balance} != ledger sum ${u.ledger}`);
  }
}
check('every balance equals its ledger sum to the cent', ledgerOk);

const totals = await q(`
  SELECT
    (SELECT coalesce(sum(token_balance), 0) FROM users) AS balances,
    (SELECT coalesce(sum(amount), 0) FROM token_transactions WHERE type = 'admin') AS granted`);
const { balances, granted } = totals[0];
check(
  'tokens conserved globally (balances = admin grants)',
  Number(balances) === Number(granted),
  `balances=${balances} granted=${granted}`
);

const hands = await q(`SELECT count(*)::int n, coalesce(sum(pot),0)::int pot FROM hands`);
check(`meaningful play happened (${hands[0].n} hands, total pots ${(hands[0].pot / 100).toFixed(2)})`, hands[0].n > 20);

const handPlayers = await q(`
  SELECT coalesce(sum(chips_delta), 0)::int zero_sum FROM hand_players`);
check('recorded hands are zero-sum', handPlayers[0].zero_sum === 0, `sum=${handPlayers[0].zero_sum}`);

const errorLines = (serverLog + serverErrors)
  .split('\n')
  .filter((l) => l.includes('"level":50') || l.includes('"level":60'));
check('no server errors logged', errorLines.length === 0, errorLines.slice(0, 3).join(' | '));

console.log(`stats: ${stats.acts} actions, ${stats.sits} sit-downs, ${stats.leaves} leaves, ${stats.errors} rejected ops (expected: races)`);

server.kill('SIGKILL');
await pool.end();
process.exit(failures.length ? 1 : 0);
