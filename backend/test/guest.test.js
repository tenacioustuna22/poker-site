import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { Server } from 'socket.io';
import { io as ioc } from 'socket.io-client';
import { setupTestDb, createUser } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

// The guest surface, end to end: what a visitor with no account can see and
// do — and everything they must not. These pins are the security contract
// for opening the front window.

let pool;
let manager;
let io;
let srv;
let port;
let alice;
let bob;
let publicTableId;
let privateTableId;
let signToken;
const clients = [];

function connect(auth = {}) {
  const c = ioc(`http://127.0.0.1:${port}`, { auth, transports: ['websocket'] });
  clients.push(c);
  return c;
}

const ask = (socket, event, payload) =>
  new Promise((resolve) => socket.emit(event, payload, resolve));

async function until(fn, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for condition');
}

before(async () => {
  pool = await setupTestDb('poker_test_guest');
  const { TableManager } = await import('../src/game/tableManager.js');
  const { attachTableSockets } = await import('../src/sockets/tables.js');
  const { default: publicRouter } = await import('../src/routes/public.js');
  ({ signToken } = await import('../src/services/auth.js'));

  alice = await createUser(pool, 'alice', '50.00');
  bob = await createUser(pool, 'bob', '50.00');

  manager = new TableManager({ nextHandDelayMs: 25, actionTimeoutMs: 5000, disconnectedTimeoutMs: 5000 });
  await manager.init();

  const pub = await manager.createTable({
    name: 'Fishbowl',
    smallBlind: 10,
    bigBlind: 20,
    minBuyIn: 1000,
    maxBuyIn: 4000,
    createdBy: alice,
  });
  publicTableId = pub.id;
  const priv = await manager.createTable({
    name: 'Back Room',
    smallBlind: 10,
    bigBlind: 20,
    minBuyIn: 1000,
    maxBuyIn: 4000,
    isPrivate: true,
    createdBy: alice,
  });
  privateTableId = priv.id;

  const app = express();
  app.use('/api/public', publicRouter(manager));
  srv = createServer(app);
  io = new Server(srv);
  attachTableSockets(io, manager);
  await new Promise((r) => srv.listen(0, r));
  port = srv.address().port;

  // A live game for guests to watch — and a finished hand so the
  // leaderboard has a row to serve.
  await manager.sit(publicTableId, alice, 'alice', 0, 2000);
  await manager.sit(publicTableId, bob, 'bob', 1, 2000);
  const table = manager.tables.get(publicTableId);
  await until(() => table.hand !== null && table.hand.phase === 'acting');
  await manager.act(publicTableId, table.hand.currentActorId(), { type: 'fold' });
  await until(() => table.hand === null || table.hand.phase !== 'acting');
  await until(() => table.hand !== null && table.hand.phase === 'acting', 5000);
});

after(async () => {
  for (const c of clients) c.close();
  manager.stop();
  io.close();
  await new Promise((r) => srv.close(r));
  await pool.end();
});

test('public tables endpoint needs no auth and leaks nothing', async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/public/tables`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control') ?? '', /max-age/);
  const { tables } = await res.json();

  assert.ok(tables.some((t) => t.name === 'Fishbowl'), 'public rooms are listed');
  assert.ok(!tables.some((t) => t.name === 'Back Room'), 'private rooms are not');
  for (const t of tables) {
    assert.ok(!('inviteCode' in t), 'no invite codes in the shape at all');
  }
  const raw = JSON.stringify(tables);
  assert.ok(!raw.includes('alice') && !raw.includes('bob'), 'no player names anywhere');
});

test('public leaderboard strips user ids down to name, net, hands', async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/public/leaderboard`);
  assert.equal(res.status, 200);
  const { monthly, allTime } = await res.json();
  assert.ok(allTime.length > 0, 'the played hand put someone on the board');
  for (const row of [...monthly, ...allTime]) {
    assert.deepEqual(Object.keys(row).sort(), ['hands', 'net', 'username']);
  }
});

test('a bad token is refused outright — not demoted to guest', async () => {
  const c = connect({ token: 'garbage' });
  const err = await new Promise((resolve) => c.on('connect_error', resolve));
  assert.match(err.message, /Unauthorized/);
});

test('a guest can watch a public table: anonymized, chatless, viewer-blind', async () => {
  const c = connect();
  await new Promise((resolve) => c.on('connect', resolve));

  const res = await ask(c, 'table:join', { tableId: publicTableId });
  assert.equal(res.ok, true);
  assert.deepEqual(res.chat, [], 'no chat scrollback for guests');

  const { state } = res;
  const names = state.seats.filter(Boolean).map((s) => s.nickname);
  assert.deepEqual(names, ['Seat 1', 'Seat 2'], 'players are their chairs, not their names');
  assert.equal(state.legal, null, 'no legal actions for a null viewer');
  assert.equal(state.inviteCode, null);
  assert.equal(state.isHost, false);
  for (const p of state.hand.players) {
    assert.equal(p.hole, null, 'no hole cards leak to the rail');
  }
  const raw = JSON.stringify(state);
  assert.ok(!raw.includes('alice') && !raw.includes('bob'), 'no member name in the whole payload');
});

test('a guest cannot join a private room, even knowing its id', async () => {
  const c = connect();
  await new Promise((resolve) => c.on('connect', resolve));
  const res = await ask(c, 'table:join', { tableId: privateTableId });
  assert.equal(res.ok, false);
  assert.match(res.error, /private game/);
});

test('every play-shaped event answers "sign in"', async () => {
  const c = connect();
  await new Promise((resolve) => c.on('connect', resolve));
  await ask(c, 'table:join', { tableId: publicTableId });

  for (const [event, payload] of [
    ['table:sit', { tableId: publicTableId, seatIdx: 2, buyIn: 1000 }],
    ['table:act', { tableId: publicTableId, action: { type: 'fold' } }],
    ['chat:send', { tableId: publicTableId, text: 'hello' }],
    ['table:topUp', { tableId: publicTableId, chips: 1000 }],
    ['table:show', { tableId: publicTableId, cards: [0] }],
    ['table:time', { tableId: publicTableId }],
    ['table:sitOut', { tableId: publicTableId, on: true }],
    ['table:leave', { tableId: publicTableId }],
  ]) {
    const res = await ask(c, event, payload);
    assert.equal(res.ok, false, `${event} must be refused`);
    assert.match(res.error, /Sign in to play/, `${event} answers with the door`);
  }
});

test('members chat among themselves; the rail hears nothing and counts anyway', async () => {
  const guest = connect();
  await new Promise((resolve) => guest.on('connect', resolve));
  const guestHeard = [];
  guest.on('chat:message', (m) => guestHeard.push(m));
  await ask(guest, 'table:join', { tableId: publicTableId });

  const member = connect({ token: signToken({ id: alice, username: 'alice', token_version: 0 }) });
  await new Promise((resolve) => member.on('connect', resolve));
  const memberHeard = [];
  member.on('chat:message', (m) => memberHeard.push(m));
  const joined = await ask(member, 'table:join', { tableId: publicTableId });
  assert.equal(joined.ok, true);
  assert.ok(joined.state.watchers >= 1, 'the guest at the rail is counted');
  assert.ok(
    joined.state.seats.filter(Boolean).some((s) => s.nickname === 'alice'),
    'members still see real names'
  );

  const sent = await ask(member, 'chat:send', { tableId: publicTableId, text: 'members only' });
  assert.equal(sent.ok, true);
  await until(() => memberHeard.some((m) => m.text === 'members only'));
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(guestHeard.length, 0, 'not one word reaches the guest room');
});
