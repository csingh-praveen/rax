-- LinkedIn profile URLs: from the resume, or found by AI web search (public search results only; LinkedIn pages are never fetched)
ALTER TABLE persons ADD COLUMN IF NOT EXISTS linkedin_status TEXT CHECK (linkedin_status IN ('from_resume','found','suggested','not_found','confirmed','rejected','error'));
ALTER TABLE persons ADD COLUMN IF NOT EXISTS linkedin_candidates JSONB NOT NULL DEFAULT '[]';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS linkedin_confidence NUMERIC;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS linkedin_evidence TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS linkedin_checked_at TIMESTAMPTZ;
UPDATE persons SET linkedin_status = 'from_resume' WHERE linkedin_url IS NOT NULL AND linkedin_status IS NULL;
CREATE INDEX IF NOT EXISTS persons_linkedin_status_idx ON persons (linkedin_status);
