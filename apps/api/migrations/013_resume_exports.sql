-- Bulk exports of JD-aligned Word resumes for a requirement (a zip or one combined Word file)
CREATE TABLE IF NOT EXISTS resume_exports (
  id SERIAL PRIMARY KEY,
  requirement_id INT REFERENCES requirements(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  options JSONB NOT NULL DEFAULT '{}',
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
