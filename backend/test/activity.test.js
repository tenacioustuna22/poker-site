import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupTestDb, createUser } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let activity;

before(async () => {
  pool = await setupTestDb('poker_test_activity');
  activity = await import('../src/services/activity.js');
});

after(async () => {
  await pool.end();
});

const seen = async (id) => {
  const { rows } = await pool.query(
    `SELECT last_active_at, last_login_at FROM users WHERE id = $1`,
    [id]
  );
  return rows[0];
};

const setActive = (id, ago) =>
  pool.query(`UPDATE users SET last_active_at = now() - interval '${ago}' WHERE id = $1`, [id]);

test('a login stamps both the login and the activity clock', async () => {
  const id = await createUser(pool, 'aria', '10.00');
  await activity.recordLogin(id);

  const s = await seen(id);
  assert.ok(s.last_login_at, 'login recorded');
  assert.ok(s.last_active_at, 'a login is also activity');
  assert.ok(Date.now() - new Date(s.last_active_at) < 5000);
});

test('activity past the throttle window moves the clock', async () => {
  const id = await createUser(pool, 'bram', '10.00');
  await setActive(id, '2 hours');
  const before = (await seen(id)).last_active_at;

  await activity.touchActivity(id);

  const after = (await seen(id)).last_active_at;
  assert.ok(new Date(after) > new Date(before), 'a stale clock is refreshed');
  assert.ok(Date.now() - new Date(after) < 5000);
});

// Every click would otherwise be a write; five-minute resolution is far finer
// than the "how many days idle" question this answers.
test('activity inside the throttle window is not written again', async () => {
  const id = await createUser(pool, 'cleo', '10.00');
  await activity.touchActivity(id);
  const first = (await seen(id)).last_active_at;

  await activity.touchActivity(id);
  await activity.touchActivity(id);

  assert.deepEqual((await seen(id)).last_active_at, first, 'the clock did not move');
});

// Signing up hands back a token, so it counts as being here. Leaving these null
// would sort a brand-new account straight into the inactive pile.
test('a brand-new account is not born inactive', async () => {
  const auth = await import('../src/services/auth.js');
  const inviter = await createUser(pool, 'inviter', '0.00');
  await pool.query(`INSERT INTO invite_codes (code, created_by) VALUES ('WELCOME1', $1)`, [inviter]);

  const { user } = await auth.registerUser('newbie', 'password1', 'WELCOME1');

  const s = await seen(user.id);
  assert.ok(s.last_active_at, 'the activity clock starts at signup');
  assert.ok(s.last_login_at, 'and so does the login clock');
  assert.ok(Date.now() - new Date(s.last_active_at) < 5000);
});

test('a player who has never been seen still touches cleanly', async () => {
  const id = await createUser(pool, 'dax', '10.00');
  await pool.query(`UPDATE users SET last_active_at = NULL WHERE id = $1`, [id]);

  await activity.touchActivity(id);

  assert.ok((await seen(id)).last_active_at, 'a null clock is set, not skipped');
});
