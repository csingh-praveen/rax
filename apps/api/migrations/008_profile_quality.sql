-- Real candidate vs junk detection, archive instead of delete
ALTER TABLE persons ADD COLUMN IF NOT EXISTS quality TEXT NOT NULL DEFAULT 'unchecked' CHECK (quality IN ('unchecked','real','suspect','junk','verified'));
ALTER TABLE persons ADD COLUMN IF NOT EXISTS quality_score INT;            -- 0 = clearly a real candidate, 100 = clearly junk
ALTER TABLE persons ADD COLUMN IF NOT EXISTS quality_reasons JSONB NOT NULL DEFAULT '[]';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS quality_type TEXT;            -- resume | job_description | cover_letter | template | company_document | unreadable | other
ALTER TABLE persons ADD COLUMN IF NOT EXISTS quality_source TEXT;          -- rules | ai | manual
ALTER TABLE persons ADD COLUMN IF NOT EXISTS quality_checked_at TIMESTAMPTZ;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS archived_reason TEXT;
CREATE INDEX IF NOT EXISTS persons_quality_idx ON persons (quality) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS persons_archived_idx ON persons (archived_at) WHERE archived_at IS NOT NULL;
