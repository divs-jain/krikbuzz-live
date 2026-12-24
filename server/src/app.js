// Builds the Express app: the list of routes. It does not start listening;
// index.js does that. Keeping them apart lets tests start the app on any port.

import express from 'express';
import compression from 'compression';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const clientDist = fileURLToPath(new URL('../../client/dist/', import.meta.url));

export function createApp() {
  const app = express();

  app.use(compression({ threshold: 1024 })); // gzip responses bigger than 1 KB
  app.use(express.json());                    // turns JSON request bodies into req.body

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // Unknown /api routes get a JSON 404, not the React page.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // In production, serve the built React files from client/dist.
  if (existsSync(clientDist)) {
    app.use(express.static(clientDist));
    // Any other GET (for example /match/demo) gets index.html; React shows the right page.
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.sendFile('index.html', { root: clientDist });
    });
  }

  return app;
}
