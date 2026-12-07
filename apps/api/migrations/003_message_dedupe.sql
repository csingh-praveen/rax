-- Lets daily routines send a given reminder at most once per run date
ALTER TABLE message_logs ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
CREATE INDEX IF NOT EXISTS message_logs_dedupe_idx ON message_logs (dedupe_key);
