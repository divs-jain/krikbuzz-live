-- AI commentary, PRIVATE until bowled (like planned_balls): read only for bowled balls.
-- commentary_requests: one row per innings that got an AI call (at most one call per innings),
-- with its checked summary. planned_commentary: the checked AI line of each ball.
CREATE TABLE commentary_requests (
  match_id   TEXT     NOT NULL REFERENCES matches(id),
  run_no     INTEGER  NOT NULL,
  innings    SMALLINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  summary    JSONB,
  PRIMARY KEY (match_id, run_no, innings)
);

CREATE TABLE planned_commentary (
  match_id   TEXT     NOT NULL REFERENCES matches(id),
  run_no     INTEGER  NOT NULL,
  innings    SMALLINT NOT NULL,
  ball_index INTEGER  NOT NULL,
  text       TEXT     NOT NULL,
  PRIMARY KEY (match_id, run_no, innings, ball_index)
);
