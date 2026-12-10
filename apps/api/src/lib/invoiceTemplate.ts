/** Invoices as Excel (and PDF) from the master template or a client's own template. */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { q, one, insert } from '../db/index.js';
import { getSettings } from './settings.js';
import { saveFile, readFile } from './storage.js';
import { qrPng } from './einvoice.js';
import { fillTemplate, sanitizeTemplate, listPlaceholders, inrInWords, type Value } from './xlsxTemplate.js';

const run = promisify(execFile);
export const BUILTIN_TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates/invoice-master.xlsx');

export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur',
  '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa',
  '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana',
  '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '96': 'Outside India',
};

/** Everything a template can use. Shown on the Settings screen as the placeholder reference. */
export const PLACEHOLDER_HELP: { key: string; label: string }[] = [
  { key: 'invoice_number', label: 'Invoice number, e.g. SD/26-27/038' },
  { key: 'invoice_date', label: 'Issue date (Excel date)' },
  { key: 'due_date', label: 'Due date (Excel date)' },
  { key: 'period_label', label: 'Billing month, e.g. Nov 2026' },
  { key: 'period_start / period_end', label: 'Billing period dates' },
  { key: 'po_number', label: 'Client PO number' },
  { key: 'client_name', label: 'Client legal name' },
  { key: 'client_address_1 / _2 / _3', label: 'Client billing address lines' },
  { key: 'client_address', label: 'Client billing address in one cell' },
  { key: 'client_gstin / client_pan', label: 'Client GSTIN and PAN' },
  { key: 'place_of_supply', label: 'Client state, from its GSTIN' },
  { key: 'reverse_charge', label: 'Whether tax is payable on reverse charge: No' },
  { key: 'company_name / company_address', label: 'Your company' },
  { key: 'company_gstin / company_pan', label: 'Your GSTIN and PAN' },
  { key: 'sac_code / service_description', label: 'SAC code and service description' },
  { key: 'tax1_label / tax1_rate', label: 'IGST 18% (inter-state) or CGST 9% (same state)' },
  { key: 'tax2_label / tax2_rate', label: 'SGST 9% (same state); blank for IGST' },
  { key: 'subtotal / cgst / sgst / igst / total', label: 'Amounts, if you prefer values to formulas' },
  { key: 'total_in_words', label: 'Rupees Three Lakh … Only' },
  { key: 'bank_name / bank_account / bank_ifsc', label: 'Your bank details' },
  { key: 'col_base / col_rate / col_unit_rate / col_qty', label: 'Column headings that switch between monthly and hourly billing' },
  { key: 'einvoice_qr', label: 'e-Invoice QR code: put it alone in the cell where the QR should start (about 1.4 inch square). Without it the QR goes at the top right.' },
  { key: 'irn / ack_no / ack_date', label: 'e-Invoice IRN, acknowledgement number and date. Without them they are printed under the invoice.' },
  { key: 'line.no', label: 'Line number (line row)' },
  { key: 'line.contractor / line.role / line.doj', label: 'Contractor, role, date of joining (line row)' },
  { key: 'line.billing_note', label: 'Billing for the month of Nov 2026 / Overtime … (line row)' },
  { key: 'line.description', label: 'Full line description (line row)' },
  { key: 'line.uom', label: 'Working Days / Hours / OT Hours (line row)' },
  { key: 'line.base', label: 'Working days in the month; 1 for hourly (line row)' },
  { key: 'line.rate', label: 'Monthly or hourly rate (line row)' },
  { key: 'line.qty', label: 'Days or hours billed (line row)' },
  { key: 'line.amount', label: 'Line value (line row)' },
];

const toDate = (d: any): Date | null => (d ? new Date(String(d).slice(0, 10) + 'T00:00:00Z') : null);
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monYear = (d: Date) => `${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const dmy = (d: Date | null) => (d ? `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}` : '');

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

export async function invoiceTemplateData(id: number) {
  const s = await getSettings();
  const inv = await one(`SELECT i.*, c.name AS client, c.legal_name, c.gstin, c.pan, c.state_code, c.billing_address, c.invoice_template_id
    FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [id]);
  if (!inv) throw new Error('invoice not found');
  const rows = await q(`SELECT l.*, ts.days_worked, ts.billable_days, ts.hours, ts.ot_hours, ts.period_start AS ts_start,
      pl.start_date, pl.role_title, pl.rate_unit, p.full_name
    FROM invoice_lines l LEFT JOIN timesheets ts ON ts.id = l.timesheet_id LEFT JOIN placements pl ON pl.id = l.placement_id
    LEFT JOIN persons p ON p.id = pl.person_id WHERE l.invoice_id = $1 ORDER BY l.id`, [id]);
  const period = toDate(inv.period_start)!;
  const label = monYear(period);
  const lines = rows.map((l, i) => {
    const month = l.ts_start ? monYear(toDate(l.ts_start)!) : label;
    const common = { no: i + 1, contractor: l.full_name ?? '', role: l.role_title ?? '', doj: dmy(toDate(l.start_date)), description: l.description, amount: Number(l.amount) };
    if (l.timesheet_id && l.unit === 'month') return { ...common, uom: 'Working Days', base: Number(l.billable_days), rate: Number(l.rate), qty: Number(l.days_worked), billing_note: `Billing for the month of ${month}` };
    if (l.timesheet_id && l.kind === 'overtime') return { ...common, uom: 'OT Hours', base: 1, rate: Number(l.rate), qty: Number(l.qty), billing_note: `Overtime for the month of ${month}` };
    if (l.timesheet_id) return { ...common, uom: 'Hours', base: 1, rate: Number(l.rate), qty: Number(l.qty), billing_note: `Billing for the month of ${month}` };
    return { ...common, uom: l.unit ?? '', base: 1, rate: Number(l.rate), qty: Number(l.qty), billing_note: l.description };
  });
  const monthly = lines.some((l) => l.uom === 'Working Days') || !lines.length;
  const intra = Number(inv.igst) === 0 && Number(inv.cgst) + Number(inv.sgst) > 0;
  const state = (inv.state_code ?? String(inv.gstin ?? '').slice(0, 2)) || null;
  const addr = addressLines(inv.billing_address);
  const fields: Record<string, Value> = {
    invoice_number: inv.number, invoice_date: toDate(inv.issue_date), due_date: toDate(inv.due_date),
    period_label: label, period_start: toDate(inv.period_start), period_end: toDate(inv.period_end), po_number: inv.po_number ?? '',
    client_name: inv.legal_name || inv.client, client_address: addr.filter(Boolean).join(' '),
    client_address_1: addr[0], client_address_2: addr[1], client_address_3: addr[2],
    client_gstin: inv.gstin ?? '', client_pan: inv.pan ?? (inv.gstin ? String(inv.gstin).slice(2, 12) : ''),
    place_of_supply: state ? GST_STATES[state] ?? state : '',
    reverse_charge: 'No', // forward charge: you charge and pay the GST (the e-invoice says RegRev N)
    company_name: s.company_name, company_address: s.company_address, company_gstin: s.company_gstin,
    company_pan: s.company_pan || (s.company_gstin ? s.company_gstin.slice(2, 12) : ''),
    sac_code: s.sac_code, service_description: s.service_description,
    tax1_label: intra ? `CGST ${s.gst_rate / 2}%` : `IGST ${s.gst_rate}%`, tax1_rate: intra ? s.gst_rate / 2 : s.gst_rate,
    tax2_label: intra ? `SGST ${s.gst_rate / 2}%` : '', tax2_rate: intra ? s.gst_rate / 2 : null,
    subtotal: Number(inv.subtotal), cgst: Number(inv.cgst), sgst: Number(inv.sgst), igst: Number(inv.igst), total: Number(inv.total),
    total_in_words: inrInWords(Number(inv.total)),
    bank_name: s.bank_name, bank_account: s.bank_account, bank_ifsc: s.bank_ifsc,
    col_base: monthly ? `No. of working days - ${label}` : 'Billing Unit (hours)',
    col_rate: monthly ? 'Monthly Rate \n(in INR)' : 'Hourly Rate \n(in INR)',
    col_unit_rate: monthly ? 'Per Day Rate \n(in INR)' : 'Rate per Hour \n(in INR)',
    col_qty: monthly ? 'No. of Days Billed' : 'No. of Hours Billed',
  };
  const e = inv.einv_status === 'registered' && inv.irn ? await one('SELECT signed_qr FROM invoice_einvoice WHERE invoice_id = $1', [id]) : null;
  const ack = inv.ack_date ? new Date(inv.ack_date) : null;
  const ackText = ack ? ack.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  Object.assign(fields, { irn: e ? inv.irn : '', ack_no: e ? inv.ack_no ?? '' : '', ack_date: e ? ackText : '' });
  return { inv, fields, lines, signedQr: (e?.signed_qr as string | undefined) ?? null };
}

/** Client's own template if set, else the master. */
export async function templateFor(clientId: number) {
  const t = await one(`SELECT t.* FROM invoice_templates t WHERE t.id = (SELECT invoice_template_id FROM clients WHERE id = $1)`, [clientId])
    ?? await one(`SELECT * FROM invoice_templates WHERE is_master`);
  return t;
}
export async function templateBytes(t: any | null): Promise<Buffer> {
  return t?.storage_path ? readFile(t.storage_path) : fs.readFile(BUILTIN_TEMPLATE);
}

const fileBase = (inv: any, d: Record<string, Value>) =>
  `Invoice ${inv.number} ${d.client_name}`.replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/\s+/g, ' ').trim();

export async function renderInvoiceXlsx(id: number) {
  const { inv, fields, lines, signedQr } = await invoiceTemplateData(id);
  const t = await templateFor(inv.client_id);
  const einv = signedQr ? {
    images: { einvoice_qr: { png: await qrPng(signedQr), inches: 1.8, name: 'e-Invoice QR' } },
    imageFallbackTopRight: ['einvoice_qr'],
    appendText: { lines: [`e-Invoice IRN: ${fields.irn}`, `Ack No: ${fields.ack_no}    Ack Date: ${fields.ack_date}`], unlessKeys: ['irn'] },
  } : {};
  const buf = await fillTemplate(await templateBytes(t), { fields, lines, ...einv });
  return { buf, filename: `${fileBase(inv, fields)}.xlsx`, template: t?.name ?? 'built-in' };
}

/** Keep pictures sharp in the PDF: by default LibreOffice shrinks them to 300 dpi and JPEG-compresses them,
 *  which smudges the dense e-invoice QR code past what a scanner can read. */
const PDF_FILTER = 'pdf:calc_pdf_Export:' + JSON.stringify({ ReduceImageResolution: { type: 'boolean', value: 'false' }, UseLosslessCompression: { type: 'boolean', value: 'true' } });

/** PDF through LibreOffice (installed in the API image). Null when it is not available. */
export async function renderInvoicePdf(id: number) {
  const x = await renderInvoiceXlsx(id);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rax-inv-'));
  try {
    const src = path.join(dir, 'invoice.xlsx');
    await fs.writeFile(src, x.buf);
    await run('soffice', ['--headless', '--norestore', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', PDF_FILTER, '--outdir', dir, src], { timeout: 90_000 });
    return { buf: await fs.readFile(path.join(dir, 'invoice.pdf')), filename: x.filename.replace(/\.xlsx$/, '.pdf') };
  } catch (e: any) {
    if (e.code === 'ENOENT') return null;
    throw e;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- template library
export async function listTemplates() {
  return q(`SELECT t.id, t.name, t.is_master, t.storage_path IS NULL AS built_in, t.placeholders, t.created_at,
      (SELECT coalesce(json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.name), '[]') FROM clients c WHERE c.invoice_template_id = t.id) AS clients
    FROM invoice_templates t ORDER BY t.is_master DESC, t.name`);
}

export async function uploadTemplate(name: string, filename: string, raw: Buffer, userId?: number) {
  if (!/\.xlsx$/i.test(filename)) throw new Error('Upload an Excel .xlsx file (save .xls files as .xlsx first)');
  let buf: Buffer;
  try { buf = await sanitizeTemplate(raw); } catch { throw new Error('That file could not be read as an Excel workbook'); }
  const ph = await listPlaceholders(buf);
  if (!ph.fields.length && !ph.lineFields.length) throw new Error('No {{placeholders}} found. Download the master template to see how fields are marked, e.g. {{invoice_number}} and {{line.contractor}}.');
  const storage_path = await saveFile('templates', filename, buf);
  const t = await insert('invoice_templates', { name: name || filename.replace(/\.xlsx$/i, ''), storage_path, placeholders: ph, uploaded_by: userId ?? null });
  return { ...t, warnings: templateWarnings(ph) };
}

export function templateWarnings(ph: { fields: string[]; lineFields: string[] }) {
  const w: string[] = [];
  if (!ph.fields.includes('invoice_number')) w.push('No {{invoice_number}} cell.');
  if (!ph.lineFields.length) w.push('No line row: put {{line.…}} placeholders in the first row of the line table so each contractor gets a row.');
  if (!ph.fields.some((f) => f.startsWith('tax1_') || ['igst', 'cgst'].includes(f))) w.push('No tax cells ({{tax1_label}} / {{tax1_rate}}).');
  return w;
}

export async function setMaster(id: number) {
  const t = await one('SELECT * FROM invoice_templates WHERE id = $1', [id]);
  if (!t) throw new Error('template not found');
  await q('UPDATE invoice_templates SET is_master = false WHERE is_master AND id <> $1', [id]);
  await q('UPDATE invoice_templates SET is_master = true WHERE id = $1', [id]);
  await q('UPDATE clients SET invoice_template_id = NULL WHERE invoice_template_id = $1', [id]); // master needs no override
  return t;
}

export async function deleteTemplate(id: number) {
  const t = await one('SELECT * FROM invoice_templates WHERE id = $1', [id]);
  if (!t) throw new Error('template not found');
  if (t.is_master) throw new Error('Make another template the master before deleting this one');
  if (!t.storage_path) throw new Error('The built-in template cannot be deleted');
  await q('DELETE FROM invoice_templates WHERE id = $1', [id]); // clients using it fall back to the master
  return { ok: true };
}

/** Sample invoice from a template, to check an upload before using it. */
export async function previewTemplate(id: number) {
  const t = await one('SELECT * FROM invoice_templates WHERE id = $1', [id]);
  if (!t) throw new Error('template not found');
  const fields: Record<string, Value> = {
    invoice_number: 'SD/26-27/001', invoice_date: new Date(), due_date: new Date(Date.now() + 30 * 864e5), period_label: monYear(new Date()),
    client_name: 'Sample Client Pvt Ltd', client_address_1: '4th Floor, Example Towers,', client_address_2: 'Sector 126, Noida,', client_address_3: 'Uttar Pradesh, India 201313',
    client_address: '4th Floor, Example Towers, Sector 126, Noida, Uttar Pradesh 201313', client_gstin: '09AAAAA0000A1Z5', client_pan: 'AAAAA0000A', place_of_supply: 'Uttar Pradesh',
    ...(await (async () => { const s = await getSettings(); return { company_name: s.company_name, company_address: s.company_address, company_gstin: s.company_gstin, company_pan: s.company_pan, sac_code: s.sac_code, service_description: s.service_description, bank_name: s.bank_name, bank_account: s.bank_account, bank_ifsc: s.bank_ifsc }; })()),
    tax1_label: 'IGST 18%', tax1_rate: 18, tax2_label: '', tax2_rate: null, subtotal: 270750, igst: 48735, cgst: 0, sgst: 0, total: 319485, total_in_words: inrInWords(319485),
    col_base: `No. of working days - ${monYear(new Date())}`, col_rate: 'Monthly Rate \n(in INR)', col_unit_rate: 'Per Day Rate \n(in INR)', col_qty: 'No. of Days Billed',
  };
  const lines = [{ no: 1, contractor: 'Sample Contractor', role: 'Developer', doj: '17-Mar-2026', billing_note: `Billing for the month of ${monYear(new Date())}`, description: 'Sample line', uom: 'Working Days', base: 20, rate: 285000, qty: 19, amount: 270750 }];
  return { buf: await fillTemplate(await templateBytes(t), { fields, lines }), filename: `Sample - ${t.name}.xlsx` };
}
