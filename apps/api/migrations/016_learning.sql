-- Decisions the built-in rules learn from: AI verdicts and people's own decisions, with the evidence as it was at the time
CREATE TABLE IF NOT EXISTS training_examples (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,          -- dedupe_pair | company_alias | resume_parse | search_titles
  label TEXT,                  -- same/different, alias, ...
  source TEXT NOT NULL,        -- ai | human
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS training_examples_kind_idx ON training_examples (kind, created_at);
-- how a person's work history was read: rules or AI
ALTER TABLE persons ADD COLUMN IF NOT EXISTS parse_source TEXT;
