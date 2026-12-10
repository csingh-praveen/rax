-- Paid leave per contract, carried forward month to month; comp-off for weekend work; contract extensions and SoW documents

ALTER TABLE contracts ADD COLUMN IF NOT EXISTS paid_leave_per_month NUMERIC;           -- NULL: leave is not tracked for this contract
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS leave_carry_forward BOOLEAN NOT NULL DEFAULT true;  -- unused paid leave accumulates
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS leave_carry_max NUMERIC;                -- optional cap on the accumulated balance

-- the balance a contractor already had when RAX started tracking it (older contracts): carried into this month
ALTER TABLE placements ADD COLUMN IF NOT EXISTS leave_opening_balance NUMERIC;
ALTER TABLE placements ADD COLUMN IF NOT EXISTS leave_opening_month DATE;

-- a day off taken as comp-off; weekend / holiday work that earns comp-off
ALTER TABLE timesheet_days DROP CONSTRAINT IF EXISTS timesheet_days_kind_check;
ALTER TABLE timesheet_days ADD CONSTRAINT timesheet_days_kind_check CHECK (kind IN ('work','weekend','holiday','leave','compoff','unbooked'));
ALTER TABLE timesheet_days ADD COLUMN IF NOT EXISTS comp_earned NUMERIC NOT NULL DEFAULT 0;

-- the month's leave account: carried in + allowed + comp-off earned = available; taken = paid + LOP; carried forward
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_comp_earned NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_paid NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_manual JSONB NOT NULL DEFAULT '{}';  -- {"carry_in": true, "allowed": true} when typed in, not worked out

CREATE TABLE IF NOT EXISTS contract_extensions (
  id SERIAL PRIMARY KEY,
  contract_id INT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  previous_end DATE,
  new_end DATE NOT NULL,
  previous_po TEXT,
  po_number TEXT,
  note TEXT,
  placements_extended INT NOT NULL DEFAULT 0,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contract_extensions_contract ON contract_extensions (contract_id);

CREATE TABLE IF NOT EXISTS contract_documents (
  id SERIAL PRIMARY KEY,
  contract_id INT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  extension_id INT REFERENCES contract_extensions(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'sow' CHECK (kind IN ('sow','msa','po','amendment','other')),
  title TEXT,
  filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  size_bytes INT,
  valid_from DATE,
  valid_to DATE,
  uploaded_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contract_documents_contract ON contract_documents (contract_id);
