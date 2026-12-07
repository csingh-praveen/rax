-- Excel invoice templates: one master, optional per-client override
CREATE TABLE IF NOT EXISTS invoice_templates (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  storage_path TEXT,                -- NULL = the built-in template shipped with the app
  is_master BOOLEAN NOT NULL DEFAULT false,
  placeholders JSONB NOT NULL DEFAULT '{}',
  uploaded_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_templates_one_master ON invoice_templates (is_master) WHERE is_master;
INSERT INTO invoice_templates (name, storage_path, is_master)
  SELECT 'Standard invoice (built-in)', NULL, true WHERE NOT EXISTS (SELECT 1 FROM invoice_templates);

ALTER TABLE clients ADD COLUMN IF NOT EXISTS invoice_template_id INT REFERENCES invoice_templates(id) ON DELETE SET NULL;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS invoice_grouping TEXT CHECK (invoice_grouping IN ('per_contractor','per_po'));
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS fy TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS seq INT;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'base';
UPDATE invoice_lines SET kind = 'overtime' WHERE kind = 'base' AND description ILIKE '%overtime%';
