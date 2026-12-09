-- Every Anthropic call: feature, who/what started it, tokens, web searches, estimated cost
CREATE TABLE IF NOT EXISTS ai_usage (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  feature TEXT NOT NULL,
  model TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  task TEXT,
  user_id INT,
  import_job_id INT,
  person_id INT,
  requirement_id INT,
  input_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  cache_read_tokens INT NOT NULL DEFAULT 0,
  cache_write_tokens INT NOT NULL DEFAULT 0,
  web_searches INT NOT NULL DEFAULT 0,
  cost_usd NUMERIC(14, 6) NOT NULL DEFAULT 0,
  ok BOOLEAN NOT NULL DEFAULT true,
  error TEXT,
  duration_ms INT
);
CREATE INDEX IF NOT EXISTS ai_usage_time_idx ON ai_usage (created_at);
CREATE INDEX IF NOT EXISTS ai_usage_feature_idx ON ai_usage (feature, created_at);
