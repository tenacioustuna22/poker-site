import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { setupTestDb, createUser } from './helpers/testDb.js';

process.env.JWT_SECRET ??= 'test-secret';

let pool;
let auth;
let alice;

before(async () => {
  pool = await setupTestDb('poker_test_auth');
  auth = await import('../src/services/auth.js');
  alice = await createUser(pool, 'alice', '0.00');
  const hash = await bcrypt.hash('original-pass', 4);
  await pool.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [alice, hash]);
});

after(async () => {
  await pool.end();
});

test('tokens carry the version and survive while it is current', async () => {
  const token = auth.signToken({ id: alice, username: 'alice', token_version: 0 });
  const decoded = auth.decodeToken(token);
  assert.equal(decoded.userId, alice);
  assert.equal(decoded.tokenVersion, 0);
  await auth.assertTokenCurrent(decoded);
});

test('legacy tokens without a version claim are treated as version 0', async () => {
  const jwt = (await import('jsonwebtoken')).default;
  const legacy = jwt.sign({ sub: alice, username: 'alice' }, process.env.JWT_SECRET);
  const decoded = auth.decodeToken(legacy);
  assert.equal(decoded.tokenVersion, 0);
  await auth.assertTokenCurrent(decoded);
});

test('revoking sessions invalidates existing tokens', async () => {
  const token = auth.signToken({ id: alice, username: 'alice', token_version: 0 });
  await auth.revokeAllSessions(alice);
  await assert.rejects(auth.assertTokenCurrent(auth.decodeToken(token)), /Session revoked/);
});

test('password reset: unknown users get no token, real flow is single-use', async () => {
  assert.equal(await auth.requestPasswordReset('nobody-here', 'http://x'), null);

  const token = await auth.requestPasswordReset('alice', 'http://x');
  assert.ok(token);

  await assert.rejects(auth.resetPassword(token, 'short'), /at least 8/);
  await auth.resetPassword(token, 'brand-new-password');

  const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [alice]);
  assert.ok(await bcrypt.compare('brand-new-password', rows[0].password_hash));

  await assert.rejects(auth.resetPassword(token, 'another-password'), /invalid or has expired/);
});

test('expired reset tokens are rejected', async () => {
  const token = await auth.requestPasswordReset('alice', 'http://x');
  await pool.query(`UPDATE password_resets SET expires_at = now() - interval '1 minute'`);
  await assert.rejects(auth.resetPassword(token, 'whatever-pass'), /invalid or has expired/);
});

test('change password requires the current one and revokes other sessions', async () => {
  await assert.rejects(
    auth.changePassword(alice, 'wrong-guess', 'next-password-1'),
    /Current password is incorrect/
  );

  const oldToken = auth.signToken({
    id: alice,
    username: 'alice',
    token_version: (await pool.query(`SELECT token_version FROM users WHERE id = $1`, [alice])).rows[0].token_version,
  });

  const freshJwt = await auth.changePassword(alice, 'brand-new-password', 'next-password-1');
  await auth.assertTokenCurrent(auth.decodeToken(freshJwt));
  await assert.rejects(auth.assertTokenCurrent(auth.decodeToken(oldToken)), /Session revoked/);
});
