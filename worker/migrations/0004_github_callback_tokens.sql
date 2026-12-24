CREATE TABLE IF NOT EXISTS github_callback_tokens (
  jti_hash TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  last_seq INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
