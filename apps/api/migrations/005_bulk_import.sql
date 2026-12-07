-- Bulk folder import, stronger dedupe, categorisation and fast search at scale

-- documents: background processing state, same-text dedupe, file dates, outcome per file
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_status_check;
ALTER TABLE documents ADD CONSTRAINT documents_status_check CHECK (status IN ('pending','processing','processed','review','failed','duplicate'));
ALTER TABLE documents ADD COLUMN IF NOT EXISTS text_hash TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS file_modified_at TIMESTAMPTZ;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS outcome TEXT;            -- created | merged | attached
ALTER TABLE documents ADD COLUMN IF NOT EXISTS processing_started_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS documents_job_status_idx ON documents (import_job_id, status);
CREATE INDEX IF NOT EXISTS documents_text_hash_idx ON documents (text_hash);

-- import jobs: uploading/cancelled states
ALTER TABLE import_jobs DROP CONSTRAINT IF EXISTS import_jobs_status_check;
ALTER TABLE import_jobs ADD CONSTRAINT import_jobs_status_check CHECK (status IN ('queued','uploading','running','done','failed','cancelled'));

-- persons: which resume version the profile reflects, role family
ALTER TABLE persons ADD COLUMN IF NOT EXISTS resume_date TIMESTAMPTZ;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS role_family TEXT;
CREATE INDEX IF NOT EXISTS persons_name_idx ON persons (lower(full_name));
CREATE INDEX IF NOT EXISTS persons_practice_idx ON persons (practice);
CREATE INDEX IF NOT EXISTS persons_city_idx ON persons (lower(city));
CREATE INDEX IF NOT EXISTS persons_exp_idx ON persons (total_exp_months);
CREATE INDEX IF NOT EXISTS persons_tags_idx ON persons USING gin (tags);

-- substring (ILIKE '%term%') search on large text, accelerated by trigram indexes
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS persons_resume_trgm_idx ON persons USING gin (resume_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS persons_headline_trgm_idx ON persons USING gin (headline gin_trgm_ops);
CREATE INDEX IF NOT EXISTS persons_fullname_trgm_idx ON persons USING gin (full_name gin_trgm_ops);
