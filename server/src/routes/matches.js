// GET  /api/matches
// GET  /api/matches/:id               the scoreboard
// GET  /api/matches/:id/balls?since=  every bowled ball after seq `since`
// POST /api/matches/:id/ask           { question } -> { answer }, no login (see ai/ask.js)
// POST /api/matches/:id/simulate      admin only: { action: "bowl" } or { action: "speed", msPerBall }
//
// Only the `balls` table is read here, never planned_balls.

import express from 'express';
import { pool } from '../db/pool.js';
import { requireAuth, requireAdmin } from '../auth/middleware.js';
import * as store from '../simulator/store.js';
import { toPublicBall } from '../matches/ballJson.js';
import { loadMatchViewFromDb } from '../matches/view.js';
import { parseSince } from '../matches/since.js';
import { templateLine } from '../ai/commentary.js';
import { answerQuestion, loopData } from '../ai/ask.js';
import { RateLimiter } from '../chat/rateLimit.js';

export const MAX_QUESTION_LENGTH = 300;

// simulators: { matchId: Simulator } for the matches this server may bowl (from index.js).
// viewCacheMs: reuse a scoreboard built from the database for this long (default 1 second).
// commentary: { matchId: CommentaryService } on this server (lines for bowled balls only).
// ai: the AI client for "Ask the match" (null: keywords only).
export function matchesRouter({ simulators = {}, viewCacheMs = 1000, commentary = {}, ai = null } = {}) {
  const router = express.Router();
  const askLimit = new RateLimiter({ limit: 20, windowMs: 60_000 });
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
    // The commentary of the recent (bowled) balls; newer lines come over the WebSocket.
    const service = simulators[req.params.id]?.canServe() ? commentary[req.params.id] : null;
    const lines = view.recentBalls.map((b) => ({
      seq: b.seq,
      ...(service ? service.lineFor(b) : { text: templateLine(b), source: 'template' }),
    }));
    res.json({ ...view, commentary: lines });
  });

  router.get('/:id/balls', async (req, res) => {
    // Missing means 0: every stored ball.
    const since = req.query.since === undefined ? 0 : parseSince(req.query.since);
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

  router.post('/:id/ask', async (req, res) => {
    const limit = askLimit.hit(`ip:${req.ip}`);
    if (!limit.ok) {
      res.set('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
      return res.status(429).json({ error: 'Slow down: at most 20 questions a minute' });
    }
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > MAX_QUESTION_LENGTH) {
      return res.status(400).json({ error: `question must be 1 to ${MAX_QUESTION_LENGTH} characters` });
    }
    const view = await getView(req.params.id);
    if (!view) return res.status(404).json({ error: 'Match not found' });

    // Only bowled balls of the current loop: the view never contains planned balls.
    const data = loopData(view.loopBalls, view.previousResult, view.match.oversPerInnings);
    const result = await answerQuestion({ ai, question, data });
    res.json(result);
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
