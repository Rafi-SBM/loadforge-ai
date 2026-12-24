CREATE TABLE IF NOT EXISTS demo_limits (
  id TEXT PRIMARY KEY,
  client_hash TEXT NOT NULL,
  run_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demo_limits_status ON demo_limits(status, created_at);
CREATE INDEX IF NOT EXISTS idx_demo_limits_client ON demo_limits(client_hash, created_at);
