-- Files of deleted profiles that should not be imported again (only their fingerprints are kept)
CREATE TABLE IF NOT EXISTS blocked_files (
  sha256 TEXT PRIMARY KEY,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
