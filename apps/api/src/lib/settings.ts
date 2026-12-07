import { q } from '../db/index.js';

export interface CompanySettings {
  company_name: string;
  company_gstin: string;
  company_state_code: string;
  company_address: string;
  invoice_prefix: string;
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
}

export const DEFAULT_SETTINGS: CompanySettings = {
  company_name: 'Your Company Pvt Ltd',
  company_gstin: '',
  company_state_code: '29',
  company_address: 'Bengaluru, Karnataka',
  invoice_prefix: 'RAX',
  gst_rate: 18,
  sac_code: '998519',
  min_margin_pct: 15,
  default_tds_pct: 10,
  timesheet_due_day: 2,
  escalate_after_days: 3,
  consent_link: 'https://example.com/consent',
  bank_name: '',
  bank_account: '',
  bank_ifsc: '',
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
