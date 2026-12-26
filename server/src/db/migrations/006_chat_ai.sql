-- Fan chat. Only the last 500 messages per match are kept (older ones are deleted).
CREATE TABLE chat_messages (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id   TEXT    NOT NULL REFERENCES matches(id),
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT    NOT NULL CHECK (char_length(text) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_match ON chat_messages (match_id, id);

-- AI calls per model per day (UTC), so our limits survive restarts and are shared by servers.
CREATE TABLE ai_usage (
  day      DATE    NOT NULL,
  model    TEXT    NOT NULL,
  requests INTEGER NOT NULL,
  tokens   INTEGER NOT NULL,
  PRIMARY KEY (day, model)
);
