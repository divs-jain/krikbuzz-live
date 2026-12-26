-- predictions: one row per fan per over. run_no is chosen by the server, never the client.
-- Never deleted (unlike balls), so the over's runs are saved here when it is scored.
CREATE TABLE predictions (
  id          INTEGER  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     INTEGER  NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id    TEXT     NOT NULL REFERENCES matches(id),
  run_no      INTEGER  NOT NULL,
  innings     SMALLINT NOT NULL CHECK (innings IN (1, 2)),
  over_no     INTEGER  NOT NULL,
  bucket      TEXT     NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  status      TEXT     NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
  over_runs   INTEGER,                     -- all runs of the over, extras included
  points      INTEGER,
  scored_at   TIMESTAMPTZ,
  UNIQUE (user_id, match_id, run_no, innings, over_no)   -- one prediction per fan per over
);

-- Finding overs that still need scoring.
CREATE INDEX predictions_open ON predictions (match_id, run_no, innings, over_no) WHERE status = 'open';

-- Leaderboard totals, updated in the same statement that scores, so never counted twice.
CREATE TABLE prediction_totals (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id       TEXT    NOT NULL REFERENCES matches(id),
  points         INTEGER NOT NULL,
  exact_hits     INTEGER NOT NULL,          -- predictions worth 10 points
  scored_count   INTEGER NOT NULL,
  last_scored_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, match_id)
);

CREATE INDEX prediction_totals_rank ON prediction_totals (match_id, points DESC, exact_hits DESC);
