// POST /api/matches/:id/predictions       { innings, over, bucket }   (login)
// GET  /api/matches/:id/predictions/mine  my latest predictions, total and rank (login)
// GET  /api/matches/:id/leaderboard       top 20, plus "me" when logged in
//
// Other fans' predictions are never sent, before or after the over.

import express from 'express';
import { pool } from '../db/pool.js';
import { requireAuth, optionalAuth } from '../auth/middleware.js';
import * as simStore from '../simulator/store.js';
import * as store from '../predictions/store.js';
import { BUCKETS } from '../../../shared/predictions.js';

// testDelayMs: tests only (a pause inside the prediction transaction).
export function predictionsRouter({ testDelayMs = 0 } = {}) {
  const router = express.Router();

  // Finds the match, or answers 404.
  async function loadMatchOr404(req, res) {
    const match = await simStore.loadMatch(pool, req.params.id);
    if (!match) res.status(404).json({ error: 'Match not found' });
    return match;
  }

  router.post('/:id/predictions', requireAuth, async (req, res) => {
    const match = await loadMatchOr404(req, res);
    if (!match) return;

    const { innings, over, bucket } = req.body ?? {};
    if (innings !== 1 && innings !== 2) {
      return res.status(400).json({ error: 'innings must be 1 or 2' });
    }
    if (!Number.isInteger(over) || over < 1 || over > match.overs_per_innings) {
      return res.status(400).json({ error: `over must be a whole number from 1 to ${match.overs_per_innings}` });
    }
    if (!BUCKETS.includes(bucket)) {
      return res.status(400).json({ error: 'bucket must be "0-5", "6-10" or "11+"' });
    }

    try {
      const prediction = await store.placePrediction(pool, {
        match, userId: req.user.id, innings, over, bucket, testDelayMs,
      });
      res.status(201).json({ prediction });
    } catch (err) {
      if (!(err instanceof store.PredictionError)) throw err;
      res.status(err.status).json({ error: err.message });
    }
  });

  router.get('/:id/predictions/mine', requireAuth, async (req, res) => {
    const match = await loadMatchOr404(req, res);
    if (!match) return;
    const predictions = await store.loadMyPredictions(pool, match.id, req.user.id);
    const me = await store.loadMyStanding(pool, match.id, req.user.id);
    res.json({ predictions, me });
  });

  router.get('/:id/leaderboard', optionalAuth, async (req, res) => {
    const match = await loadMatchOr404(req, res);
    if (!match) return;
    const leaderboard = await store.loadLeaderboard(pool, match.id, 20);
    const me = req.user ? await store.loadMyStanding(pool, match.id, req.user.id) : null;
    res.json({ leaderboard, me });
  });

  return router;
}
