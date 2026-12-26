// Builds the Express app: the list of routes. It does not start listening;
// index.js does that. Keeping them apart lets tests start the app on any port.

import express from 'express';
import compression from 'compression';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';
import { predictionsRouter } from './routes/predictions.js';
import { chatRouter } from './routes/chat.js';

const clientDist = fileURLToPath(new URL('../../client/dist/', import.meta.url));

// A null character (\u0000) can't be stored in Postgres text, so it would become a 500.
// Any request with one in its address (like the match id), its query or its JSON body gets a
// 400 here, before any route runs.
function hasNullCharacter(value) {
  if (typeof value === 'string') return value.includes('\u0000');
  if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => k.includes('\u0000') || hasNullCharacter(v));
  return false;
}
function rejectNullCharacters(req, res, next) {
  let path;
  try {
    path = decodeURIComponent(req.originalUrl);
  } catch {
    return res.status(400).json({ error: 'Bad request' }); // a broken %-code in the address
  }
  if (path.includes('\u0000') || hasNullCharacter(req.body)) {
    return res.status(400).json({ error: 'Text may not contain a null character' });
  }
  next();
}

// simulators: { matchId: Simulator }, given by index.js. Tests may leave it out.
// viewCacheMs: how long a server without the simulator reuses a scoreboard (tests use 0).
// predictionTestDelayMs: tests only.
// ai: the AI client (null without GROQ_API_KEY: features use their fallbacks).
export function createApp({
  simulators = {}, viewCacheMs = 1000, predictionTestDelayMs = 0, ai = null, commentary = {},
} = {}) {
  const app = express();
  // Render's proxy is one hop in front of us: req.ip is then the fan's real IP.
  app.set('trust proxy', 1);

  app.use(compression({ threshold: 1024 })); // gzip responses bigger than 1 KB
  app.use(express.json());                    // turns JSON request bodies into req.body
  app.use('/api', rejectNullCharacters);

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/matches', matchesRouter({ simulators, viewCacheMs, commentary, ai }));
  app.use('/api/matches', predictionsRouter({ testDelayMs: predictionTestDelayMs }));
  app.use('/api/matches', chatRouter({ ai }));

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

  // Error handler: Express sends any thrown error here (it has 4 parameters, which is how
  // Express knows it handles errors). Every error becomes a JSON response.
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body must be valid JSON' });
    }
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: 'Bad request' }); // e.g. body too large
    }
    if (err.code === '22021' || err.code === '22P05') {
      return res.status(400).json({ error: 'Bad request' }); // Postgres: a character it can't store
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong' });
  });

  return app;
}
