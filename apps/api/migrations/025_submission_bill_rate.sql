-- The bill rate bid for a candidate on a requirement: higher or lower than the requirement's rate. NULL = the requirement's rate.
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS bill_rate NUMERIC;
-- Where a requirement was before it was put on hold, to go back there
ALTER TABLE requirements ADD COLUMN IF NOT EXISTS status_before_hold TEXT;
