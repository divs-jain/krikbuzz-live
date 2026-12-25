// Shared test setup. Every test that touches the database imports this file first.

import http from 'node:http';

// ── Safety guard: tests empty tables, so they may only ever run on a local *_test database.
const dbUrl = new URL(process.env.DATABASE_URL || 'missing://');
const dbName = dbUrl.pathname.slice(1);
const localHosts = ['localhost', '127.0.0.1', '[::1]'];
if (!localHosts.includes(dbUrl.hostname) || !dbName.endsWith('_test')) {
  throw new Error(
    `Refusing to run tests: DATABASE_URL must point to a local database whose name ends in "_test" ` +
    `(got host "${dbUrl.hostname}", database "${dbName}"). Run tests with "npm test".`
  );
}

// Imported only after the guard passed.
const { pool } = await import('../src/db/pool.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/app.js');

export { pool };

// Starts the app on a free port. Returns the base URL and a stop function.
export async function startServer() {
  await runMigrations();
  const server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  const baseUrl = `http://localhost:${server.address().port}`;

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
  return { baseUrl, stop };
}

// Deletes all users and restarts their ids at 1.
export async function resetUsers() {
  await pool.query('TRUNCATE users RESTART IDENTITY CASCADE');
}

// Sends a request and returns { status, body }. body is the parsed JSON.
export async function request(baseUrl, method, path, { body, token, rawBody } = {}) {
  const headers = {};
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
