-- planned_balls: each innings is generated in advance and saved here.
--   PRIVATE: no route, WebSocket message or "Ask the match" function may read this table.
-- balls: the bowled balls, which are public. A ball is "bowled" when it is copied here.

CREATE TABLE planned_balls (
  id                INTEGER  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id          TEXT     NOT NULL REFERENCES matches(id),
  run_no            INTEGER  NOT NULL,                              -- which loop of the match
  innings           SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  ball_index        INTEGER  NOT NULL,                              -- 0, 1, 2 ... delivery in the innings
  over_no           INTEGER  NOT NULL,                              -- 1..5
  ball_in_over      INTEGER  NOT NULL,                              -- legal balls of this over so far (0..6)
  batting_team      TEXT     NOT NULL,
  bowling_team      TEXT     NOT NULL,
  bowler            TEXT     NOT NULL,
  striker           TEXT     NOT NULL,
  non_striker       TEXT     NOT NULL,
  runs_bat          INTEGER  NOT NULL,
  extra_type        TEXT     CHECK (extra_type IN ('wide', 'no_ball', 'bye')),
  extra_runs        INTEGER  NOT NULL,
  is_wicket         BOOLEAN  NOT NULL,
  wicket_kind       TEXT,
  player_out        TEXT,
  free_hit          BOOLEAN  NOT NULL,                              -- was this ball a free hit?
  score_runs        INTEGER  NOT NULL,                              -- score after this ball
  score_wickets     INTEGER  NOT NULL,
  score_legal_balls INTEGER  NOT NULL,
  target            INTEGER,                                       -- innings 2 only
  UNIQUE (match_id, run_no, innings, ball_index)
);

CREATE TABLE balls (
  seq               INTEGER  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,  -- JSON integer, never resets
  match_id          TEXT     NOT NULL REFERENCES matches(id),
  run_no            INTEGER  NOT NULL,
  innings           SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  ball_index        INTEGER  NOT NULL,
  over_no           INTEGER  NOT NULL,
  ball_in_over      INTEGER  NOT NULL,
  batting_team      TEXT     NOT NULL,
  bowling_team      TEXT     NOT NULL,
  bowler            TEXT     NOT NULL,
  striker           TEXT     NOT NULL,
  non_striker       TEXT     NOT NULL,
  runs_bat          INTEGER  NOT NULL,
  extra_type        TEXT     CHECK (extra_type IN ('wide', 'no_ball', 'bye')),
  extra_runs        INTEGER  NOT NULL,
  is_wicket         BOOLEAN  NOT NULL,
  wicket_kind       TEXT,
  player_out        TEXT,
  free_hit          BOOLEAN  NOT NULL,
  score_runs        INTEGER  NOT NULL,
  score_wickets     INTEGER  NOT NULL,
  score_legal_balls INTEGER  NOT NULL,
  target            INTEGER,
  bowled_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (match_id, run_no, innings, ball_index)                  -- a ball can't be saved twice
);

CREATE INDEX balls_match_seq ON balls (match_id, seq);
CREATE INDEX balls_match_run ON balls (match_id, run_no);

-- Which server may run the simulator for a match. The owner renews renewed_at with every
-- ball it saves. Another server may take over when renewed_at is about 10 seconds old.
CREATE TABLE simulator_leases (
  match_id   TEXT PRIMARY KEY REFERENCES matches(id),
  owner      TEXT NOT NULL,
  renewed_at TIMESTAMPTZ NOT NULL
);
