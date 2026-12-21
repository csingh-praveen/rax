-- Rate changes for a contractor, effective from a month; months before keep the old rate.
CREATE TABLE IF NOT EXISTS placement_rate_changes (
  id SERIAL PRIMARY KEY,
  placement_id INT NOT NULL REFERENCES placements(id) ON DELETE CASCADE,
  effective_from DATE NOT NULL,                -- first day of the month the new rate applies from
  old_bill_rate NUMERIC(12,2), old_pay_rate NUMERIC(12,2), old_rate_unit TEXT,
  new_bill_rate NUMERIC(12,2), new_pay_rate NUMERIC(12,2), new_rate_unit TEXT,
  note TEXT,
  changed_by INT REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS placement_rate_changes_idx ON placement_rate_changes (placement_id, effective_from);

-- Offer letters can be issued to contractors on a contract, not only from the requirement pipeline.
ALTER TABLE offer_letters ADD COLUMN IF NOT EXISTS placement_id INT REFERENCES placements(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS offer_letters_placement_idx ON offer_letters (placement_id);
UPDATE offer_letters o SET placement_id = pl.id FROM placements pl WHERE o.placement_id IS NULL AND pl.submission_id = o.submission_id;
