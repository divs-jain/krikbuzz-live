-- The list of matches. For now there is only the always-live demo match.
CREATE TABLE matches (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  team_a            TEXT NOT NULL,
  team_b            TEXT NOT NULL,
  overs_per_innings INT  NOT NULL CHECK (overs_per_innings > 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO matches (id, title, team_a, team_b, overs_per_innings)
VALUES ('demo', 'Krikbuzz Demo Match', 'Mumbai Meteors', 'Chennai Comets', 5);
