-- RAX initial schema
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','account_manager','recruiter','hr_ops','finance')),
  phone TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

-- ---------- CRM ----------
CREATE TABLE IF NOT EXISTS clients (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  legal_name TEXT,
  gstin TEXT,
  pan TEXT,
  state_code TEXT,               -- 2-digit GST state code, derived from GSTIN when present
  billing_address TEXT,
  payment_terms_days INT NOT NULL DEFAULT 30,
  currency TEXT NOT NULL DEFAULT 'INR',
  stage TEXT NOT NULL DEFAULT 'active' CHECK (stage IN ('lead','qualified','msa_signed','active','dormant')),
  account_manager_id INT REFERENCES users(id),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS contacts (
  id SERIAL PRIMARY KEY,
  client_id INT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'hiring' CHECK (role IN ('hiring','procurement','finance','approver','other')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS contracts (
  id SERIAL PRIMARY KEY,
  client_id INT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  billing_model TEXT NOT NULL CHECK (billing_model IN ('monthly','hourly')),
  po_number TEXT,
  ot_multiplier NUMERIC NOT NULL DEFAULT 1.5,
  start_date DATE,
  end_date DATE,
  msa_expiry DATE,
  payout_policy TEXT NOT NULL DEFAULT 'fixed_date' CHECK (payout_policy IN ('fixed_date','pay_when_paid')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rate_cards (
  id SERIAL PRIMARY KEY,
  contract_id INT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  exp_band TEXT,
  bill_rate NUMERIC NOT NULL,
  unit TEXT NOT NULL CHECK (unit IN ('hour','month')),
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE
);

-- ---------- Requirements ----------
CREATE TABLE IF NOT EXISTS requirements (
  id SERIAL PRIMARY KEY,
  client_id INT NOT NULL REFERENCES clients(id),
  contact_id INT REFERENCES contacts(id),
  contract_id INT REFERENCES contracts(id),
  title TEXT NOT NULL,
  jd_text TEXT,
  positions INT NOT NULL DEFAULT 1,
  must_skills TEXT[] NOT NULL DEFAULT '{}',
  nice_skills TEXT[] NOT NULL DEFAULT '{}',
  exp_min NUMERIC,
  exp_max NUMERIC,
  locations JSONB NOT NULL DEFAULT '[]',
  work_mode TEXT NOT NULL DEFAULT 'any' CHECK (work_mode IN ('remote','hybrid','onsite','any')),
  bill_rate NUMERIC,
  rate_unit TEXT CHECK (rate_unit IN ('hour','month')),
  start_date DATE,
  duration_months INT,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','sourcing','submitted','interviewing','offer','filled','on_hold','cancelled')),
  recruiter_id INT REFERENCES users(id),
  first_submission_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Talent / contractor database ----------
CREATE TABLE IF NOT EXISTS persons (
  id SERIAL PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  pan TEXT,
  linkedin_url TEXT,
  country TEXT,
  state TEXT,
  city TEXT,
  headline TEXT,
  summary TEXT,
  current_org TEXT,
  current_designation TEXT,
  current_start DATE,
  employment_type TEXT,          -- full_time | contract | freelance | part_time
  work_mode TEXT,                -- remote | hybrid | onsite
  work_mode_verified_at TIMESTAMPTZ,
  total_exp_months INT,
  primary_stack TEXT[] NOT NULL DEFAULT '{}',
  practice TEXT,
  seniority TEXT,
  status TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','active','bench','alumni','do_not_engage')),
  availability TEXT NOT NULL DEFAULT 'unknown',
  notice_days INT,
  expected_ctc NUMERIC,
  source TEXT,
  owner_id INT REFERENCES users(id),
  tags TEXT[] NOT NULL DEFAULT '{}',
  certifications TEXT[] NOT NULL DEFAULT '{}',
  education JSONB NOT NULL DEFAULT '[]',
  resume_text TEXT,
  consent_status TEXT NOT NULL DEFAULT 'pending' CHECK (consent_status IN ('pending','given','withdrawn')),
  consent_at TIMESTAMPTZ,
  whatsapp_opt_in BOOLEAN NOT NULL DEFAULT false,
  needs_review BOOLEAN NOT NULL DEFAULT false,
  extraction_confidence NUMERIC,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS persons_email_idx ON persons (lower(email));
CREATE INDEX IF NOT EXISTS persons_phone_idx ON persons (phone);

CREATE TABLE IF NOT EXISTS employment_entries (
  id SERIAL PRIMARY KEY,
  person_id INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  employer TEXT,
  title TEXT,
  start_date DATE,
  end_date DATE,                 -- NULL = present
  employment_type TEXT,
  work_mode TEXT,
  location TEXT,
  description TEXT
);

CREATE TABLE IF NOT EXISTS person_skills (
  person_id INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  skill TEXT NOT NULL,           -- canonical skill name
  months INT NOT NULL DEFAULT 0,
  last_used DATE,
  source TEXT NOT NULL DEFAULT 'resume',
  confidence NUMERIC NOT NULL DEFAULT 0.7,
  PRIMARY KEY (person_id, skill)
);
CREATE INDEX IF NOT EXISTS person_skills_skill_idx ON person_skills (lower(skill));

CREATE TABLE IF NOT EXISTS import_jobs (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('drive','upload','local','email')),
  folder_ref TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  counts JSONB NOT NULL DEFAULT '{}',
  changes_token TEXT,
  options JSONB NOT NULL DEFAULT '{}',
  error TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS documents (
  id SERIAL PRIMARY KEY,
  person_id INT REFERENCES persons(id) ON DELETE SET NULL,
  import_job_id INT REFERENCES import_jobs(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime TEXT,
  storage_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  doc_class TEXT,
  class_confidence NUMERIC,
  sensitive BOOLEAN NOT NULL DEFAULT false,
  source TEXT NOT NULL DEFAULT 'upload',
  source_ref TEXT,               -- Drive file id / email message id / local path
  source_path TEXT,              -- folder path hint
  extracted JSONB,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed','review','failed','duplicate')),
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_sha_idx ON documents (sha256);

-- ---------- Pipeline ----------
CREATE TABLE IF NOT EXISTS resume_versions (
  id SERIAL PRIMARY KEY,
  person_id INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  requirement_id INT REFERENCES requirements(id) ON DELETE SET NULL,
  template TEXT NOT NULL,
  content JSONB NOT NULL,
  changes JSONB NOT NULL DEFAULT '[]',
  file_path TEXT,
  approved_by INT REFERENCES users(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS submissions (
  id SERIAL PRIMARY KEY,
  requirement_id INT NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  person_id INT NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  stage TEXT NOT NULL DEFAULT 'sourced' CHECK (stage IN ('sourced','screened','shortlisted','submitted','client_interview','selected','offered','joined','dropped')),
  match_score INT,
  match_reasons JSONB NOT NULL DEFAULT '[]',
  expected_ctc NUMERIC,
  offered_pay NUMERIC,
  pay_unit TEXT CHECK (pay_unit IN ('hour','month')),
  margin_pct NUMERIC,
  margin_approved_by INT REFERENCES users(id),
  notice_days INT,
  available_from DATE,
  resume_version_id INT REFERENCES resume_versions(id),
  submitted_at TIMESTAMPTZ,
  notes TEXT,
  owner_id INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (requirement_id, person_id)
);

CREATE TABLE IF NOT EXISTS interviews (
  id SERIAL PRIMARY KEY,
  submission_id INT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  round TEXT NOT NULL DEFAULT 'L1',
  panel TEXT,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  mode TEXT NOT NULL DEFAULT 'video' CHECK (mode IN ('video','phone','in_person')),
  link TEXT,
  location TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','confirmed','reschedule_requested','completed','cancelled','no_show')),
  feedback TEXT,
  rating INT,
  outcome TEXT CHECK (outcome IN ('pass','fail','hold')),
  reminder_channels TEXT[] NOT NULL DEFAULT '{whatsapp,sms,email}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Messaging & jobs ----------
CREATE TABLE IF NOT EXISTS message_logs (
  id SERIAL PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','sms','email')),
  template TEXT NOT NULL,
  recipient TEXT NOT NULL,
  person_id INT REFERENCES persons(id) ON DELETE SET NULL,
  ref_type TEXT,
  ref_id INT,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'queued',   -- queued | sent | delivered | read | failed | simulated | replied
  provider TEXT,
  provider_id TEXT,
  reply TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id SERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','cancelled')),
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  dedupe_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_due_idx ON jobs (status, run_at);

-- ---------- HRMS ----------
CREATE TABLE IF NOT EXISTS placements (
  id SERIAL PRIMARY KEY,
  submission_id INT REFERENCES submissions(id),
  person_id INT NOT NULL REFERENCES persons(id),
  client_id INT NOT NULL REFERENCES clients(id),
  contract_id INT REFERENCES contracts(id),
  requirement_id INT REFERENCES requirements(id),
  role_title TEXT NOT NULL,
  bill_rate NUMERIC NOT NULL,
  pay_rate NUMERIC NOT NULL,
  rate_unit TEXT NOT NULL CHECK (rate_unit IN ('hour','month')),
  start_date DATE NOT NULL,
  end_date DATE,
  approver_contact_id INT REFERENCES contacts(id),
  payout_policy TEXT NOT NULL DEFAULT 'fixed_date' CHECK (payout_policy IN ('fixed_date','pay_when_paid')),
  tds_pct NUMERIC NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('upcoming','active','ended')),
  onboarding JSONB NOT NULL DEFAULT '{"id_proof":false,"pan":false,"bank_details":false,"signed_contract":false,"client_nda":false,"bgv":false}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS timesheets (
  id SERIAL PRIMARY KEY,
  placement_id INT NOT NULL REFERENCES placements(id) ON DELETE CASCADE,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  hours NUMERIC NOT NULL DEFAULT 0,
  ot_hours NUMERIC NOT NULL DEFAULT 0,
  days_worked NUMERIC NOT NULL DEFAULT 0,
  billable_days NUMERIC NOT NULL DEFAULT 0,
  attachment_path TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  rejection_reason TEXT,
  invoice_id INT,
  payout_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (placement_id, period_start)
);

-- ---------- Accounting ----------
CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  number TEXT UNIQUE NOT NULL,
  client_id INT NOT NULL REFERENCES clients(id),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date DATE NOT NULL,
  po_number TEXT,
  subtotal NUMERIC NOT NULL DEFAULT 0,
  cgst NUMERIC NOT NULL DEFAULT 0,
  sgst NUMERIC NOT NULL DEFAULT 0,
  igst NUMERIC NOT NULL DEFAULT 0,
  total NUMERIC NOT NULL DEFAULT 0,
  amount_received NUMERIC NOT NULL DEFAULT 0,
  tds_received NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','part_paid','paid','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  timesheet_id INT REFERENCES timesheets(id),
  placement_id INT REFERENCES placements(id),
  description TEXT NOT NULL,
  qty NUMERIC NOT NULL,
  unit TEXT NOT NULL,
  rate NUMERIC NOT NULL,
  amount NUMERIC NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount NUMERIC NOT NULL,
  tds_amount NUMERIC NOT NULL DEFAULT 0,
  paid_on DATE NOT NULL DEFAULT CURRENT_DATE,
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payouts (
  id SERIAL PRIMARY KEY,
  person_id INT NOT NULL REFERENCES persons(id),
  placement_id INT NOT NULL REFERENCES placements(id),
  timesheet_id INT REFERENCES timesheets(id),
  invoice_id INT REFERENCES invoices(id),
  gross NUMERIC NOT NULL,
  tds_pct NUMERIC NOT NULL,
  tds NUMERIC NOT NULL,
  net NUMERIC NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('on_hold','pending','approved','paid')),
  paid_on DATE,
  reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  user_id INT,
  entity TEXT NOT NULL,
  entity_id INT,
  action TEXT NOT NULL,
  diff JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
