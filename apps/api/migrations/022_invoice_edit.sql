-- Editing invoices on screen: values changed on one invoice only, and an audit trail of edits
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS overrides JSONB NOT NULL DEFAULT '{}';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS edited_by INT REFERENCES users(id);
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS overrides JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS invoice_edits (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id),
  changes JSONB NOT NULL,          -- [{field, line?, from, to, scope: 'invoice' | 'master', master?}]
  totals_before JSONB,
  totals_after JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_edits_invoice ON invoice_edits (invoice_id);
