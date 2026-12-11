/**
 * GST e-invoicing (FORM GST INV-01, schema 1.1).
 *
 * Flow: the app prepares the e-invoice JSON for an issued invoice and checks it against the schema rules the
 * Invoice Registration Portal (IRP) applies. The JSON is uploaded on an IRP (einvoice1..6.gst.gov.in, bulk upload)
 * or through the company's GSP. The IRP's answer (IRN, Ack No, Ack Date, Signed QR Code) is then imported here,
 * matched to the invoice, and the signed QR is printed on the invoice (Rule 46). Cancelling an IRN is allowed on
 * the IRP within 24 hours; after that a credit note is needed.
 */
import { config } from '../config.js';
import { IrpError as IrpApiError, irpActive, generateIrn, irnByDocument, cancelIrn, type IrnResult } from './irp.js';
import QRCode from 'qrcode';
import JSZip from 'jszip';
import { q, one } from '../db/index.js';
import { getSettings } from './settings.js';
import { GST_STATES, applyOverrides } from './invoiceData.js';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const yes = (v: any) => v === true || /^(yes|true|1|on)$/i.test(String(v ?? ''));

export const SUPPLY_TYPES: Record<string, string> = {
  B2B: 'Business (registered client in India)',
  SEZWP: 'SEZ unit, with IGST paid',
  SEZWOP: 'SEZ unit, without IGST (under LUT)',
  EXPWP: 'Export, with IGST paid',
  EXPWOP: 'Export, without IGST (under LUT)',
  DEXP: 'Deemed export',
};
export const CANCEL_REASONS: Record<string, string> = { '1': 'Duplicate', '2': 'Data entry mistake', '3': 'Order cancelled', '4': 'Others' };
const EXPORT = (t: string) => t === 'EXPWP' || t === 'EXPWOP';
const WITHOUT_TAX = (t: string) => t === 'SEZWOP' || t === 'EXPWOP';
const GST_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

// ---------------------------------------------------------------- field checks
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** GSTIN shape plus its check character (mod-36), which catches most typos. */
export function gstinProblem(g: string | null | undefined): string | null {
  const v = String(g ?? '').trim().toUpperCase();
  if (!v) return 'is missing';
  if (!/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{1}[0-9A-Z]{1}[0-9A-Z]{1}$/.test(v)) return 'must be 15 letters and digits';
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v) && !/^[0-9]{4}[A-Z]{3}[0-9]{5}[UO]N[A-Z0-9]$/.test(v)) return 'does not look like a GSTIN (e.g. 29AAACV1234F1Z5)';
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = GSTIN_CHARS.indexOf(v[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  if (GSTIN_CHARS[(36 - (sum % 36)) % 36] !== v[14]) return 'has a wrong check digit (last character): check it for a typo';
  if (!GST_STATES[v.slice(0, 2)]) return `starts with an unknown state code ${v.slice(0, 2)}`;
  return null;
}

/** First two PIN digits -> GST state codes they can belong to (approximate; used for warnings only). */
const PIN_STATES: Record<string, string[]> = {
  '11': ['07'], '12': ['06'], '13': ['06', '03'], '14': ['03'], '15': ['03'], '16': ['03', '04', '06'], '17': ['02'], '18': ['01'], '19': ['01', '38'],
  '20': ['09'], '21': ['09'], '22': ['09'], '23': ['09'], '24': ['09', '05'], '25': ['09'], '26': ['09', '05'], '27': ['09'], '28': ['09'],
  '30': ['08'], '31': ['08'], '32': ['08'], '33': ['08'], '34': ['08'], '36': ['24'], '37': ['24'], '38': ['24'], '39': ['24', '26'],
  '40': ['27', '30'], '41': ['27'], '42': ['27'], '43': ['27'], '44': ['27'], '45': ['23'], '46': ['23'], '47': ['23'], '48': ['23'], '49': ['22'],
  '50': ['36', '37'], '51': ['37', '36'], '52': ['37'], '53': ['37'], '56': ['29'], '57': ['29'], '58': ['29'], '59': ['29'],
  '60': ['33', '34'], '61': ['33'], '62': ['33'], '63': ['33'], '64': ['33'], '67': ['32', '34'], '68': ['32', '31'], '69': ['32'],
  '70': ['19'], '71': ['19'], '72': ['19'], '73': ['19', '11'], '74': ['19', '35'], '75': ['21'], '76': ['21'], '77': ['21'],
  '78': ['18', '12', '13', '14', '15', '16', '17'], '79': ['12', '13', '14', '15', '16', '17', '18'],
  '80': ['10'], '81': ['10', '20'], '82': ['20', '10'], '83': ['20'], '84': ['10'], '85': ['10', '20'],
};
export const pinFromText = (t: string | null | undefined) => /(?<!\d)([1-9]\d{5})(?!\d)/.exec(String(t ?? ''))?.[1] ?? null;

/** Address text -> up to two lines of at most 100 characters, without the PIN and city at the end. */
function addressParts(addr: string | null | undefined, drop: (string | null | undefined)[]): [string, string | undefined] {
  let text = String(addr ?? '').replace(/\r?\n/g, ', ').replace(/\s+/g, ' ').replace(/,\s*,/g, ',').trim();
  for (const d of drop) if (d) text = text.replace(new RegExp(`[,\\s-]*${d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'), '').trim();
  text = text.replace(/[,\s-]+$/, '');
  if (text.length <= 100) return [text, undefined];
  const cut = text.lastIndexOf(',', 100) > 40 ? text.lastIndexOf(',', 100) : text.lastIndexOf(' ', 100);
  return [text.slice(0, cut).replace(/[,\s]+$/, ''), text.slice(cut + 1).trim().slice(0, 100) || undefined];
}
/** Best guess at the city from an address: the last part that is not a state, PIN or country. */
function cityFrom(addr: string | null | undefined): string | null {
  const states = new Set(Object.values(GST_STATES).map((s) => s.toLowerCase()));
  const parts = String(addr ?? '').split(/[\n,]/).map((s) => s.replace(/(?<!\d)[1-9]\d{5}(?!\d)/, '').replace(/[-–]\s*$/, '').trim()).filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i]; if (!states.has(p.toLowerCase()) && !/^india$/i.test(p) && /[a-z]{3}/i.test(p)) return p.slice(0, 50); }
  return null;
}
const dmy = (d: any) => { const s = String(d instanceof Date ? d.toISOString() : d).slice(0, 10); return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; };
const isoDay = (d: any) => String(d instanceof Date ? d.toISOString() : d).slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const todayIST = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);

export interface Issue { field: string; message: string; fix?: 'settings' | 'client' | 'invoice' }

/** Last day the IRP accepts the invoice for taxpayers under the 30-day rule (AATO of ₹10 crore and above). */
export const reportBy = (issueDate: any) => addDays(isoDay(issueDate), 29);
/** IRN cancellation is only possible on the IRP within 24 hours of the acknowledgement. */
export const cancelBy = (ackDate: any) => (ackDate ? new Date(new Date(ackDate).getTime() + 24 * 36e5) : null);

// ---------------------------------------------------------------- building the INV-01 JSON
export async function buildEInvoice(invoiceId: number) {
  const raw = await one(`SELECT i.*, c.name AS client, c.legal_name, c.gstin, c.state_code, c.billing_address, c.billing_city, c.billing_pincode, c.gst_supply_type
    FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [invoiceId]);
  if (!raw) throw new Error('invoice not found');
  const { inv, s } = applyOverrides(raw, await getSettings()) as { inv: any; s: any }; // values changed on this invoice only
  const lines = await q('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY id', [invoiceId]);
  const errors: Issue[] = [], warnings: Issue[] = [];
  const err = (field: string, message: string, fix?: Issue['fix']) => errors.push({ field, message, fix });
  const warn = (field: string, message: string, fix?: Issue['fix']) => warnings.push({ field, message, fix });
  const supTyp = inv.gst_supply_type ?? 'B2B';
  const exp = EXPORT(supTyp);

  // the document
  if (inv.status === 'draft') err('status', 'Issue the invoice first: issuing sets the invoice date that is registered on the IRP', 'invoice');
  if (inv.status === 'cancelled') err('status', 'This invoice is cancelled');
  const docNo = String(inv.number ?? '');
  if (docNo.length > 16) err('DocDtls.No', `Invoice number "${docNo}" is ${docNo.length} characters; the IRP allows 16. Shorten the number format in Settings.`, 'settings');
  if (!/^[A-Za-z1-9][A-Za-z0-9/-]*$/.test(docNo)) err('DocDtls.No', `Invoice number "${docNo}" may only use letters, digits, / and -, and cannot start with 0, / or -`, 'settings');
  const today = todayIST();
  if (isoDay(inv.issue_date) > today) err('DocDtls.Dt', 'The invoice date is in the future');
  const lastDay = reportBy(inv.issue_date);
  if (today > lastDay) (yes(s.einvoice_30_day_limit) ? err : warn)('DocDtls.Dt', `The invoice is dated ${dmy(inv.issue_date)}: taxpayers with turnover of ₹10 crore or more can only register invoices up to 30 days old (last day was ${dmy(lastDay)}).${yes(s.einvoice_30_day_limit) ? ' Issue a fresh invoice instead.' : ''}`);

  // supplier (you)
  const sg = String(s.company_gstin ?? '').trim().toUpperCase();
  const sgP = gstinProblem(sg); if (sgP) err('SellerDtls.Gstin', `Your GSTIN ${sgP}`, 'settings');
  const sStcd = sg.slice(0, 2) || String(s.company_state_code ?? '');
  if (sg && s.company_state_code && sg.slice(0, 2) !== String(s.company_state_code).padStart(2, '0')) err('SellerDtls.Stcd', `GST state code in Settings (${s.company_state_code}) does not match your GSTIN (${sg.slice(0, 2)})`, 'settings');
  const sPin = String(s.company_pincode || pinFromText(s.company_address) || '');
  const sLoc = String(s.company_city || cityFrom(s.company_address) || '');
  if (!/^[1-9]\d{5}$/.test(sPin)) err('SellerDtls.Pin', 'Add your 6-digit PIN code in Settings', 'settings');
  else if (PIN_STATES[sPin.slice(0, 2)] && !PIN_STATES[sPin.slice(0, 2)].includes(sStcd)) warn('SellerDtls.Pin', `Your PIN ${sPin} does not look like it is in ${GST_STATES[sStcd] ?? sStcd}; the IRP rejects a PIN from another state`, 'settings');
  if (sLoc.length < 3) err('SellerDtls.Loc', 'Add your city in Settings', 'settings');
  const [sA1, sA2] = addressParts(s.company_address, [sPin, 'India', GST_STATES[sStcd], sLoc]);
  if (sA1.length < 1) err('SellerDtls.Addr1', 'Add your address in Settings', 'settings');
  const sLgl = String(s.company_legal_name || s.company_name || '').trim();
  if (sLgl.length < 3) err('SellerDtls.LglNm', 'Add your legal (registered) name in Settings', 'settings');
  const sPh = String(s.company_phone ?? '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  const sEm = String(s.company_email ?? '').trim();

  // recipient (client)
  const bg = String(inv.gstin ?? '').trim().toUpperCase();
  if (!exp) {
    const p = gstinProblem(bg);
    if (p) err('BuyerDtls.Gstin', `${inv.client}'s GSTIN ${p}. e-Invoices are only for registered clients (B2B); for an unregistered client issue a normal invoice.`, 'client');
    if (bg && bg === sg) err('BuyerDtls.Gstin', 'The client GSTIN is the same as yours');
  }
  const bStcd = exp ? '96' : (bg.slice(0, 2) || String(inv.state_code ?? ''));
  if (!exp && inv.state_code && bg && String(inv.state_code).padStart(2, '0') !== bg.slice(0, 2)) warn('BuyerDtls.Stcd', `The client's state code (${inv.state_code}) differs from its GSTIN (${bg.slice(0, 2)}); the GSTIN is used`, 'client');
  const bPin = exp ? '999999' : String(inv.billing_pincode || pinFromText(inv.billing_address) || '');
  const bLoc = String(inv.billing_city || cityFrom(inv.billing_address) || '');
  if (!exp && !/^[1-9]\d{5}$/.test(bPin)) err('BuyerDtls.Pin', `Add ${inv.client}'s 6-digit billing PIN code`, 'client');
  else if (!exp && PIN_STATES[bPin.slice(0, 2)] && !PIN_STATES[bPin.slice(0, 2)].includes(bStcd)) warn('BuyerDtls.Pin', `${inv.client}'s PIN ${bPin} does not look like it is in ${GST_STATES[bStcd] ?? bStcd}; the IRP rejects a PIN from another state`, 'client');
  if (bLoc.length < 3) err('BuyerDtls.Loc', `Add ${inv.client}'s billing city`, 'client');
  const [bA1, bA2] = addressParts(inv.billing_address, [bPin, 'India', GST_STATES[bStcd], bLoc]);
  if (!bA1) err('BuyerDtls.Addr1', `Add ${inv.client}'s billing address`, 'client');
  const bLgl = String(inv.legal_name || inv.client || '').trim();
  if (bLgl.length < 3) err('BuyerDtls.LglNm', `Add ${inv.client}'s legal name`, 'client');

  // tax treatment must agree with the place of supply
  const cgst = Number(inv.cgst), sgst = Number(inv.sgst), igst = Number(inv.igst), sub = Number(inv.subtotal), total = Number(inv.total);
  const intra = !exp && !supTyp.startsWith('SEZ') && bStcd === sStcd;
  if (WITHOUT_TAX(supTyp) && cgst + sgst + igst > 0) err('ItemList', `${SUPPLY_TYPES[supTyp]}: the invoice must not charge GST. Cancel it and run invoicing again so it is created without tax.`, 'invoice');
  else if (!WITHOUT_TAX(supTyp)) {
    if (intra && igst > 0) err('ItemList', 'The client is in your state, so CGST + SGST apply, but this invoice charges IGST. Cancel it and run invoicing again.', 'invoice');
    if (!intra && cgst + sgst > 0) err('ItemList', `${supTyp.startsWith('SEZ') ? 'Supplies to an SEZ' : 'The client is in another state, so it'} must carry IGST, but this invoice charges CGST + SGST. Cancel it and run invoicing again.`, 'invoice');
  }
  const taxTotal = cgst + sgst + igst;
  const rate = WITHOUT_TAX(supTyp) ? 0 : sub > 0 ? Math.round((taxTotal / sub) * 10000) / 100 : Number(s.gst_rate);
  const gstRt = GST_RATES.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a), 18);
  if (Math.abs(gstRt - rate) > 0.05) err('ItemList.GstRt', `The tax on this invoice works out to ${rate}%, which is not a GST rate`, 'invoice');
  if (!lines.length) err('ItemList', 'The invoice has no lines');
  const hsn = String(s.sac_code ?? '').trim();
  if (!/^99\d{4}$/.test(hsn)) err('ItemList.HsnCd', `SAC code "${hsn}" must be 6 digits starting with 99 for services`, 'settings');

  // items: per-line tax, with rounding paise moved to the last line so the totals match the invoice exactly
  const items = lines.map((l: any, i: number) => {
    const amt = r2(Number(l.amount)), qty = Number(l.qty), unit = Number(l.rate);
    const exact = Math.abs(r2(qty * unit) - amt) <= 0.01 && qty > 0;
    const taxIgst = intra ? 0 : r2(amt * gstRt / 100);
    const half = intra ? r2(amt * gstRt / 200) : 0;
    return {
      SlNo: String(i + 1), PrdDesc: String(l.description || s.service_description || 'Services').replace(/\s+/g, ' ').slice(0, 300), IsServc: 'Y', HsnCd: hsn,
      Qty: exact ? r3(qty) : 1, Unit: 'OTH', UnitPrice: exact ? r3(unit) : amt, TotAmt: amt, Discount: 0, AssAmt: amt,
      GstRt: gstRt, IgstAmt: taxIgst, CgstAmt: half, SgstAmt: half, CesRt: 0, CesAmt: 0, CesNonAdvlAmt: 0, StateCesRt: 0, StateCesAmt: 0, StateCesNonAdvlAmt: 0, OthChrg: 0,
      TotItemVal: 0,
    };
  });
  if (items.length) {
    const last = items[items.length - 1];
    const sum = (k: 'IgstAmt' | 'CgstAmt' | 'SgstAmt') => r2(items.reduce((a, it) => a + it[k], 0));
    for (const [k, want] of [['IgstAmt', igst], ['CgstAmt', cgst], ['SgstAmt', sgst]] as const) {
      const diff = r2(want - sum(k));
      if (Math.abs(diff) > 1) err('ItemList', `The invoice's ${k.replace('Amt', '').toUpperCase()} (${want}) does not match ${gstRt}% of the lines (${sum(k)})`, 'invoice');
      else last[k] = r2(last[k] + diff);
    }
    for (const it of items) it.TotItemVal = r2(it.AssAmt + it.IgstAmt + it.CgstAmt + it.SgstAmt);
    const assSum = r2(items.reduce((a, it) => a + it.AssAmt, 0));
    if (Math.abs(assSum - sub) > 0.01) err('ValDtls.AssVal', `The lines add up to ${assSum} but the invoice subtotal is ${sub}`, 'invoice');
  }
  const itemTotal = r2(items.reduce((a, it) => a + it.TotItemVal, 0));
  const rnd = r2(total - itemTotal);
  if (Math.abs(rnd) > 1) err('ValDtls.TotInvVal', `The invoice total (${total}) does not equal the lines plus tax (${itemTotal})`, 'invoice');

  const po = String(inv.po_number ?? '').trim();
  const payload: any = {
    Version: String(s.einvoice_schema_version || '1.1'),
    TranDtls: { TaxSch: 'GST', SupTyp: supTyp, RegRev: 'N', EcmGstin: null, IgstOnIntra: 'N' },
    DocDtls: { Typ: 'INV', No: docNo, Dt: dmy(inv.issue_date) },
    SellerDtls: { Gstin: sg, LglNm: sLgl.slice(0, 100), TrdNm: String(s.company_name || sLgl).slice(0, 100), Addr1: sA1.slice(0, 100), ...(sA2 ? { Addr2: sA2 } : {}), Loc: sLoc.slice(0, 50), Pin: Number(sPin) || null, Stcd: sStcd,
      ...(sPh.length >= 6 && sPh.length <= 12 ? { Ph: sPh } : {}), ...(/^\S+@\S+\.\S+$/.test(sEm) ? { Em: sEm.slice(0, 100) } : {}) },
    BuyerDtls: { Gstin: exp ? 'URP' : bg, LglNm: bLgl.slice(0, 100), TrdNm: String(inv.client || bLgl).slice(0, 100), Pos: exp ? '96' : bStcd, Addr1: bA1.slice(0, 100), ...(bA2 ? { Addr2: bA2 } : {}), Loc: bLoc.slice(0, 50), Pin: Number(bPin) || null, Stcd: bStcd },
    ItemList: items,
    ValDtls: { AssVal: r2(sub), CgstVal: r2(cgst), SgstVal: r2(sgst), IgstVal: r2(igst), CesVal: 0, StCesVal: 0, Discount: 0, OthChrg: 0, RndOffAmt: rnd, TotInvVal: r2(total) },
    RefDtls: {
      InvRm: `Services for ${dmy(inv.period_start)} to ${dmy(inv.period_end)}${po && po.length > 16 ? ` · PO ${po}` : ''}`.slice(0, 100),
      DocPerdDtls: { InvStDt: dmy(inv.period_start), InvEndDt: dmy(inv.period_end) },
      ...(po && po.length <= 16 ? { ContrDtls: [{ PORefr: po }] } : {}),
    },
  };
  if (exp) warn('ExpDtls', 'Export invoice: add the foreign currency and country on the IRP if your GSP or the portal asks for them');
  return { invoice: inv, payload, errors, warnings, reportBy: lastDay, applies30Day: yes(s.einvoice_30_day_limit) };
}

// ---------------------------------------------------------------- reading the IRP's answer
/** Decode (not verify) a JWT from the IRP: SignedQRCode / SignedInvoice. Returns the inner data object. */
export function decodeSigned(jwt: string | null | undefined): any | null {
  const part = String(jwt ?? '').trim().split('.')[1];
  if (!part) return null;
  try {
    const body = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const data = typeof body.data === 'string' ? JSON.parse(body.data) : body.data ?? body;
    return { ...data, _iss: body.iss };
  } catch { return null; }
}

/** IRP dates are IST "yyyy-MM-dd HH:mm:ss" (sometimes dd/MM/yyyy). */
export function parseIrpDate(v: any): Date | null {
  if (!v) return null;
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s);
  if (m && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}+05:30`);
  m = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (m) return new Date(`${m[3]}-${m[2]}-${m[1]}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}+05:30`);
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export interface IrpResult { docNo: string | null; sellerGstin: string | null; irn: string; ackNo: string | null; ackDate: Date | null; signedQr: string | null; signedInvoice: string | null; qrData: any; status: string | null; raw: any }
export interface IrpError { docNo: string | null; messages: string[] }

const pick = (o: any, ...keys: string[]) => { for (const k of Object.keys(o ?? {})) if (keys.some((x) => x.toLowerCase() === k.toLowerCase().replace(/[\s_.]/g, ''))) return o[k]; return undefined; };
const isIrn = (v: any) => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v.trim());

/** Pull every registered invoice (and every rejection) out of whatever the IRP or GSP returned. */
export function parseIrpResponse(input: any): { results: IrpResult[]; failures: IrpError[] } {
  const results: IrpResult[] = [], failures: IrpError[] = [];
  const seen = new Set<string>();
  const visit = (node: any, ctxDoc: string | null) => {
    if (typeof node === 'string') {
      const t = node.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.length > 20) { try { visit(JSON.parse(t), ctxDoc); } catch { /* not JSON */ } }
      return;
    }
    if (Array.isArray(node)) { node.forEach((n) => visit(n, ctxDoc)); return; }
    if (!node || typeof node !== 'object') return;
    const docHere = pick(node, 'DocNo', 'DocumentNo', 'DocumentNumber', 'InvoiceNo', 'InvNo') ?? pick(pick(node, 'DocDtls') ?? {}, 'No') ?? ctxDoc;
    const irn = pick(node, 'Irn', 'IRN');
    if (isIrn(irn)) {
      const signedQr = pick(node, 'SignedQRCode', 'SignedQrCode', 'QRCode') ?? null;
      const signedInvoice = pick(node, 'SignedInvoice') ?? null;
      const qrData = decodeSigned(signedQr);
      const invData = decodeSigned(signedInvoice);
      const docNo = qrData?.DocNo ?? invData?.DocDtls?.No ?? (docHere ? String(docHere) : null);
      const key = String(irn).toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          docNo, sellerGstin: qrData?.SellerGstin ?? invData?.SellerDtls?.Gstin ?? null, irn: key,
          ackNo: pick(node, 'AckNo', 'AckNumber', 'AcknowledgementNo') != null ? String(pick(node, 'AckNo', 'AckNumber', 'AcknowledgementNo')) : null,
          ackDate: parseIrpDate(pick(node, 'AckDt', 'AckDate', 'AcknowledgementDate') ?? qrData?.IrnDt),
          signedQr: signedQr ? String(signedQr).trim() : null, signedInvoice: signedInvoice ? String(signedInvoice).trim() : null,
          qrData, status: pick(node, 'Status', 'IrnStatus') != null ? String(pick(node, 'Status', 'IrnStatus')) : null, raw: node,
        });
      } else if (signedQr) { const r = results.find((x) => x.irn === key)!; r.signedQr ??= String(signedQr).trim(); r.qrData ??= qrData; }
    }
    const errs = pick(node, 'ErrorDetails', 'Errors', 'error');
    if (Array.isArray(errs) && errs.length && !isIrn(irn)) {
      const messages = errs.map((e: any) => (typeof e === 'string' ? e : [pick(e, 'ErrorCode'), pick(e, 'ErrorMessage', 'message')].filter(Boolean).join(': '))).filter(Boolean);
      // a duplicate IRN error still tells us the IRN that was registered earlier
      const info = pick(node, 'InfoDtls');
      if (Array.isArray(info)) for (const d of info) { const desc = pick(d, 'Desc'); if (desc && isIrn(pick(desc, 'Irn'))) visit({ ...desc, DocNo: docHere }, docHere ? String(docHere) : null); }
      if (messages.length) failures.push({ docNo: docHere ? String(docHere) : null, messages });
    }
    for (const v of Object.values(node)) if (v && (typeof v === 'object' || typeof v === 'string')) visit(v, docHere ? String(docHere) : ctxDoc);
  };
  visit(input, null);
  return { results, failures };
}

/** Rows of the first sheet of an .xlsx (the IRP's bulk-upload result can be downloaded as Excel). */
async function xlsxRows(buf: Buffer): Promise<string[][]> {
  const zip = await JSZip.loadAsync(buf);
  const sst = zip.file('xl/sharedStrings.xml') ? [...(await zip.file('xl/sharedStrings.xml')!.async('string')).matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')) : [];
  const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const sheet = Object.keys(zip.files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort()[0];
  if (!sheet) return [];
  const xml = await zip.file(sheet)!.async('string');
  return [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((row) => {
    const out: string[] = [];
    for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /r="([A-Z]+)\d+"/.exec(c[1])?.[1] ?? '';
      const col = ref.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const t = /t="(\w+)"/.exec(c[1])?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[2] ?? '')?.[1];
      out[col] = unesc(t === 's' ? sst[Number(v)] ?? '' : t === 'inlineStr' ? [...(c[2] ?? '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join('') : v ?? '');
    }
    return Array.from(out, (x) => x ?? '');
  });
}

/** Table (CSV / Excel) -> objects keyed like the IRP JSON, by matching column headings. */
function tableToObjects(rows: string[][]): any[] {
  const norm = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');
  const headerAt = rows.findIndex((r) => r.some((h) => /^irn$|invoicereferencenumber/.test(norm(h ?? ''))));
  if (headerAt < 0) return [];
  const map: Record<string, string> = {};
  rows[headerAt].forEach((h, i) => {
    const n = norm(h ?? '');
    if (/^irn$|invoicereferencenumber/.test(n)) map[i] = 'Irn';
    else if (/^ack(nowledge?ment)?(no|number)$/.test(n)) map[i] = 'AckNo';
    else if (/^ack(nowledge?ment)?(dt|date)/.test(n)) map[i] = 'AckDt';
    else if (/signedqr/.test(n)) map[i] = 'SignedQRCode';
    else if (/^(doc(ument)?|inv(oice)?)(no|number)$/.test(n)) map[i] = 'DocNo';
    else if (/^status$/.test(n)) map[i] = 'Status';
  });
  return rows.slice(headerAt + 1).map((r) => Object.fromEntries(Object.entries(map).map(([i, k]) => [k, (r[Number(i)] ?? '').trim()]))).filter((o) => o.Irn);
}
function csvRows(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; continue; }
    if (ch === '"') quoted = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Any upload or paste: IRP/GSP JSON, the bulk-upload result as Excel or CSV, or a single signed QR. */
export async function readIrpFile(buf: Buffer, filename = ''): Promise<{ results: IrpResult[]; failures: IrpError[] }> {
  if (/\.xlsx$/i.test(filename) || buf.subarray(0, 2).toString() === 'PK') return parseIrpResponse(tableToObjects(await xlsxRows(buf)));
  const text = buf.toString('utf8').replace(/^﻿/, '').trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try { return parseIrpResponse(JSON.parse(text)); } catch (e: any) { throw new Error(`That file is not valid JSON: ${e.message}`); }
  }
  if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(text)) { // a bare signed QR code
    const d = decodeSigned(text);
    if (d?.Irn) return parseIrpResponse({ Irn: d.Irn, AckNo: d.AckNo ?? null, AckDt: d.IrnDt, SignedQRCode: text });
  }
  return parseIrpResponse(tableToObjects(csvRows(text)));
}

// ---------------------------------------------------------------- saving
async function logHistory(invoiceId: number, entry: any) {
  await q(`INSERT INTO invoice_einvoice (invoice_id, history) VALUES ($1, $2::jsonb)
    ON CONFLICT (invoice_id) DO UPDATE SET history = invoice_einvoice.history || $2::jsonb`, [invoiceId, JSON.stringify([{ at: new Date().toISOString(), ...entry }])]);
}

export async function markExported(ids: number[], payloads: Map<number, any>, userId?: number) {
  for (const id of ids) {
    await q(`INSERT INTO invoice_einvoice (invoice_id, payload, exported_at, exported_by) VALUES ($1, $2, now(), $3)
      ON CONFLICT (invoice_id) DO UPDATE SET payload = $2, exported_at = now(), exported_by = $3`, [id, JSON.stringify(payloads.get(id)), userId ?? null]);
    await q(`UPDATE invoices SET einv_status = 'exported' WHERE id = $1 AND (einv_status IS NULL OR einv_status = 'exported')`, [id]);
    await logHistory(id, { event: 'exported', by: userId ?? null });
  }
}

/** Store one IRP result against an invoice, after checking it really is that invoice. */
export async function saveRegistration(invoiceId: number, r: IrpResult, userId?: number) {
  const s: any = await getSettings();
  const inv = await one(`SELECT i.*, c.gstin FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [invoiceId]);
  if (!inv) throw new Error('invoice not found');
  if (inv.status === 'draft') throw new Error(`${inv.number} is still a draft: issue it before recording its IRN`);
  if (inv.irn && inv.irn !== r.irn && inv.einv_status === 'registered') throw new Error(`${inv.number} already has a different IRN (${inv.irn.slice(0, 12)}…). Cancel that one first.`);
  const clash = await one('SELECT number FROM invoices WHERE irn = $1 AND id <> $2', [r.irn, invoiceId]);
  if (clash) throw new Error(`That IRN is already recorded on invoice ${clash.number}`);
  const d = r.qrData;
  if (r.signedQr && !d) throw new Error('The Signed QR Code could not be read. Copy it exactly as the IRP shows it (three parts separated by dots).');
  if (d?.Irn && String(d.Irn).toLowerCase() !== r.irn) throw new Error('The Signed QR Code belongs to a different IRN');
  if (d?.DocNo && String(d.DocNo) !== inv.number) throw new Error(`The Signed QR Code is for invoice ${d.DocNo}, not ${inv.number}`);
  if (d?.SellerGstin && s.company_gstin && String(d.SellerGstin).toUpperCase() !== String(s.company_gstin).toUpperCase()) throw new Error(`The Signed QR Code was issued to GSTIN ${d.SellerGstin}, not yours (${s.company_gstin})`);
  const mismatch: string[] = [];
  if (d?.BuyerGstin && inv.gstin && String(d.BuyerGstin).toUpperCase() !== String(inv.gstin).toUpperCase() && d.BuyerGstin !== 'URP') mismatch.push(`Client GSTIN registered as ${d.BuyerGstin}; the app has ${inv.gstin}`);
  if (d?.TotInvVal != null && Math.abs(Number(d.TotInvVal) - Number(inv.total)) > 1) mismatch.push(`Invoice value registered as ₹${d.TotInvVal}; the app has ₹${inv.total}`);
  if (d?.DocDt && d.DocDt !== dmy(inv.issue_date)) mismatch.push(`Invoice date registered as ${d.DocDt}; the app has ${dmy(inv.issue_date)}`);
  const ackDate = r.ackDate ?? parseIrpDate(d?.IrnDt);
  await q(`UPDATE invoices SET einv_status = 'registered', irn = $2, ack_no = $3, ack_date = $4, irn_cancelled_at = NULL WHERE id = $1`, [invoiceId, r.irn, r.ackNo, ackDate]);
  await q(`INSERT INTO invoice_einvoice (invoice_id, signed_qr, signed_invoice, qr_data, irp_response, registered_at, registered_by, mismatch)
      VALUES ($1,$2,$3,$4,$5,now(),$6,$7)
    ON CONFLICT (invoice_id) DO UPDATE SET signed_qr = coalesce($2, invoice_einvoice.signed_qr), signed_invoice = coalesce($3, invoice_einvoice.signed_invoice),
      qr_data = coalesce($4, invoice_einvoice.qr_data), irp_response = $5, registered_at = now(), registered_by = $6, mismatch = $7, cancel_reason = NULL, cancel_remark = NULL`,
    [invoiceId, r.signedQr, r.signedInvoice, d ? JSON.stringify(d) : null, JSON.stringify(r.raw ?? null), userId ?? null, mismatch.length ? JSON.stringify(mismatch) : null]);
  await logHistory(invoiceId, { event: 'registered', irn: r.irn, ack_no: r.ackNo, by: userId ?? null });
  return { number: inv.number, mismatch, qr: !!r.signedQr };
}

/** Match each IRP result to an invoice by its number (and your GSTIN) and save it. */
export async function importIrpResults(parsed: { results: IrpResult[]; failures: IrpError[] }, userId?: number, onlyInvoiceId?: number) {
  const s: any = await getSettings();
  const saved: any[] = [], skipped: { docNo: string | null; irn?: string; reason: string }[] = [];
  for (const r of parsed.results) {
    if (r.sellerGstin && s.company_gstin && r.sellerGstin.toUpperCase() !== String(s.company_gstin).toUpperCase()) { skipped.push({ docNo: r.docNo, irn: r.irn, reason: `issued to GSTIN ${r.sellerGstin}, not yours` }); continue; }
    let inv = onlyInvoiceId ? await one('SELECT id, number FROM invoices WHERE id = $1', [onlyInvoiceId]) : null;
    if (!inv && r.docNo) inv = await one('SELECT id, number FROM invoices WHERE upper(number) = upper($1)', [r.docNo]);
    if (!inv) inv = await one('SELECT id, number FROM invoices WHERE irn = $1', [r.irn]);
    if (!inv) { skipped.push({ docNo: r.docNo, irn: r.irn, reason: r.docNo ? 'no invoice with this number in the app' : 'the file does not say which invoice this is; record it on the invoice instead' }); continue; }
    if (onlyInvoiceId && r.docNo && r.docNo.toUpperCase() !== String(inv.number).toUpperCase()) { skipped.push({ docNo: r.docNo, irn: r.irn, reason: `this is for ${r.docNo}, not ${inv.number}` }); continue; }
    try { saved.push({ invoice_id: inv.id, ...(await saveRegistration(inv.id, r, userId)) }); }
    catch (e: any) { skipped.push({ docNo: r.docNo ?? inv.number, irn: r.irn, reason: e.message }); }
  }
  for (const f of parsed.failures) {
    const inv = f.docNo ? await one('SELECT id FROM invoices WHERE upper(number) = upper($1)', [f.docNo]) : null;
    if (inv) await logHistory(inv.id, { event: 'rejected', messages: f.messages, by: userId ?? null });
  }
  return { saved, skipped, rejected: parsed.failures };
}

export async function recordCancellation(invoiceId: number, reason: string, remark: string, userId?: number, cancelledAt?: Date, alreadyCancelledOnIrp = false) {
  const inv = await one('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  if (!inv) throw new Error('invoice not found');
  if (inv.einv_status !== 'registered' || !inv.irn) throw new Error('This invoice has no active IRN');
  if (!CANCEL_REASONS[reason]) throw new Error('Choose a cancellation reason');
  if (!remark.trim()) throw new Error('Add a remark (the IRP needs one, up to 100 characters)');
  const deadline = cancelBy(inv.ack_date);
  const at = cancelledAt ?? new Date();
  if (deadline && at > deadline && !alreadyCancelledOnIrp) throw new Error(`The IRN can only be cancelled within 24 hours of registration (until ${deadline.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}). Issue a credit note instead.`);
  await q(`UPDATE invoices SET einv_status = 'cancelled', irn_cancelled_at = $2 WHERE id = $1`, [invoiceId, at]);
  await q(`INSERT INTO invoice_einvoice (invoice_id, cancel_reason, cancel_remark, cancelled_by) VALUES ($1,$2,$3,$4)
    ON CONFLICT (invoice_id) DO UPDATE SET cancel_reason = $2, cancel_remark = $3, cancelled_by = $4`, [invoiceId, reason, remark.trim().slice(0, 100), userId ?? null]);
  await logHistory(invoiceId, { event: 'irn_cancelled', reason: CANCEL_REASONS[reason], remark, by: userId ?? null });
  return { ok: true };
}

/** The QR to print: the IRP's Signed QR Code, as a PNG. */
export async function qrPng(signedQr: string, ecc: 'L' | 'M' = 'M'): Promise<Buffer> {
  // whole pixels per module, so the picture stays sharp when Excel / LibreOffice scale it to the cell
  return QRCode.toBuffer(signedQr, { errorCorrectionLevel: ecc, margin: 2, scale: 8, type: 'png' });
}
export async function qrDataUrl(signedQr: string) { return QRCode.toDataURL(signedQr, { errorCorrectionLevel: 'M', margin: 2, scale: 4 }); }

/** What the invoice page, the Excel/PDF and the HTML print need. */
export async function einvoiceInfo(invoiceId: number) {
  const inv = await one('SELECT id, number, status, issue_date, einv_status, irn, ack_no, ack_date, irn_cancelled_at FROM invoices WHERE id = $1', [invoiceId]);
  if (!inv) return null;
  const e = await one('SELECT exported_at, signed_qr, qr_data, mismatch, cancel_reason, cancel_remark, history, registered_at FROM invoice_einvoice WHERE invoice_id = $1', [invoiceId]);
  return { ...inv, ...(e ?? {}), cancel_by: cancelBy(inv.ack_date), report_by: reportBy(inv.issue_date), cancel_reason_label: e?.cancel_reason ? CANCEL_REASONS[e.cancel_reason] : null } as Record<string, any>;
}

// ---------------------------------------------------------------- live connection (GSP / IRP API)
export class EInvoiceProblems extends Error { constructor(message: string, public problems: Issue[]) { super(message); } }

async function requireApi() {
  if (!(await irpActive())) throw new IrpApiError('e-Invoices are registered by portal upload (Settings → e-invoice method). Download the JSON, upload it on the IRP, then import the result.', [], [], null, 'config');
}

/** One request per invoice at a time, so a double click can't register twice. */
async function withInvoiceLock<T>(invoiceId: number, fn: () => Promise<T>): Promise<T> {
  const got = await one('SELECT pg_try_advisory_lock(918273, $1) AS ok', [invoiceId]);
  if (!got?.ok) throw new Error('This invoice is already being sent to the e-invoice system. Wait a moment and refresh.');
  try { return await fn(); } finally { await q('SELECT pg_advisory_unlock(918273, $1)', [invoiceId]); }
}

function apiResult(r: IrnResult & { duplicate?: boolean }, docNo: string, extra: any = {}): IrpResult {
  const qrData = decodeSigned(r.SignedQRCode);
  return { docNo, sellerGstin: qrData?.SellerGstin ?? null, irn: String(r.Irn).toLowerCase(), ackNo: r.AckNo != null ? String(r.AckNo) : null, ackDate: parseIrpDate(r.AckDt),
    signedQr: r.SignedQRCode ?? null, signedInvoice: r.SignedInvoice ?? null, qrData, status: r.Status ?? 'ACT', raw: { api: true, mode: config.einvoice.mode, ...extra } };
}

/** Register one issued invoice on the IRP and save the IRN, Ack and signed QR. */
export async function registerViaApi(invoiceId: number, userId?: number) {
  await requireApi();
  return withInvoiceLock(invoiceId, async () => {
    const b = await buildEInvoice(invoiceId);
    const inv = b.invoice;
    if (inv.status === 'draft') throw new Error(`${inv.number} is still a draft: issue it first`);
    if (inv.status === 'cancelled') throw new Error(`${inv.number} is cancelled`);
    if (inv.einv_status === 'registered') throw new Error(`${inv.number} already has an IRN`);
    if (b.errors.length) throw new EInvoiceProblems(`${inv.number} needs fixing before it can be registered`, b.errors);
    await q(`INSERT INTO invoice_einvoice (invoice_id, payload, exported_at, exported_by) VALUES ($1, $2, now(), $3)
      ON CONFLICT (invoice_id) DO UPDATE SET payload = $2, exported_at = now(), exported_by = $3`, [invoiceId, JSON.stringify(b.payload), userId ?? null]);
    let r: IrnResult & { duplicate?: boolean };
    try { r = await generateIrn(b.payload); }
    catch (err: any) {
      if (err instanceof IrpApiError && err.kind === 'irp') await logHistory(invoiceId, { event: 'rejected', messages: err.details.map((x: any) => `${x.message}${x.code ? ` (${x.code})` : ''}`), by: userId ?? null, api: true });
      throw err;
    }
    if (r.duplicate || !r.SignedQRCode) {
      // already registered earlier (e.g. on the portal): fetch the full record so the signed QR can be printed
      try { r = { ...r, ...(await irnByDocument(b.payload.DocDtls.Typ, b.payload.DocDtls.No, b.payload.DocDtls.Dt)) }; } catch { /* keep what we have */ }
    }
    const saved = await saveRegistration(invoiceId, apiResult(r, inv.number, { duplicate: !!r.duplicate }), userId);
    return { ...saved, invoice_id: invoiceId, irn: String(r.Irn).toLowerCase(), ack_no: r.AckNo, duplicate: !!r.duplicate };
  });
}

/** Bring back an IRN already registered for this invoice (on the portal, or by a request that timed out). */
export async function fetchViaApi(invoiceId: number, userId?: number) {
  await requireApi();
  const inv = await one('SELECT id, number, issue_date, status FROM invoices WHERE id = $1', [invoiceId]);
  if (!inv) throw new Error('invoice not found');
  if (inv.status === 'draft') throw new Error(`${inv.number} is still a draft`);
  let r: IrnResult;
  try { r = await irnByDocument('INV', inv.number, dmy(inv.issue_date)); }
  catch (err: any) { if (err instanceof IrpApiError && err.kind === 'irp') throw new Error(`The e-invoice system has no IRN for ${inv.number} dated ${dmy(inv.issue_date)} (${err.message})`); throw err; }
  return { ...(await saveRegistration(invoiceId, apiResult(r, inv.number, { fetched: true }), userId)), irn: r.Irn };
}

/** Cancel the IRN on the IRP (within 24 hours), then record it. */
export async function cancelViaApi(invoiceId: number, reason: string, remark: string, userId?: number) {
  await requireApi();
  return withInvoiceLock(invoiceId, async () => {
    const inv = await one('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
    if (!inv) throw new Error('invoice not found');
    if (inv.einv_status !== 'registered' || !inv.irn) throw new Error('This invoice has no active IRN');
    if (!CANCEL_REASONS[reason]) throw new Error('Choose a cancellation reason');
    if (!remark.trim()) throw new Error('Add a remark (up to 100 characters)');
    const deadline = cancelBy(inv.ack_date);
    if (deadline && new Date() > deadline) throw new Error(`The IRN can only be cancelled within 24 hours of registration (until ${deadline.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}). Issue a credit note instead.`);
    const r = await cancelIrn(inv.irn, reason, remark.trim().slice(0, 100));
    return recordCancellation(invoiceId, reason, remark, userId, parseIrpDate(r?.CancelDate) ?? new Date(), true);
  });
}
