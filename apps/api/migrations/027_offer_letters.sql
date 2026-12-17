-- Offer letters to selected candidates, numbered OFFER/<client code>/BLR/<FY>/<n> per client.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS offer_start_seq INT;   -- first offer letter number, like invoice_start_seq
ALTER TABLE clients ADD COLUMN IF NOT EXISTS offer_start_fy TEXT;   -- the financial year that starting number applies to

CREATE TABLE IF NOT EXISTS offer_letters (
  id SERIAL PRIMARY KEY,
  submission_id INT REFERENCES submissions(id) ON DELETE SET NULL,
  requirement_id INT REFERENCES requirements(id) ON DELETE SET NULL,
  person_id INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  client_id INT NOT NULL REFERENCES clients(id),
  ref_no TEXT NOT NULL UNIQUE,
  fy TEXT NOT NULL,
  seq INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','accepted','declined','withdrawn')),
  fields JSONB NOT NULL,           -- everything printed on the letter, as issued
  storage_path TEXT,               -- the .docx as issued (encrypted at rest)
  issued_by INT REFERENCES users(id) ON DELETE SET NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revised_at TIMESTAMPTZ,
  status_at TIMESTAMPTZ,
  status_by INT REFERENCES users(id) ON DELETE SET NULL,
  status_note TEXT
);
CREATE INDEX IF NOT EXISTS offer_letters_client_idx ON offer_letters (client_id, fy, seq);
CREATE INDEX IF NOT EXISTS offer_letters_submission_idx ON offer_letters (submission_id);
