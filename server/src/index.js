// Server entry point: prepare the database, start listening, start the simulator and the
// WebSocket hub.

import http from 'node:http';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createApp } from './app.js';
import { Simulator } from './simulator/simulator.js';
import { MatchHub } from './realtime/hub.js';
import { attachWebSocket } from './realtime/wsServer.js';

// Tokens signed with a short or missing secret are easy to fake, so refuse to start.
if (config.jwtSecret.length < 32) {
  console.error('JWT_SECRET must be set and at least 32 characters long.');
  process.exit(1);
}

try {
  await runMigrations();
} catch (err) {
  console.error('Could not prepare the database:', err.message);
  process.exit(1);
}

const simulator = new Simulator({ db: pool, matchId: 'demo' });
const hub = new MatchHub({ db: pool, matchId: 'demo', simulator });
await hub.init();
hub.start();

// A plain Node HTTP server running our Express app. The WebSocket server uses the same
// server and port: /ws requests are handed to it.
const server = http.createServer(createApp({ simulators: { demo: simulator } }));
const realtime = attachWebSocket(server, { hubs: { demo: hub } });

server.listen(config.port, () => {
  console.log(`Krikbuzz server listening on http://localhost:${config.port}`);
  simulator.start(); // waits for the lead, then bowls forever
});

// Render sends SIGTERM before stopping a server (for example during a deploy); Ctrl+C sends SIGINT.
// Releasing the lead lets the new server take over within about a second.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);
  await simulator.stop(); // hand back the lead first, so the next server bowls on time
  await realtime.close(); // fans get code 1012 and reconnect to the new server
  hub.stop();
  server.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
