-- GST e-invoicing (FORM GST INV-01): IRN, acknowledgement and signed QR from the Invoice Registration Portal (IRP)

-- What kind of supply a client receives, and the address parts the e-invoice schema needs
ALTER TABLE clients ADD COLUMN IF NOT EXISTS gst_supply_type TEXT NOT NULL DEFAULT 'B2B';
DO $$ BEGIN
  ALTER TABLE clients ADD CONSTRAINT clients_gst_supply_type_check CHECK (gst_supply_type IN ('B2B','SEZWP','SEZWOP','EXPWP','EXPWOP','DEXP'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS billing_city TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS billing_pincode TEXT;

-- Light status on the invoice itself (lists stay fast)
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS einv_status TEXT;       -- NULL | exported | registered | cancelled
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS irn TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS ack_no TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS ack_date TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS irn_cancelled_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_irn_unique ON invoices (irn) WHERE irn IS NOT NULL;

-- The heavy parts: the JSON sent, the signed QR and signed invoice returned, and an audit trail
CREATE TABLE IF NOT EXISTS invoice_einvoice (
  invoice_id INT PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  payload JSONB,                 -- INV-01 JSON as last exported
  exported_at TIMESTAMPTZ,
  exported_by INT REFERENCES users(id),
  signed_qr TEXT,                -- SignedQRCode from the IRP: this is what the printed QR encodes
  signed_invoice TEXT,
  qr_data JSONB,                 -- decoded contents of the signed QR (GSTINs, doc no, value, IRN)
  irp_response JSONB,
  registered_at TIMESTAMPTZ,
  registered_by INT REFERENCES users(id),
  mismatch JSONB,                -- differences between what the IRP registered and the invoice in the app
  cancel_reason TEXT,
  cancel_remark TEXT,
  cancelled_by INT REFERENCES users(id),
  history JSONB NOT NULL DEFAULT '[]'
);
