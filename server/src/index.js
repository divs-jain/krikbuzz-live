// Server entry point: prepare the database, then start listening.

import http from 'node:http';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { createApp } from './app.js';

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
