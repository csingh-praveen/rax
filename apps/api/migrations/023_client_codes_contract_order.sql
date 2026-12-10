-- Invoice numbers per client: CODE/FY/running number, e.g. IBS/26-27/221
ALTER TABLE clients ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS invoice_start_seq INT;
CREATE UNIQUE INDEX IF NOT EXISTS clients_code_unique ON clients (upper(code)) WHERE code IS NOT NULL;

-- Order of a client's contracts: invoices are created (and numbered) in this order, and contracts are listed in it
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS sort_order INT;
UPDATE contracts c SET sort_order = x.n FROM (SELECT id, row_number() OVER (PARTITION BY client_id ORDER BY id) AS n FROM contracts) x WHERE x.id = c.id AND c.sort_order IS NULL;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS invoice_start_fy TEXT;  -- financial year the starting number was set for
