-- Who gave a duplicate pair its verdict: the built-in rules (free) or AI (on request)
ALTER TABLE dedupe_pairs ADD COLUMN IF NOT EXISTS verdict_by TEXT;
UPDATE dedupe_pairs SET verdict_by = 'ai' WHERE ai_verdict IS NOT NULL AND verdict_by IS NULL;
