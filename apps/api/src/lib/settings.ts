import { q } from '../db/index.js';

export interface CompanySettings {
  company_name: string;
  company_gstin: string;
  company_state_code: string;
  company_address: string;
  invoice_prefix: string;
  invoice_number_format: string;    // tokens: {prefix} {fy} {fy_short} {seq} {seq:3}
  invoice_next_seq: number | null;  // continue numbering from your previous system, e.g. 39
  invoice_grouping: 'per_contractor' | 'per_po';
  company_pan: string;
  service_description: string;
  gst_rate: number;
  sac_code: string;
  min_margin_pct: number;
  default_tds_pct: number;
  timesheet_due_day: number;        // days after period end that a timesheet is due
  escalate_after_days: number;
  consent_link: string;
  bank_name: string;
  bank_account: string;
  bank_ifsc: string;
  // GST e-invoicing (FORM GST INV-01)
  company_legal_name: string;       // registered name, as on the GST certificate
  company_city: string;
  company_pincode: string;
  company_phone: string;
  company_email: string;
  einvoice_enabled: string;         // 'yes' | 'no'
  einvoice_30_day_limit: string;    // 'yes' when turnover is ₹10 crore or more: the IRP refuses invoices older than 30 days
  einvoice_schema_version: string;  // '1.1'
  einvoice_method: string;          // 'portal' (default, free): download JSON, bulk-upload on the IRP, import the result · 'api': register from the app
  einvoice_auto_on_issue: string;   // 'yes': register the IRN through the API as soon as an invoice is issued
}

export const DEFAULT_SETTINGS: CompanySettings = {
  company_name: 'Your Company Pvt Ltd',
  company_gstin: '',
  company_state_code: '29',
  company_address: 'Bengaluru, Karnataka',
  invoice_prefix: 'RAX',
  invoice_number_format: '{prefix}/{fy_short}/{seq:3}',
  invoice_next_seq: null,
  invoice_grouping: 'per_contractor',
  company_pan: '',
  service_description: 'IT design and development services',
  gst_rate: 18,
  sac_code: '998314',
  min_margin_pct: 15,
  default_tds_pct: 10,
  timesheet_due_day: 2,
  escalate_after_days: 3,
  consent_link: 'https://example.com/consent',
  bank_name: '',
  bank_account: '',
  bank_ifsc: '',
  company_legal_name: '',
  company_city: '',
  company_pincode: '',
  company_phone: '',
  company_email: '',
  einvoice_enabled: 'yes',
  einvoice_30_day_limit: 'no',
  einvoice_schema_version: '1.1',
  einvoice_method: 'portal',
  einvoice_auto_on_issue: 'no',
};

export async function getSettings(): Promise<CompanySettings> {
  const row = (await q(`SELECT value FROM settings WHERE key = 'company'`))[0];
  return { ...DEFAULT_SETTINGS, ...(row?.value ?? {}) };
}

export async function saveSettings(patch: Partial<CompanySettings>) {
  const next = { ...(await getSettings()), ...patch };
  await q(`INSERT INTO settings (key, value) VALUES ('company', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(next)]);
  return next;
}
