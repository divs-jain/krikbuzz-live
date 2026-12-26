// All the SQL for balls, plans and the simulator lease. No game logic here.
// Every function takes `db` (the pool, or a stand-in in tests) as its first argument.

// The columns shared by planned_balls and balls, with their types.
// The types are written out in the INSERT ... SELECT below, which needs them.
const COLUMNS = [
  ['match_id', 'text'], ['run_no', 'integer'], ['innings', 'smallint'], ['ball_index', 'integer'],
  ['over_no', 'integer'], ['ball_in_over', 'integer'], ['batting_team', 'text'],
  ['bowling_team', 'text'], ['bowler', 'text'], ['striker', 'text'], ['non_striker', 'text'],
  ['runs_bat', 'integer'], ['extra_type', 'text'], ['extra_runs', 'integer'],
  ['is_wicket', 'boolean'], ['wicket_kind', 'text'], ['player_out', 'text'],
  ['free_hit', 'boolean'], ['score_runs', 'integer'], ['score_wickets', 'integer'],
  ['score_legal_balls', 'integer'], ['target', 'integer'],
];
const COLUMN_NAMES = COLUMNS.map(([name]) => name).join(', ');

function values(row) {
  return COLUMNS.map(([name]) => row[name]);
}

// ── Matches ────────────────────────────────────────────────────────────────

export async function loadMatch(db, matchId) {
  const result = await db.query('SELECT * FROM matches WHERE id = $1', [matchId]);
  return result.rows[0] ?? null;
}

export async function loadMatches(db) {
  const result = await db.query('SELECT * FROM matches ORDER BY id');
  return result.rows;
}

// ── Lease: which server runs the simulator ─────────────────────────────────

// Takes the lease if nobody has it, if we already have it, or if the owner has not
// renewed it for timeoutMs (no ball saved). Uses the database clock, so the servers'
// own clocks don't matter. When the owner changes, any handover request is cleared.
// Returns { dbNow } (the database's time) if we hold the lease now, otherwise null.
export async function acquireLease(db, matchId, owner, timeoutMs) {
  const result = await db.query(
    `INSERT INTO simulator_leases (match_id, owner, renewed_at)
     VALUES ($1, $2, now())
     ON CONFLICT (match_id) DO UPDATE
       SET owner = EXCLUDED.owner,
           renewed_at = now(),
           handover_to = CASE WHEN simulator_leases.owner = EXCLUDED.owner
                              THEN simulator_leases.handover_to END,
           handover_requested_at = CASE WHEN simulator_leases.owner = EXCLUDED.owner
                                        THEN simulator_leases.handover_requested_at END
       WHERE simulator_leases.owner = EXCLUDED.owner
          OR simulator_leases.renewed_at < now() - make_interval(secs => $3)
     RETURNING now() AS db_now`,
    [matchId, owner, timeoutMs / 1000]
  );
  return result.rows[0] ? { dbNow: result.rows[0].db_now } : null;
}

// A newly started server asks the current leader to hand over. Only one request can wait at
// a time; a request older than freshMs can be replaced. Returns true if our request is stored.
export async function requestHandover(db, matchId, requester, freshMs) {
  const result = await db.query(
    `UPDATE simulator_leases
     SET handover_to = $2, handover_requested_at = now()
     WHERE match_id = $1 AND owner <> $2
       AND (handover_to IS NULL OR handover_requested_at < now() - make_interval(secs => $3))
     RETURNING 1`,
    [matchId, requester, freshMs / 1000]
  );
  return result.rows.length === 1;
}

// The leader gives the lease to the server that asked. Returns true if it was handed over.
export async function transferLease(db, matchId, owner, to) {
  const result = await db.query(
    `UPDATE simulator_leases
     SET owner = $3, renewed_at = now(), handover_to = NULL, handover_requested_at = NULL
     WHERE match_id = $1 AND owner = $2 AND handover_to = $3
     RETURNING 1`,
    [matchId, owner, to]
  );
  return result.rows.length === 1;
}

// Marks the lease as expired, so another server can take it at once.
export async function releaseLease(db, matchId, owner) {
  await db.query(
    `UPDATE simulator_leases SET renewed_at = '-infinity' WHERE match_id = $1 AND owner = $2`,
    [matchId, owner]
  );
}

export async function loadLease(db, matchId) {
  const result = await db.query('SELECT * FROM simulator_leases WHERE match_id = $1', [matchId]);
  return result.rows[0] ?? null;
}

// ── Saving ─────────────────────────────────────────────────────────────────

// Saves one planned ball as bowled, in ONE statement:
//   1. renew the lease, but only if we still own it;
//   2. insert the ball, but only if step 1 renewed a row, and only if it isn't saved yet;
//   3. report any fresh handover request (younger than freshMs).
// Returns { leased, saved, handoverTo }:
//   leased: false  -> we no longer own the lease (nothing was inserted)
//   saved: null    -> we own the lease, but the ball was already saved (not a new ball)
//   saved: { seq, bowled_at } -> the new ball
export async function saveBall(db, matchId, owner, row, freshMs) {
  const params = COLUMNS.map(([, type], i) => `$${i + 4}::${type}`).join(', ');
  const result = await db.query(
    `WITH lease AS (
       UPDATE simulator_leases SET renewed_at = now()
       WHERE match_id = $1 AND owner = $2
       RETURNING CASE WHEN handover_requested_at > now() - make_interval(secs => $3)
                      THEN handover_to END AS handover_to
     ),
     inserted AS (
       INSERT INTO balls (${COLUMN_NAMES})
       SELECT ${params} FROM lease
       ON CONFLICT (match_id, run_no, innings, ball_index) DO NOTHING
       RETURNING seq, bowled_at
     )
     SELECT inserted.seq, inserted.bowled_at, lease.handover_to
     FROM lease LEFT JOIN inserted ON true`,
    [matchId, owner, freshMs / 1000, ...values(row)]
  );
  const r = result.rows[0];
  if (!r) return { leased: false, saved: null, handoverTo: null };
  return {
    leased: true,
    saved: r.seq === null ? null : { seq: r.seq, bowled_at: r.bowled_at },
    handoverTo: r.handover_to,
  };
}

// Saves a whole planned innings. Returns how many rows were new.
export async function insertPlan(db, rows) {
  const placeholders = rows
    .map((_, r) => `(${COLUMNS.map((__, c) => `$${r * COLUMNS.length + c + 1}`).join(', ')})`)
    .join(', ');
  const result = await db.query(
    `INSERT INTO planned_balls (${COLUMN_NAMES}) VALUES ${placeholders}
     ON CONFLICT (match_id, run_no, innings, ball_index) DO NOTHING`,
    rows.flatMap(values)
  );
  return result.rowCount;
}

// Deletes balls and plans of loops before firstRunToKeep.
export async function deleteOldRuns(db, matchId, firstRunToKeep) {
  await db.query('DELETE FROM planned_balls WHERE match_id = $1 AND run_no < $2', [matchId, firstRunToKeep]);
  await db.query('DELETE FROM balls WHERE match_id = $1 AND run_no < $2', [matchId, firstRunToKeep]);
  await db.query('DELETE FROM planned_commentary WHERE match_id = $1 AND run_no < $2', [matchId, firstRunToKeep]);
  await db.query('DELETE FROM commentary_requests WHERE match_id = $1 AND run_no < $2', [matchId, firstRunToKeep]);
}

// ── Reading ────────────────────────────────────────────────────────────────

export async function loadLastBall(db, matchId) {
  const result = await db.query(
    'SELECT * FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1',
    [matchId]
  );
  return result.rows[0] ?? null;
}

export async function loadRunBalls(db, matchId, runNo) {
  const result = await db.query(
    'SELECT * FROM balls WHERE match_id = $1 AND run_no = $2 ORDER BY seq',
    [matchId, runNo]
  );
  return result.rows;
}

export async function loadBallsSince(db, matchId, since) {
  const result = await db.query(
    'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq',
    [matchId, since]
  );
  return result.rows;
}

export async function loadOldestSeq(db, matchId) {
  const result = await db.query('SELECT min(seq) AS oldest FROM balls WHERE match_id = $1', [matchId]);
  return result.rows[0].oldest; // null when there are no balls
}

// The last ball of each innings of one loop (for its result).
export async function loadInningsEnds(db, matchId, runNo) {
  const result = await db.query(
    `SELECT DISTINCT ON (innings) * FROM balls
     WHERE match_id = $1 AND run_no = $2
     ORDER BY innings, seq DESC`,
    [matchId, runNo]
  );
  return result.rows;
}

// SIMULATOR ONLY. Planned balls after a position, in bowling order.
// The (a, b, c) > (x, y, z) comparison checks the columns in order, like std::tuple's <.
export async function loadUpcoming(db, matchId, after) {
  const position = after ? [after.run_no, after.innings, after.ball_index] : [0, 0, 0];
  const result = await db.query(
    `SELECT * FROM planned_balls
     WHERE match_id = $1 AND (run_no, innings, ball_index) > ($2, $3, $4)
     ORDER BY run_no, innings, ball_index`,
    [matchId, ...position]
  );
  return result.rows;
}

// SIMULATOR ONLY. The last planned ball, to know which innings to plan next.
export async function loadLastPlanned(db, matchId) {
  const result = await db.query(
    `SELECT * FROM planned_balls WHERE match_id = $1
     ORDER BY run_no DESC, innings DESC, ball_index DESC LIMIT 1`,
    [matchId]
  );
  return result.rows[0] ?? null;
}
