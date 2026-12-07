-- Technical role navigator, AI-assisted dedupe and merge, LinkedIn-style profiles
ALTER TABLE persons ADD COLUMN IF NOT EXISTS tech_roles TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS role_scores JSONB NOT NULL DEFAULT '{}';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS roles_source TEXT;            -- rules | ai | manual
ALTER TABLE persons ADD COLUMN IF NOT EXISTS alt_emails TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS alt_phones TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS merged_from INT[] NOT NULL DEFAULT '{}';
ALTER TABLE persons ADD COLUMN IF NOT EXISTS profile_headline TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS profile_about TEXT;
ALTER TABLE persons ADD COLUMN IF NOT EXISTS profile_source TEXT;          -- auto | ai | edited
CREATE INDEX IF NOT EXISTS persons_tech_roles_idx ON persons USING GIN (tech_roles);
CREATE INDEX IF NOT EXISTS persons_phone10_idx ON persons (right(regexp_replace(phone, '\D', '', 'g'), 10));
CREATE INDEX IF NOT EXISTS persons_pan_idx ON persons (upper(pan));
CREATE INDEX IF NOT EXISTS persons_linkedin_idx ON persons (lower(substring(linkedin_url from 'linkedin\.com/in/([^/?#]+)')));
CREATE INDEX IF NOT EXISTS employment_person_idx ON employment_entries (person_id);

CREATE TABLE IF NOT EXISTS dedupe_pairs (
  a INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  b INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  score INT NOT NULL,
  reasons JSONB NOT NULL DEFAULT '[]',
  conflicts JSONB NOT NULL DEFAULT '[]',
  ai_verdict TEXT CHECK (ai_verdict IN ('same','different','unsure')),
  ai_confidence NUMERIC,
  ai_reason TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','merged')),
  decided_by INT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (a, b),
  CHECK (a < b)
);
CREATE INDEX IF NOT EXISTS dedupe_pairs_b_idx ON dedupe_pairs (b);
CREATE INDEX IF NOT EXISTS dedupe_pairs_open_idx ON dedupe_pairs (status, score DESC);
