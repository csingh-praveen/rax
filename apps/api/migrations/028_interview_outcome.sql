-- Interview outcome recording and status corrections.
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS outcome_at TIMESTAMPTZ;
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS outcome_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS status_at TIMESTAMPTZ;
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS status_by INT REFERENCES users(id) ON DELETE SET NULL;
-- when this interview's result moved the candidate on the pipeline: where they were before and where they were put,
-- so undoing "done" can put them back
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS stage_before TEXT;
ALTER TABLE interviews ADD COLUMN IF NOT EXISTS stage_set TEXT;
ALTER TABLE interviews DROP CONSTRAINT IF EXISTS interviews_rating_check;
ALTER TABLE interviews ADD CONSTRAINT interviews_rating_check CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);
