/**
 * What an invoice shows, field by field, and where each value comes from:
 *   - the invoice itself (number, dates, PO),
 *   - a master record (client, company settings, contractor, assignment, contract), or
 *   - a value changed on this invoice only (invoices.overrides / invoice_lines.overrides).
 * Used by the Excel/PDF output, the HTML invoice, the e-invoice JSON and the on-screen invoice editor,
 * so all of them show the same values.
 */
import type pg from 'pg';
import { q } from '../db/index.js';
import { getSettings, type CompanySettings } from './settings.js';
import { inrInWords } from './xlsxTemplate.js';

export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '96': 'Outside India',
};

export type FieldType = 'text' | 'longtext' | 'date' | 'number';
export type MasterKind = 'client' | 'settings' | 'contract' | 'person' | 'placement';
export interface FieldDef {
  label: string; type: FieldType;
  /** Stored on the invoice row itself */
  column?: string;
  /** Comes from a master record */
  master?: MasterKind; masterColumn?: string;
  /** Worked out from other values: shown, not edited */
  derived?: string;
}

export const FIELD_DEFS: Record<string, FieldDef> = {
  invoice_number: { label: 'Invoice number', type: 'text', column: 'number' },
  invoice_date: { label: 'Invoice date', type: 'date', column: 'issue_date' },
  due_date: { label: 'Due date', type: 'date', column: 'due_date' },
  period_start: { label: 'Billing period from', type: 'date', column: 'period_start' },
  period_end: { label: 'Billing period to', type: 'date', column: 'period_end' },
  period_label: { label: 'Billing month', type: 'text', derived: 'From the billing period; you can change the wording on this invoice' },
  po_number: { label: 'PO number', type: 'text', column: 'po_number', master: 'contract', masterColumn: 'po_number' },
  client_name: { label: 'Customer name', type: 'text', master: 'client', masterColumn: 'legal_name' },
  client_address: { label: 'Customer address', type: 'longtext', master: 'client', masterColumn: 'billing_address' },
  client_address_1: { label: 'Customer address, line 1', type: 'text', master: 'client', masterColumn: 'billing_address' },
  client_address_2: { label: 'Customer address, line 2', type: 'text', master: 'client', masterColumn: 'billing_address' },
  client_address_3: { label: 'Customer address, line 3', type: 'text', master: 'client', masterColumn: 'billing_address' },
  client_gstin: { label: 'Customer GSTIN', type: 'text', master: 'client', masterColumn: 'gstin' },
  client_pan: { label: 'Customer PAN', type: 'text', master: 'client', masterColumn: 'pan' },
  company_name: { label: 'Your company name', type: 'text', master: 'settings', masterColumn: 'company_name' },
  company_address: { label: 'Your company address', type: 'longtext', master: 'settings', masterColumn: 'company_address' },
  company_gstin: { label: 'Your GSTIN', type: 'text', master: 'settings', masterColumn: 'company_gstin' },
  company_pan: { label: 'Your PAN', type: 'text', master: 'settings', masterColumn: 'company_pan' },
  sac_code: { label: 'SAC code', type: 'text', master: 'settings', masterColumn: 'sac_code' },
  service_description: { label: 'Service description', type: 'text', master: 'settings', masterColumn: 'service_description' },
  bank_name: { label: 'Bank name', type: 'text', master: 'settings', masterColumn: 'bank_name' },
  bank_account: { label: 'Bank account number', type: 'text', master: 'settings', masterColumn: 'bank_account' },
  bank_ifsc: { label: 'IFSC', type: 'text', master: 'settings', masterColumn: 'bank_ifsc' },
  place_of_supply: { label: 'Place of supply', type: 'text', derived: "The customer's state, from its GSTIN" },
  reverse_charge: { label: 'Reverse charge', type: 'text', derived: 'Always No: you charge and pay the GST' },
  tax1_label: { label: 'Tax', type: 'text', derived: 'IGST for a customer in another state, CGST + SGST in your state' },
  tax1_rate: { label: 'Tax rate', type: 'number', derived: 'GST rate in Settings' },
  tax2_label: { label: 'Tax', type: 'text', derived: 'SGST for a customer in your state' },
  tax2_rate: { label: 'Tax rate', type: 'number', derived: 'GST rate in Settings' },
  subtotal: { label: 'Sub total', type: 'number', derived: 'Sum of the lines' },
  cgst: { label: 'CGST', type: 'number', derived: 'From the sub total' },
  sgst: { label: 'SGST', type: 'number', derived: 'From the sub total' },
  igst: { label: 'IGST', type: 'number', derived: 'From the sub total' },
  total: { label: 'Total', type: 'number', derived: 'Sub total plus tax' },
  total_in_words: { label: 'Total in words', type: 'text', derived: 'From the total' },
  col_base: { label: 'Column heading', type: 'text', derived: 'Monthly or hourly billing' },
  col_rate: { label: 'Column heading', type: 'text', derived: 'Monthly or hourly billing' },
  col_unit_rate: { label: 'Column heading', type: 'text', derived: 'Monthly or hourly billing' },
  col_qty: { label: 'Column heading', type: 'text', derived: 'Monthly or hourly billing' },
  irn: { label: 'IRN', type: 'text', derived: 'From the e-invoice registration' },
  ack_no: { label: 'Ack No', type: 'text', derived: 'From the e-invoice registration' },
  ack_date: { label: 'Ack date', type: 'text', derived: 'From the e-invoice registration' },
};

export const LINE_DEFS: Record<string, FieldDef> = {
  no: { label: 'Line number', type: 'number', derived: 'Order of the lines' },
  contractor: { label: 'Contractor', type: 'text', master: 'person', masterColumn: 'full_name' },
  role: { label: 'Role', type: 'text', master: 'placement', masterColumn: 'role_title' },
  doj: { label: 'Date of joining', type: 'date', master: 'placement', masterColumn: 'start_date' },
  emp_id: { label: "Client's employee ID", type: 'text', master: 'placement', masterColumn: 'client_employee_ref' },
  paid_leaves: { label: 'Paid leave(s)', type: 'number' },
  lop: { label: 'Loss of pay (LOP) days', type: 'number' },
  billing_note: { label: 'Billing note', type: 'text' },
  particulars: { label: 'Particulars (as printed)', type: 'longtext' },
  description: { label: 'Line description', type: 'longtext' },
  uom: { label: 'Unit (UOM)', type: 'text' },
  base: { label: 'Working days in the month (1 for hourly)', type: 'number' },
  rate: { label: 'Rate', type: 'number', master: 'placement', masterColumn: 'bill_rate' },
  qty: { label: 'Days or hours billed', type: 'number' },
  amount: { label: 'Line value', type: 'number', derived: 'Rate ÷ working days × days billed' },
};
/** Template keys that are stored in the address master column together */
export const ADDRESS_KEYS = ['client_address_1', 'client_address_2', 'client_address_3'];

export const r2 = (n: number) => Math.round(n * 100) / 100;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const isoDay = (d: any) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : '');
const toDate = (d: any): Date | null => (d ? new Date(isoDay(d) + 'T00:00:00Z') : null);
export const monYear = (d: any) => { const x = toDate(d); return x ? `${MON[x.getUTCMonth()]} ${x.getUTCFullYear()}` : ''; };
export const dmy = (d: any) => { const x = toDate(d); return x ? `${String(x.getUTCDate()).padStart(2, '0')}-${MON[x.getUTCMonth()]}-${x.getUTCFullYear()}` : ''; };

export function addressLines(addr: string | null | undefined, n = 3): string[] {
  const text = String(addr ?? '').trim();
  let parts = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 1) {
    const segs = text.split(/,\s*/).filter(Boolean);
    if (segs.length > 1) {
      const per = Math.ceil(segs.length / n);
      parts = Array.from({ length: n }, (_, i) => segs.slice(i * per, (i + 1) * per)).filter((g) => g.length)
        .map((g, i, all) => g.join(', ') + (i < all.length - 1 ? ',' : ''));
    }
  }
  if (parts.length > n) parts = [...parts.slice(0, n - 1), parts.slice(n - 1).join(', ')];
  while (parts.length < n) parts.push('');
  return parts;
}

/** Intra-state supply -> CGST + SGST; inter-state -> IGST. SEZ and exports are inter-state, and nil under LUT. */
export function gstSplit(subtotal: number, clientState: string | null, companyState: string, rate: number, supplyType = 'B2B') {
  if (supplyType === 'SEZWOP' || supplyType === 'EXPWOP') return { cgst: 0, sgst: 0, igst: 0 };
  const tax = r2(subtotal * rate / 100);
  if (supplyType !== 'B2B' && supplyType !== 'DEXP') return { cgst: 0, sgst: 0, igst: tax };
  if (clientState && clientState === companyState) return { cgst: r2(tax / 2), sgst: r2(tax - r2(tax / 2)), igst: 0 };
  return { cgst: 0, sgst: 0, igst: tax };
}
/** Line value exactly as the invoice template works it out: ROUND(rate / base × qty, 2) */
export const lineAmount = (rate: number, base: number, qty: number) => (Number(base) ? r2(Number(rate) / Number(base) * Number(qty)) : 0);

// ---------------------------------------------------------------- loading
type Db = { query: pg.PoolClient['query'] };
const rowsOf = async (db: Db | undefined, sql: string, params: unknown[]) => (db ? (await db.query(sql, params)).rows : q(sql, params));

export interface LineState {
  id: number; kind: string; timesheet_id: number | null; placement_id: number | null; person_id: number | null;
  /** effective values shown on the invoice */
  values: Record<string, any>;
  /** values from the master records and the timesheet, before any change on this invoice */
  original: Record<string, any>;
  /** who the master fields belong to, for the "update the master?" question */
  masters: Record<string, { kind: MasterKind; id: number; name: string } | undefined>;
  overrides: Record<string, any>;
  rate_unit: string | null;
  /** stored unit: month | hours | free text for lines added by hand */
  unit: string;
}
export interface InvoiceState {
  inv: any; s: CompanySettings; client: any; contract: { id: number; name: string; po_number: string | null } | null;
  /** effective header values (dates as YYYY-MM-DD) */
  fields: Record<string, any>;
  /** the master / invoice value each editable field had before changes on this invoice */
  original: Record<string, any>;
  overrides: Record<string, any>;
  lines: LineState[];
  clientState: string | null; companyState: string; supplyType: string;
}

export async function loadInvoiceState(id: number, db?: Db): Promise<InvoiceState> {
  const s = await getSettings();
  const [inv] = await rowsOf(db, `SELECT i.* FROM invoices i WHERE i.id = $1`, [id]);
  if (!inv) throw new Error('invoice not found');
  const [client] = await rowsOf(db, 'SELECT * FROM clients WHERE id = $1', [inv.client_id]);
  const rows = await rowsOf(db, `SELECT l.*, ts.days_worked, ts.billable_days, ts.hours, ts.ot_hours, ts.period_start AS ts_start,
      coalesce(ts.client_employee_ref, pl.client_employee_ref) AS emp_id,
      coalesce(ts.leave_paid, (SELECT count(*) FROM timesheet_days d WHERE d.timesheet_id = ts.id AND d.kind IN ('leave', 'compoff') AND d.billed > 0)) AS leave_paid,
      coalesce(ts.leave_lop, (SELECT count(*) FROM timesheet_days d WHERE d.timesheet_id = ts.id AND d.kind IN ('leave', 'compoff') AND d.billed = 0)) AS leave_lop,
      pl.start_date, pl.role_title, pl.rate_unit, pl.bill_rate, pl.contract_id, pl.person_id, p.full_name
    FROM invoice_lines l LEFT JOIN timesheets ts ON ts.id = l.timesheet_id LEFT JOIN placements pl ON pl.id = l.placement_id
    LEFT JOIN persons p ON p.id = pl.person_id WHERE l.invoice_id = $1 ORDER BY l.id`, [id]);
  const contractIds = [...new Set(rows.map((r: any) => r.contract_id).filter(Boolean))];
  const contract = contractIds.length === 1 ? (await rowsOf(db, 'SELECT id, name, po_number FROM contracts WHERE id = $1', [contractIds[0]]))[0] ?? null : null;
  const ov: Record<string, any> = inv.overrides ?? {};
  const label = monYear(inv.period_start);

  const lines: LineState[] = rows.map((l: any) => {
    const month = l.ts_start ? monYear(l.ts_start) : label;
    const leaveLine = !!l.timesheet_id && l.kind !== 'overtime';
    const common = { contractor: l.full_name ?? '', role: l.role_title ?? '', doj: isoDay(l.start_date), description: l.description, rate: Number(l.rate),
      emp_id: l.emp_id ?? '', paid_leaves: leaveLine ? Number(l.leave_paid ?? 0) : 0, lop: leaveLine ? Number(l.leave_lop ?? 0) : 0, month, leave_line: leaveLine };
    let o: Record<string, any>;
    if (l.timesheet_id && l.unit === 'month') o = { ...common, uom: 'Working Days', base: Number(l.billable_days), qty: Number(l.days_worked), billing_note: `Billing for the month of ${month}` };
    else if (l.timesheet_id && l.kind === 'overtime') o = { ...common, uom: 'OT Hours', base: 1, qty: Number(l.qty), billing_note: `Overtime for the month of ${month}` };
    else if (l.timesheet_id) o = { ...common, uom: 'Hours', base: 1, qty: Number(l.qty), billing_note: `Billing for the month of ${month}` };
    else o = { ...common, uom: l.unit ?? '', base: 1, qty: Number(l.qty), billing_note: l.description };
    const lo: Record<string, any> = l.overrides ?? {};
    const values = { ...o, ...lo, rate: Number(l.rate), description: l.description, amount: Number(l.amount) };
    // the master value of a rate is the assignment's bill rate (base lines only); others are the rate first billed
    const original = { ...o, rate: l.kind === 'base' && l.placement_id && l.bill_rate != null && l.rate_unit === (l.unit === 'month' ? 'month' : 'hour') ? Number(l.bill_rate) : Number(l.rate) };
    const masters: LineState['masters'] = {};
    if (l.person_id) masters.contractor = { kind: 'person', id: l.person_id, name: l.full_name };
    if (l.placement_id) {
      const pn = `${l.full_name ?? 'Contractor'} – ${l.role_title ?? ''}`.trim();
      masters.role = { kind: 'placement', id: l.placement_id, name: pn };
      masters.doj = { kind: 'placement', id: l.placement_id, name: pn };
      masters.emp_id = { kind: 'placement', id: l.placement_id, name: pn };
      if (l.kind === 'base' && l.rate_unit === (l.unit === 'month' ? 'month' : 'hour')) masters.rate = { kind: 'placement', id: l.placement_id, name: pn };
    }
    return { id: l.id, kind: l.kind, timesheet_id: l.timesheet_id, placement_id: l.placement_id, person_id: l.person_id ?? null, values, original, masters, overrides: lo, rate_unit: l.rate_unit ?? null, unit: l.unit };
  });

  const addr = addressLines(client.billing_address);
  const original: Record<string, any> = {
    invoice_number: inv.number, invoice_date: isoDay(inv.issue_date), due_date: isoDay(inv.due_date), period_start: isoDay(inv.period_start), period_end: isoDay(inv.period_end),
    period_label: label, po_number: contract ? contract.po_number ?? '' : inv.po_number ?? '',
    client_name: client.legal_name || client.name, client_address: String(client.billing_address ?? '').split(/\r?\n/).map((x: string) => x.trim()).filter(Boolean).join(' '),
    client_address_1: addr[0], client_address_2: addr[1], client_address_3: addr[2],
    client_gstin: client.gstin ?? '', client_pan: client.pan ?? (client.gstin ? String(client.gstin).slice(2, 12) : ''),
    company_name: s.company_name, company_address: s.company_address, company_gstin: s.company_gstin,
    company_pan: s.company_pan || (s.company_gstin ? s.company_gstin.slice(2, 12) : ''),
    sac_code: s.sac_code, service_description: s.service_description, bank_name: s.bank_name, bank_account: s.bank_account, bank_ifsc: s.bank_ifsc,
  };
  const fields: Record<string, any> = { ...original, ...pickKnown(ov) };
  // the invoice's own columns are what the invoice says (the PO is the invoice's, the contract PO is only its master)
  Object.assign(fields, { invoice_number: inv.number, invoice_date: isoDay(inv.issue_date), due_date: isoDay(inv.due_date), period_start: isoDay(inv.period_start), period_end: isoDay(inv.period_end), po_number: inv.po_number ?? '' });
  if (!('client_address' in ov) && ADDRESS_KEYS.some((k) => k in ov)) fields.client_address = ADDRESS_KEYS.map((k) => fields[k]).filter(Boolean).join(' ');

  const gst = String(fields.client_gstin ?? '').trim().toUpperCase();
  const clientState = 'client_gstin' in ov ? (/^\d{2}/.test(gst) ? gst.slice(0, 2) : client.state_code ?? null) : (client.state_code ?? (client.gstin ? String(client.gstin).slice(0, 2) : null));
  const cg = String(fields.company_gstin ?? '').trim();
  const companyState = 'company_gstin' in ov && /^\d{2}/.test(cg) ? cg.slice(0, 2) : String(s.company_state_code);
  const state: InvoiceState = { inv, s, client, contract, fields, original, overrides: ov, lines, clientState, companyState, supplyType: client.gst_supply_type ?? 'B2B' };
  Object.assign(fields, deriveFields(state));
  return state;
}
const pickKnown = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([k]) => FIELD_DEFS[k] && !FIELD_DEFS[k].column && (!FIELD_DEFS[k].derived || k === 'period_label')));

/** Values worked out from the others: place of supply, tax labels, totals, words, column headings. */
export function deriveFields(st: Pick<InvoiceState, 'inv' | 's' | 'fields' | 'lines' | 'clientState' | 'supplyType'>) {
  const { inv, s, fields, lines } = st;
  const monthly = lines.some((l) => l.values.uom === 'Working Days') || !lines.length;
  const intra = Number(inv.igst) === 0 && Number(inv.cgst) + Number(inv.sgst) > 0;
  const label = fields.period_label || monYear(fields.period_start);
  const out: Record<string, any> = {
    place_of_supply: st.clientState ? GST_STATES[st.clientState] ?? st.clientState : '',
    reverse_charge: 'No',
    tax1_label: intra ? `CGST ${s.gst_rate / 2}%` : `IGST ${s.gst_rate}%`, tax1_rate: intra ? s.gst_rate / 2 : s.gst_rate,
    tax2_label: intra ? `SGST ${s.gst_rate / 2}%` : '', tax2_rate: intra ? s.gst_rate / 2 : null,
    subtotal: Number(inv.subtotal), cgst: Number(inv.cgst), sgst: Number(inv.sgst), igst: Number(inv.igst), total: Number(inv.total),
    total_in_words: inrInWords(Number(inv.total)),
    col_base: monthly ? `No. of working days - ${label}` : 'Billing Unit (hours)',
    col_rate: monthly ? 'Monthly Rate \n(in INR)' : 'Hourly Rate \n(in INR)',
    col_unit_rate: monthly ? 'Per Day Rate \n(in INR)' : 'Rate per Hour \n(in INR)',
    col_qty: monthly ? 'No. of Days Billed' : 'No. of Hours Billed',
  };
  if (!fields.period_label) out.period_label = label;
  return out;
}

/** Client and company values as this invoice has them (for the e-invoice JSON and the HTML invoice). */
export function applyOverrides(inv: any, s: any) {
  const ov: Record<string, any> = inv.overrides ?? {};
  const out = { inv: { ...inv }, s: { ...s } };
  if ('client_name' in ov) out.inv.legal_name = ov.client_name;
  if ('client_gstin' in ov) { out.inv.gstin = ov.client_gstin; if (/^\d{2}/.test(String(ov.client_gstin))) out.inv.state_code = String(ov.client_gstin).slice(0, 2); }
  if ('client_pan' in ov) out.inv.pan = ov.client_pan;
  if ('client_address' in ov) out.inv.billing_address = ov.client_address;
  else if (ADDRESS_KEYS.some((k) => k in ov)) { const a = addressLines(inv.billing_address); out.inv.billing_address = ADDRESS_KEYS.map((k, i) => (k in ov ? ov[k] : a[i])).filter(Boolean).join('\n'); }
  for (const k of ['company_name', 'company_address', 'company_gstin', 'company_pan', 'sac_code', 'service_description', 'bank_name', 'bank_account', 'bank_ifsc']) if (k in ov) out.s[k] = ov[k];
  if ('company_gstin' in ov && /^\d{2}/.test(String(ov.company_gstin))) out.s.company_state_code = String(ov.company_gstin).slice(0, 2);
  return out;
}

/** The wording around the line values that the particulars sentence uses. */
export function lineTexts(v: Record<string, any>) {
  const num = (x: any) => String(Number(x) || 0);
  const emp = String(v.emp_id ?? '').trim();
  const note = String(v.billing_note ?? '').trim().replace(/\.$/, '');
  return {
    emp_id_part: emp ? `EMPID: ${emp}, ` : '',
    billing_text: v.leave_line ? `${note}. (${num(v.paid_leaves)} - Paid Leave(s), ${num(v.lop)} - LOP)` : `${note}.`,
  };
}
