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
const { pool, simulatorPool } = await import('../src/db/pool.js');
const { runMigrations } = await import('../src/db/migrate.js');
const { createApp } = await import('../src/app.js');
const { attachWebSocket } = await import('../src/realtime/wsServer.js');

export { pool, simulatorPool };

// Build the tables before any test runs, so every test file also works on a new, empty
// database (a test may empty a table before it starts a server).
await runMigrations();

// Starts the app on a free port. Returns the base URL and a stop function.
// options go to createApp (for example { simulators }). With options.hubs, the WebSocket
// server is attached too (options.ws: its settings, for example { pingMs }).
export async function startServer(options = {}) {
  await runMigrations();
  const server = http.createServer(createApp(options));
  const realtime = options.hubs
    ? attachWebSocket(server, { hubs: options.hubs, log: quietLog, ...options.ws })
    : null;
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;
  const wsUrl = `ws://localhost:${port}/ws`;

  // keepPool: true when another test server still uses the shared pool.
  async function stop({ keepPool = false } = {}) {
    if (realtime) await realtime.close();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    if (!keepPool) await Promise.all([pool.end(), simulatorPool.end()]);
  }
  return { baseUrl, wsUrl, realtime, stop };
}

// Deletes all users and restarts their ids at 1.
export async function resetUsers() {
  await pool.query('TRUNCATE users RESTART IDENTITY CASCADE');
}

// Deletes all balls, plans and leases, and restarts seq at 1 (test database only).
export async function resetMatchData() {
  await pool.query(
    'TRUNCATE balls, planned_balls, simulator_leases, predictions, prediction_totals, ' +
      'commentary_requests, planned_commentary, ai_usage RESTART IDENTITY'
  );
}

// A logger that prints nothing, so simulator messages don't clutter test output.
export const quietLog = { info() {}, error() {} };

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Sends a request and returns { status, body, headers }. body is the parsed JSON.
// extraHeaders: for example { 'X-Forwarded-For': '10.0.0.1' } to act as another IP.
export async function request(baseUrl, method, path, { body, token, rawBody, extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: Object.fromEntries(res.headers) };
}
