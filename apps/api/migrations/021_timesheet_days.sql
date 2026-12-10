-- Day-by-day timesheets: the online form, and what is read from client timesheet files.
-- The monthly totals (hours, ot_hours, days_worked, billable_days) stay on timesheets and are worked out from these days,
-- so invoicing and payouts are unchanged.
CREATE TABLE IF NOT EXISTS timesheet_days (
  timesheet_id INT NOT NULL REFERENCES timesheets(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  kind TEXT NOT NULL DEFAULT 'work' CHECK (kind IN ('work','weekend','holiday','leave','unbooked')),
  billed NUMERIC NOT NULL DEFAULT 0,        -- billable day: 0, 0.5 or 1
  hours NUMERIC NOT NULL DEFAULT 0,         -- billable hours
  ot_hours NUMERIC NOT NULL DEFAULT 0,
  tasks TEXT,                               -- work done / remarks
  client_status TEXT,                       -- as the client's system shows it: approved, pending, rejected
  PRIMARY KEY (timesheet_id, day)
);

ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS client_employee_ref TEXT;   -- the client's ID for the contractor
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS project TEXT;               -- account / project / engagement
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS client_manager TEXT;        -- approving manager at the client
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_carry_in NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_allowed NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_taken NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_lop NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS leave_carry_out NUMERIC;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS source TEXT;                -- online | import:<format>
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS source_filename TEXT;
ALTER TABLE timesheets ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ;

-- remember the client's employee ID for a contractor, so the next file matches without asking
ALTER TABLE placements ADD COLUMN IF NOT EXISTS client_employee_ref TEXT;
