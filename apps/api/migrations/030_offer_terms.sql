-- Each offer letter covers a term of engagement with its own start and end dates. The contractor's joining date stays
-- the same (the placement's date of joining); renewal letters carry the engagement on, term after term, on dates that
-- needn't match the client contract's.
ALTER TABLE offer_letters ADD COLUMN IF NOT EXISTS term_start DATE;
ALTER TABLE offer_letters ADD COLUMN IF NOT EXISTS term_end DATE;
ALTER TABLE offer_letters ADD COLUMN IF NOT EXISTS renewal_of INT REFERENCES offer_letters(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS offer_letters_term_end_idx ON offer_letters (term_end);

-- letters issued before this: the term starts on the joining date and runs for the months on the letter
UPDATE offer_letters
   SET term_start = (fields->>'joining_date')::date,
       term_end = ((fields->>'joining_date')::date + make_interval(months => (fields->>'term_months')::int) - interval '1 day')::date
 WHERE term_start IS NULL AND fields->>'joining_date' ~ '^\d{4}-\d{2}-\d{2}$' AND fields->>'term_months' ~ '^\d+$';
