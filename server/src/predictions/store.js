// Database code for predictions and the leaderboard.
// Reads only `balls` and the prediction tables, never planned_balls.

import { BUCKETS, pointsFor, allowedTarget } from '../../../shared/predictions.js';
import { toPublicBall } from '../matches/ballJson.js';

export class PredictionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function publicPrediction(row) {
  return {
    runNo: row.run_no,
    innings: row.innings,
    over: row.over_no,
    bucket: row.bucket,
    status: row.status,
    overRuns: row.over_runs,
    points: row.points,
  };
}

// Places a prediction, safely against the over's first ball arriving at the same moment.
//
// The ball is saved in one statement that also updates the lease row (simulator_leases).
// Here we lock that same row with FOR SHARE first, so the database puts the two in order:
//   - a ball being saved right now makes us wait; our next statement then sees it: 409
//   - if we lock first, the ball waits (a few ms) until we commit: the prediction was first
// testDelayMs: tests only, a pause while holding the lock.
export async function placePrediction(pool, { match, userId, innings, over, bucket, testDelayMs = 0 }) {
  const client = await pool.connect();
  // A checked-out connection can be closed by the database (for example by the idle timeout
  // below). Without this listener that 'error' event would crash the whole server.
  let connectionError = null;
  const onError = (err) => {
    connectionError = err;
  };
  client.on('error', onError);
  try {
    await client.query(
      `BEGIN;
       SET LOCAL lock_timeout = '1s';
       SET LOCAL idle_in_transaction_session_timeout = '1s';`
    );
    await client.query('SELECT 1 FROM simulator_leases WHERE match_id = $1 FOR SHARE', [match.id]);
    // A new statement, so it sees a ball that was committed while we waited for the lock.
    const last = await client.query(
      'SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
      [match.id]
    );
    const lastBall = last.rows[0] ? toPublicBall(last.rows[0]) : null;
    const target = allowedTarget(lastBall, innings, over, match.overs_per_innings);
    if (target.error) {
      await client.query('ROLLBACK');
      throw new PredictionError(409, target.error);
    }
    if (testDelayMs) await new Promise((resolve) => setTimeout(resolve, testDelayMs));

    const inserted = await client.query(
      `INSERT INTO predictions (user_id, match_id, run_no, innings, over_no, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, match_id, run_no, innings, over_no) DO NOTHING
       RETURNING *`,
      [userId, match.id, target.runNo, innings, over, bucket]
    );
    await client.query('COMMIT');
    if (inserted.rows.length === 0) {
      throw new PredictionError(409, 'You already predicted this over');
    }
    return publicPrediction(inserted.rows[0]);
  } catch (err) {
    if (err instanceof PredictionError) throw err;
    connectionError ??= err;
    await client.query('ROLLBACK').catch(() => {});
    throw new PredictionError(503, 'Could not save your prediction, please try again');
  } finally {
    client.off('error', onError);
    // A broken connection is thrown away (release(true)), not given back to the pool.
    client.release(connectionError ? true : undefined);
  }
}

// Overs that still have open predictions.
export async function loadOpenOvers(db, matchId) {
  const result = await db.query(
    `SELECT DISTINCT run_no, innings, over_no FROM predictions
     WHERE match_id = $1 AND status = 'open' ORDER BY run_no, innings, over_no`,
    [matchId]
  );
  return result.rows.map((r) => ({ runNo: r.run_no, innings: r.innings, over: r.over_no }));
}

// Scores every open prediction of one over, and adds the points to the totals, in one
// statement. "status = 'open'" makes it exactly once: running it again changes nothing.
// Returns how many predictions were scored.
export async function scoreOver(db, matchId, { runNo, innings, over }, runs) {
  const [p1, p2, p3] = BUCKETS.map((bucket) => pointsFor(bucket, runs));
  const result = await db.query(
    `WITH scored AS (
       UPDATE predictions
       SET status = 'scored', over_runs = $5, scored_at = now(),
           points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND run_no = $2 AND innings = $3 AND over_no = $4 AND status = 'open'
       RETURNING user_id, points
     ),
     totals AS (
       INSERT INTO prediction_totals (user_id, match_id, points, exact_hits, scored_count, last_scored_at)
       SELECT user_id, $1, points, (points = 10)::int, 1, now() FROM scored
       ON CONFLICT (user_id, match_id) DO UPDATE SET
         points = prediction_totals.points + excluded.points,
         exact_hits = prediction_totals.exact_hits + excluded.exact_hits,
         scored_count = prediction_totals.scored_count + 1,
         last_scored_at = excluded.last_scored_at
     )
     SELECT count(*)::int AS n FROM scored`,
    [matchId, runNo, innings, over, runs, p1, p2, p3]
  );
  return result.rows[0].n;
}

// An over that will never be bowled: its predictions get 0 points and do not count.
export async function voidOver(db, matchId, { runNo, innings, over }) {
  const result = await db.query(
    `UPDATE predictions SET status = 'void', points = 0, scored_at = now()
     WHERE match_id = $1 AND run_no = $2 AND innings = $3 AND over_no = $4 AND status = 'open'`,
    [matchId, runNo, innings, over]
  );
  return result.rowCount;
}

// Top fans. Rank by points, then by exact hits; fans equal on both share a rank.
export async function loadLeaderboard(db, matchId, limit = 20) {
  const result = await db.query(
    `SELECT t.points, t.exact_hits, t.scored_count, u.name,
            RANK() OVER (ORDER BY t.points DESC, t.exact_hits DESC)::int AS rank
     FROM prediction_totals t JOIN users u ON u.id = t.user_id
     WHERE t.match_id = $1
     ORDER BY rank, u.name, u.id
     LIMIT $2`,
    [matchId, limit]
  );
  return result.rows.map((r) => ({
    rank: r.rank, name: r.name, points: r.points, exactHits: r.exact_hits, predictions: r.scored_count,
  }));
}

// A cheap check: has the leaderboard changed since we last read it?
export async function loadLeaderboardVersion(db, matchId) {
  const result = await db.query(
    'SELECT max(last_scored_at) AS v FROM prediction_totals WHERE match_id = $1',
    [matchId]
  );
  return result.rows[0].v ? result.rows[0].v.toISOString() : null;
}

// One fan's total and rank (null if nothing scored yet).
export async function loadMyStanding(db, matchId, userId) {
  const result = await db.query(
    `SELECT me.points, me.exact_hits,
            (SELECT count(*)::int + 1 FROM prediction_totals t
             WHERE t.match_id = me.match_id
               AND (t.points > me.points OR (t.points = me.points AND t.exact_hits > me.exact_hits))) AS rank
     FROM prediction_totals me WHERE me.match_id = $1 AND me.user_id = $2`,
    [matchId, userId]
  );
  const r = result.rows[0];
  return r ? { rank: r.rank, points: r.points, exactHits: r.exact_hits } : null;
}

// One fan's latest predictions, newest over first.
export async function loadMyPredictions(db, matchId, userId, limit = 10) {
  const result = await db.query(
    `SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2
     ORDER BY run_no DESC, innings DESC, over_no DESC LIMIT $3`,
    [matchId, userId, limit]
  );
  return result.rows.map(publicPrediction);
}
