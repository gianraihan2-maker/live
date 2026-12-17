CREATE TABLE IF NOT EXISTS ciomy_state (
  id INTEGER PRIMARY KEY,
  state_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ciomy_sessions (
  token TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  principal_id TEXT,
  principal_name TEXT,
  username TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ciomy_sessions_expires_at_idx
  ON ciomy_sessions (expires_at);
