// Server entry point: prepare the database, then start listening.

import http from 'node:http';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createApp } from './app.js';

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

// A plain Node HTTP server running our Express app.
// In step 4 the WebSocket server attaches to this same server.
const server = http.createServer(createApp());

server.listen(config.port, () => {
  console.log(`Krikbuzz server listening on http://localhost:${config.port}`);
});
