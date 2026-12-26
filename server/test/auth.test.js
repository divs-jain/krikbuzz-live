// Tests for signup, login, tokens and roles. Runs on the local krikbuzz_test database only.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { startServer, resetUsers, request, pool } from './helpers.js';
import { failedLogins } from '../src/routes/auth.js';

let baseUrl;
let stop;

before(async () => {
  ({ baseUrl, stop } = await startServer());
});
after(async () => {
  await stop();
});
beforeEach(async () => {
  await resetUsers();
  failedLogins.events.clear();
});

const fan = { email: 'fan@example.com', password: 'password123', name: 'Fan One' };

function signup(body) {
  return request(baseUrl, 'POST', '/api/auth/signup', { body });
}
function login(body) {
  return request(baseUrl, 'POST', '/api/auth/login', { body });
}

// ── Signup ─────────────────────────────────────────────────────────────────

test('signup returns 201 with token and user, never the password hash', async () => {
  const res = await signup(fan);
  assert.equal(res.status, 201);
  assert.equal(typeof res.body.token, 'string');
  assert.deepEqual(Object.keys(res.body).sort(), ['token', 'user']);
  assert.deepEqual(res.body.user, { id: 1, email: 'fan@example.com', name: 'Fan One', role: 'fan' });
  assert.equal(typeof res.body.user.id, 'number'); // INTEGER id comes back as a JSON number
});

test('signup with role "admin" still creates a fan', async () => {
  const res = await signup({ ...fan, role: 'admin' });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.role, 'fan');

  const row = await pool.query('SELECT role FROM users WHERE email = $1', [fan.email]);
  assert.equal(row.rows[0].role, 'fan');
});

test('email is stored lowercase and login ignores letter case', async () => {
  const res = await signup({ ...fan, email: '  Fan@Example.COM ' });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.email, 'fan@example.com');

  const loginRes = await login({ email: 'FAN@example.com', password: fan.password });
  assert.equal(loginRes.status, 200);
});

test('duplicate email returns 409, also with different letter case', async () => {
  await signup(fan);
  const same = await signup(fan);
  assert.equal(same.status, 409);
  assert.deepEqual(same.body, { error: 'This email is already registered' });

  const upper = await signup({ ...fan, email: 'FAN@EXAMPLE.COM' });
  assert.equal(upper.status, 409);
});

test('signups with the same email at the same moment: one 201, the rest 409', async () => {
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => signup(fan)));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409]);

  const count = await pool.query('SELECT count(*)::int AS n FROM users');
  assert.equal(count.rows[0].n, 1);
});

test('signup rejects bad input with 400 and a clear message', async () => {
  const cases = [
    [{ ...fan, email: 'not-an-email' }, 'Enter a valid email'],
    [{ ...fan, email: undefined }, 'Enter a valid email'],
    [{ ...fan, email: 42 }, 'Enter a valid email'],
    [{ ...fan, password: 'short' }, 'Password must be 8–128 characters'],
    [{ ...fan, password: 'x'.repeat(129) }, 'Password must be 8–128 characters'],
    [{ ...fan, name: '   ' }, 'Name must be 1–50 characters'],
    [{ ...fan, name: 'x'.repeat(51) }, 'Name must be 1–50 characters'],
    [{}, 'Enter a valid email'],
  ];
  for (const [body, message] of cases) {
    const res = await signup(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(res.body, { error: message });
  }
});

test('invalid JSON returns 400 as JSON', async () => {
  const res = await request(baseUrl, 'POST', '/api/auth/signup', { rawBody: '{"email": ' });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: 'Request body must be valid JSON' });
});

test('password is stored as salt:hash, not as plain text', async () => {
  await signup(fan);
  const row = await pool.query('SELECT password_hash FROM users WHERE email = $1', [fan.email]);
  const stored = row.rows[0].password_hash;
  assert.match(stored, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.ok(!stored.includes(fan.password));
});

// ── Login ──────────────────────────────────────────────────────────────────

test('login returns 200 with token and user', async () => {
  await signup(fan);
  const res = await login({ email: fan.email, password: fan.password });
  assert.equal(res.status, 200);
  assert.equal(typeof res.body.token, 'string');
  assert.deepEqual(res.body.user, { id: 1, email: fan.email, name: fan.name, role: 'fan' });
});

test('wrong password and unknown email both return 401 with the same message', async () => {
  await signup(fan);
  const wrong = await login({ email: fan.email, password: 'wrong-password' });
  const unknown = await login({ email: 'nobody@example.com', password: fan.password });

  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(wrong.body, { error: 'Email or password is wrong' });
  assert.deepEqual(unknown.body, wrong.body);
});

test('login rejects bad input with 400', async () => {
  assert.equal((await login({ email: 'bad', password: 'x' })).status, 400);
  assert.deepEqual((await login({ email: fan.email })).body, { error: 'Enter your password' });
});

// ── Tokens: GET /api/auth/me ───────────────────────────────────────────────

test('/me: no token 401, bad tokens 401, good token 200', async () => {
  const { body } = await signup(fan);

  const none = await request(baseUrl, 'GET', '/api/auth/me');
  assert.equal(none.status, 401);
  assert.deepEqual(none.body, { error: 'Login required' });

  const wrongScheme = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Basic ${body.token}` },
  });
  assert.equal(wrongScheme.status, 401);

  const expired = jwt.sign({ sub: '1', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_SECRET);
  const otherSecret = jwt.sign({ sub: '1' }, 'a-completely-different-secret-value-123');
  for (const token of ['garbage', expired, otherSecret]) {
    const res = await request(baseUrl, 'GET', '/api/auth/me', { token });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'Session expired, please log in again' });
  }

  const ok = await request(baseUrl, 'GET', '/api/auth/me', { token: body.token });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { user: body.user });
});

test('/me: token of a deleted user returns 401', async () => {
  const { body } = await signup(fan);
  await pool.query('DELETE FROM users');
  const res = await request(baseUrl, 'GET', '/api/auth/me', { token: body.token });
  assert.equal(res.status, 401);
});

// ── Roles: POST /api/matches/demo/simulate (admin only) ────────────────────
// These need YOUR requireAdmin in src/auth/middleware.js.

test('simulate: no token gets 401', async () => {
  const res = await request(baseUrl, 'POST', '/api/matches/demo/simulate');
  assert.equal(res.status, 401);
});

test('simulate: a fan gets 403 "Admins only"', async () => {
  const { body } = await signup(fan);
  const res = await request(baseUrl, 'POST', '/api/matches/demo/simulate', { token: body.token });
  assert.equal(res.status, 403);
  assert.deepEqual(res.body, { error: 'Admins only' });
});

test('simulate: a fan sending role "admin" in the body still gets 403', async () => {
  const { body } = await signup(fan);
  const res = await request(baseUrl, 'POST', '/api/matches/demo/simulate', {
    token: body.token,
    body: { role: 'admin' },
  });
  assert.equal(res.status, 403);
});

test('simulate: an admin gets past the guard', async () => {
  const { body } = await signup(fan);
  await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [body.user.id]);
  const res = await request(baseUrl, 'POST', '/api/matches/demo/simulate', {
    token: body.token,
    body: { action: 'bowl' },
  });
  // This test server has no simulator, so the admin passes the guard and gets 503.
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: 'Simulator is not running on this server' });
});

test('simulate: removing admin role works at once, with the same token', async () => {
  const { body } = await signup(fan);
  await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [body.user.id]);
  await pool.query("UPDATE users SET role = 'fan' WHERE id = $1", [body.user.id]);
  const res = await request(baseUrl, 'POST', '/api/matches/demo/simulate', { token: body.token });
  assert.equal(res.status, 403);
});

// ── Admin seed script ──────────────────────────────────────────────────────

const run = promisify(execFile);
function seedAdmin(env) {
  return run(process.execPath, ['src/scripts/seed-admin.js'], { env: { ...process.env, ...env } });
}

test('seed script creates an admin, and a second run updates instead of duplicating', async () => {
  await seedAdmin({ ADMIN_EMAIL: 'Boss@Example.com', ADMIN_PASSWORD: 'first-password' });
  await seedAdmin({ ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'second-password' });

  const rows = await pool.query('SELECT email, role FROM users');
  assert.deepEqual(rows.rows, [{ email: 'boss@example.com', role: 'admin' }]);

  assert.equal((await login({ email: 'boss@example.com', password: 'first-password' })).status, 401);
  const res = await login({ email: 'boss@example.com', password: 'second-password' });
  assert.equal(res.status, 200);
  assert.equal(res.body.user.role, 'admin');
});

test('seed script promotes an existing fan to admin', async () => {
  await signup(fan);
  await seedAdmin({ ADMIN_EMAIL: fan.email, ADMIN_PASSWORD: 'new-admin-password' });
  const row = await pool.query('SELECT role, name FROM users WHERE email = $1', [fan.email]);
  assert.deepEqual(row.rows[0], { role: 'admin', name: 'Fan One' });
});

test('seed script fails clearly without ADMIN_PASSWORD', async () => {
  await assert.rejects(
    seedAdmin({ ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: '' }),
    (err) => err.code === 1 && err.stderr.includes('Password must be 8–128 characters')
  );
});

test('failed logins: 5 per email and IP, then 429 even with the right password', async () => {
  await signup(fan);
  const ip = (n) => ({ 'X-Forwarded-For': `10.0.0.${n}` });
  const tryLogin = (password, n = 1, email = fan.email) =>
    request(baseUrl, 'POST', '/api/auth/login', { body: { email, password }, extraHeaders: ip(n) });
  for (let i = 0; i < 5; i++) assert.equal((await tryLogin('wrong-password')).status, 401);
  const blocked = await tryLogin(fan.password);
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /Too many failed logins/);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  assert.equal((await tryLogin(fan.password, 2)).status, 200); // another IP, same email
  assert.equal((await tryLogin('wrong-password', 1, 'other@example.com')).status, 401); // another email
  failedLogins.events.clear();
});

test('a successful login clears the failed count', async () => {
  await signup(fan);
  const tryLogin = (password) =>
    request(baseUrl, 'POST', '/api/auth/login', { body: { email: fan.email, password }, extraHeaders: { 'X-Forwarded-For': '10.0.1.1' } });
  for (let i = 0; i < 4; i++) await tryLogin('wrong-password');
  assert.equal((await tryLogin(fan.password)).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await tryLogin('wrong-password')).status, 401);
  assert.equal((await tryLogin(fan.password)).status, 200);
  failedLogins.events.clear();
});
