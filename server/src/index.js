// Server entry point: prepare the database, start listening, start the simulator and the
// WebSocket hub.

import http from 'node:http';
import { config } from './config.js';
import { pool, simulatorPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createApp } from './app.js';
import { Simulator } from './simulator/simulator.js';
import { MatchHub } from './realtime/hub.js';
import { attachWebSocket } from './realtime/wsServer.js';
import { PredictionScorer } from './predictions/scorer.js';
import { ChatBus } from './realtime/chatBus.js';
import { AiBudget } from './ai/budget.js';
import { GroqClient } from './ai/groq.js';
import { CommentaryService } from './ai/commentary.js';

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

// The AI client, or null without a key (then every AI feature uses its fallback).
const budget = new AiBudget({ db: pool });
const ai = config.groqApiKey ? new GroqClient({ apiKey: config.groqApiKey, budget }) : null;
if (!ai) console.log('GROQ_API_KEY not set: AI features use their fallbacks');

const simulator = new Simulator({ db: simulatorPool, matchId: 'demo' });
new PredictionScorer({ db: pool, simulator }); // scores predictions while this server leads
// Writes AI commentary in the background while this server leads and fans are connected.
const commentary = new CommentaryService({ db: pool, ai, simulator, budget });
const hub = new MatchHub({ db: pool, matchId: 'demo', simulator, commentary });
await hub.init();
hub.start();

// A plain Node HTTP server running our Express app. The WebSocket server uses the same
// server and port: /ws requests are handed to it.
const server = http.createServer(createApp({ simulators: { demo: simulator }, ai, commentary: { demo: commentary } }));
const realtime = attachWebSocket(server, { hubs: { demo: hub } });
const chatBus = new ChatBus({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
  db: pool,
  hubs: { demo: hub },
});
await chatBus.start();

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
  await chatBus.stop();
  hub.stop();
  server.close();
  await Promise.all([pool.end(), simulatorPool.end()]);
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
