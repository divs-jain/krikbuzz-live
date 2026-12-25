-- Fans and admins.
-- INTEGER (not BIGINT) so the pg library gives us a JS number, not a string.
CREATE TABLE users (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE CHECK (email = lower(email)),  -- stored lowercase only
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,                                       -- "salt:hash", never sent out
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
