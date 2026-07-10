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

test('password reset: the request raises a flag, the host mints a single-use code', async () => {
  await auth.flagResetRequest('nobody-here');

  await auth.flagResetRequest('alice');
  let { rows } = await pool.query(`SELECT reset_requested_at FROM users WHERE id = $1`, [alice]);
  assert.ok(rows[0].reset_requested_at, 'request lands on the account');

  await assert.rejects(auth.issueResetCode(999999), /No such player/);
  const { code, username } = await auth.issueResetCode(alice);
  assert.equal(username, 'alice');
  assert.match(code, /^[A-Z2-9]{8}$/);

  ({ rows } = await pool.query(`SELECT reset_requested_at FROM users WHERE id = $1`, [alice]));
  assert.equal(rows[0].reset_requested_at, null, 'minting the code clears the flag');

  await assert.rejects(auth.resetPassword(code, 'short'), /at least 8/);
  await auth.resetPassword(` ${code.toLowerCase()} `, 'brand-new-password');

  const { rows: u } = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [alice]);
  assert.ok(await bcrypt.compare('brand-new-password', u[0].password_hash));

  await assert.rejects(auth.resetPassword(code, 'another-password'), /invalid or has expired/);
});

test('a fresh code retires the outstanding one, and codes expire', async () => {
  const { code: stale } = await auth.issueResetCode(alice);
  const { code: current } = await auth.issueResetCode(alice);
  await assert.rejects(auth.resetPassword(stale, 'whatever-pass'), /invalid or has expired/);

  await pool.query(`UPDATE password_resets SET expires_at = now() - interval '1 minute'`);
  await assert.rejects(auth.resetPassword(current, 'whatever-pass'), /invalid or has expired/);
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

test('hotp matches the RFC 4226 test vectors', async () => {
  const { hotp } = await import('../src/services/totp.js');
  const key = Buffer.from('12345678901234567890');
  assert.equal(hotp(key, 0), '755224');
  assert.equal(hotp(key, 1), '287082');
  assert.equal(hotp(key, 5), '254676');
  assert.equal(hotp(key, 9), '520489');
});

test('totp verify accepts neighbouring windows and rejects junk', async () => {
  const { generateSecret, totp, verifyTotp } = await import('../src/services/totp.js');
  const secret = generateSecret();
  const now = Date.now();
  assert.equal(verifyTotp(secret, totp(secret, now), now), true);
  assert.equal(verifyTotp(secret, totp(secret, now - 30000), now), true, 'previous window');
  assert.equal(verifyTotp(secret, totp(secret, now + 90000), now), false, 'too far ahead');
  assert.equal(verifyTotp(secret, '12345', now), false, 'wrong shape');
  assert.equal(verifyTotp(secret, 'abcdef', now), false);
});

test('2fa lifecycle: setup, enable with a real code, disable needs a code', async () => {
  const { totp } = await import('../src/services/totp.js');
  const u = await createUser(pool, 'totp_user', '0.00');

  const { secret, otpauth } = await auth.setupTotp(u);
  assert.match(otpauth, /^otpauth:\/\/totp\//);
  await assert.rejects(auth.enableTotp(u, '000000'), /didn.t match/);

  await auth.enableTotp(u, totp(secret));
  await assert.rejects(auth.setupTotp(u), /already enabled/);

  await assert.rejects(auth.disableTotp(u, '000000'), /didn.t match/);
  await auth.disableTotp(u, totp(secret));
  const { rows } = await pool.query(`SELECT totp_secret, totp_enabled FROM users WHERE id = $1`, [u]);
  assert.equal(rows[0].totp_enabled, false);
  assert.equal(rows[0].totp_secret, null);
});

test('player notes: save, overwrite, and clear', async () => {
  const notes = await import('../src/services/notes.js');
  const owner = await createUser(pool, 'note_owner', '0.00');
  const subject = await createUser(pool, 'note_subject', '0.00');

  await notes.saveNote(owner, subject, '  bluffs rivers  ');
  assert.deepEqual(await notes.getNotes(owner), { [subject]: 'bluffs rivers' });

  await notes.saveNote(owner, subject, 'tight preflop');
  assert.deepEqual(await notes.getNotes(owner), { [subject]: 'tight preflop' });
  assert.deepEqual(await notes.getNotes(subject), {}, 'notes are private to their owner');

  await notes.saveNote(owner, subject, '   ');
  assert.deepEqual(await notes.getNotes(owner), {});
});
