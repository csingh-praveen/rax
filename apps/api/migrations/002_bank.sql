-- Contractor bank details, account number encrypted at rest (AES-256-GCM)
CREATE TABLE IF NOT EXISTS contractor_bank_accounts (
  person_id INT PRIMARY KEY REFERENCES persons(id) ON DELETE CASCADE,
  account_name TEXT NOT NULL,
  account_number_enc TEXT NOT NULL,
  account_last4 TEXT NOT NULL,
  ifsc TEXT NOT NULL,
  bank_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
