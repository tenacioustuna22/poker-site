// One-off: verifies handLabel on an isolated private table, without touching
// tables real players are using. Leaves the players seated so a screenshot
// can be taken; pass --cleanup to make them leave instead.
import 'dotenv/config';
import { io } from 'socket.io-client';

const API = 'http://localhost:4000';
const cleanup = process.argv.includes('--cleanup');

async function login(username) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'password1' }),
  });
  return (await res.json()).token;
}

const connect = (token) =>
  new Promise((resolve, reject) => {
    const s = io(API, { auth: { token }, transports: ['websocket'] });
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });

const emit = (s, event, payload) =>
  new Promise((resolve, reject) =>
    s.emit(event, payload, (r) => (r.ok ? resolve(r) : reject(new Error(`${event}: ${r.error}`))))
  );

const tokenA = await login('ui_alice');
const tokenB = await login('ui_bob');
const sa = await connect(tokenA);
const sb = await connect(tokenB);

if (cleanup) {
  const tableId = Number(process.argv[process.argv.indexOf('--cleanup') + 1]);
  for (const s of [sa, sb]) {
    await emit(s, 'table:leave', { tableId }).catch(() => {});
    s.disconnect();
  }
  console.log('cleaned up table', tableId);
  process.exit(0);
}

const created = await fetch(`${API}/api/tables`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
  body: JSON.stringify({ name: 'Label Probe', smallBlind: 10, isPrivate: true }),
});
const { table } = await created.json();
console.log('created isolated table', table.id);

const labels = { a: null, b: null };
sa.on('table:state', (st) => (labels.a = st.hand?.handLabel ?? labels.a));
sb.on('table:state', (st) => (labels.b = st.hand?.handLabel ?? labels.b));

await emit(sa, 'table:join', { tableId: table.id });
await emit(sb, 'table:join', { tableId: table.id });
await emit(sa, 'table:sit', { tableId: table.id, seatIdx: 0, buyIn: 2000 });
await emit(sb, 'table:sit', { tableId: table.id, seatIdx: 4, buyIn: 2000 });

await new Promise((r) => setTimeout(r, 5000));
const ok = (l) => typeof l === 'string' && /high|Pair|Two Pair|Three|Straight|Flush|Full House|Four/.test(l);
console.log(`alice sees: "${labels.a}" | bob sees: "${labels.b}"`);
console.log(ok(labels.a) && ok(labels.b) ? 'PASS: both viewers get a hand label' : 'FAIL');
console.log('TABLE_ID=' + table.id);
sa.disconnect();
sb.disconnect();
process.exit(ok(labels.a) && ok(labels.b) ? 0 : 1);
