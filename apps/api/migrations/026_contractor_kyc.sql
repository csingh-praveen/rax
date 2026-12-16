-- Contractor identity, address and education documents (Aadhaar, PAN, passport, certificates ...).
-- Belong to the person, so they carry over to a new placement. Files are stored encrypted;
-- document numbers are kept encrypted with a masked copy for display; every view/download is logged.
CREATE TABLE IF NOT EXISTS person_kyc_documents (
  id SERIAL PRIMARY KEY,
  person_id INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('aadhaar','pan','passport','voter_id','driving_licence','address_proof','education','experience','photo','other')),
  title TEXT,                      -- e.g. "B.Tech degree certificate", "Rent agreement"
  doc_number_enc TEXT,             -- AES-256-GCM
  doc_number_masked TEXT,          -- e.g. XXXX XXXX 1234 / ABCDE••••F
  valid_to DATE,                   -- passport / licence expiry
  filename TEXT NOT NULL,
  mime TEXT,
  size_bytes INT,
  sha256 TEXT,
  storage_path TEXT NOT NULL,
  notes TEXT,
  uploaded_by INT REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by INT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS person_kyc_documents_person_idx ON person_kyc_documents (person_id);

CREATE TABLE IF NOT EXISTS person_kyc_access (
  id SERIAL PRIMARY KEY,
  document_id INT REFERENCES person_kyc_documents(id) ON DELETE SET NULL,
  person_id INT REFERENCES persons(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,            -- upload | view | download | update | verify | delete
  detail TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS person_kyc_access_person_idx ON person_kyc_access (person_id, at DESC);
