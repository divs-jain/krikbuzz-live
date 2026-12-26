// GET  /api/matches
// GET  /api/matches/:id               the scoreboard
// GET  /api/matches/:id/balls?since=  every bowled ball after seq `since`
// POST /api/matches/:id/simulate      admin only: { action: "bowl" } or { action: "speed", msPerBall }
//
// Only the `balls` table is read here, never planned_balls.

import express from 'express';
import { pool } from '../db/pool.js';
import { requireAuth, requireAdmin } from '../auth/middleware.js';
import * as store from '../simulator/store.js';
import { toPublicBall } from '../matches/ballJson.js';
import { loadMatchViewFromDb } from '../matches/view.js';

const MAX_SEQ = 2147483647; // the largest INTEGER

// "since" must be a whole number, 0 or more. Missing means 0. Returns null if invalid.
function parseSince(value) {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n <= MAX_SEQ ? n : null;
}

// simulators: { matchId: Simulator } for the matches this server may bowl (from index.js).
// viewCacheMs: reuse a scoreboard built from the database for this long (default 1 second).
export function matchesRouter({ simulators = {}, viewCacheMs = 1000 } = {}) {
  const router = express.Router();
  const viewCache = new Map(); // matchId -> { time, view }

  // The scoreboard. The simulator leader answers from memory; any other server reads the
  // database at most once a second per match, however many fans ask.
  async function getView(matchId) {
    const sim = simulators[matchId];
    if (sim?.canServe()) return sim.getView();

    const cached = viewCache.get(matchId);
    if (cached && Date.now() - cached.time < viewCacheMs) return cached.view;

    const match = await store.loadMatch(pool, matchId);
    if (!match) return null;
    const view = await loadMatchViewFromDb(pool, match);
    viewCache.set(matchId, { time: Date.now(), view });
    return view;
  }

  router.get('/', async (req, res) => {
    const matches = [];
    for (const match of await store.loadMatches(pool)) {
      const view = await getView(match.id);
      matches.push({ ...view.match, status: 'live', runNo: view.live?.runNo ?? null, lastSeq: view.lastSeq });
    }
    res.json({ matches });
  });

  router.get('/:id', async (req, res) => {
    const view = await getView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Match not found' });
    res.json(view);
  });

  router.get('/:id/balls', async (req, res) => {
    const since = parseSince(req.query.since);
    if (since === null) {
      return res.status(400).json({ error: 'since must be a whole number, 0 or more' });
    }

    const sim = simulators[req.params.id];
    const fromMemory = sim?.canServe() ? sim.getBallsSince(since) : null;
    if (fromMemory) return res.json(fromMemory);

    const match = await store.loadMatch(pool, req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    const rows = await store.loadBallsSince(pool, match.id, since);
    const oldestSeq = await store.loadOldestSeq(pool, match.id);
    res.json({ balls: rows.map(toPublicBall), oldestSeq });
  });

  router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
    const sim = simulators[req.params.id];
    if (!sim && !(await store.loadMatch(pool, req.params.id))) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const { action, msPerBall } = req.body ?? {};
    if (action !== 'bowl' && action !== 'speed') {
      return res.status(400).json({ error: 'action must be "bowl" or "speed"' });
    }
    if (action === 'speed' && (!Number.isInteger(msPerBall) || msPerBall < 500 || msPerBall > 2500)) {
      return res.status(400).json({ error: 'msPerBall must be a whole number from 500 to 2500' });
    }
    if (!sim?.isLeader) {
      return res.status(503).json({ error: 'Simulator is not running on this server' });
    }

    if (action === 'speed') return res.json(sim.setSpeed(msPerBall));

    const ball = await sim.bowlNow(); // waits its turn behind the timer's ball
    if (!ball) return res.status(503).json({ error: 'Could not bowl right now, try again' });
    res.json({ ball });
  });

  return router;
}
