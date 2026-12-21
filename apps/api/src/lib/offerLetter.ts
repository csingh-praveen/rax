/**
 * Offer letters for selected candidates, from the Word template (templates/offer-letter-consulting.dotx).
 * The template's [bracketed] placeholders are filled per paragraph, so they work even if Word splits a placeholder
 * across runs. Ref. No. = OFFER/<client code>/BLR/<FY>/<n>, numbered per client from the client's starting number,
 * and only taken when a letter is issued (previews don't use numbers up).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { officeConvert } from './office.js';
import { q, one, tx } from '../db/index.js';
import { financialYear } from './accounting.js';
import { saveFile, encryptStoredFile, readFile } from './storage.js';

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates/offer-letter-consulting.dotx');

export interface OfferFields {
  salutation: string;        // Mr. / Ms. / Mx. / Dr.
  full_name: string;
  first_name: string;
  address?: string;          // optional; the line is left out when empty
  letter_date: string;       // YYYY-MM-DD
  place: string;             // city on the letter ("Place: <city>, India")
  designation: string;
  client_name: string;
  work_location: string;     // "Onsite – Bengaluru", "Remote", "Hybrid – Pune"
  reporting_to: string;
  term_months: number;
  joining_date: string;      // YYYY-MM-DD
  joining_type?: 'tentative' | 'actual'; // the letter says "Tentative Joining Date" or "Joining Date" (old letters: tentative)
  term_start?: string;       // YYYY-MM-DD: the term this letter covers. A first letter's term starts on the joining date;
  term_end?: string;         //   a renewal's carries on from the previous letter. The joining date never changes.
  renewal?: boolean;         // a renewal letter: worded as a renewal, joining date is the original one
  monthly_fee: number;       // INR per month, all-inclusive
  notice: string;            // "one (1) month’s"
}

export const NOTICE_OPTIONS = ['fifteen (15) days’', 'one (1) month’s', 'two (2) months’', 'three (3) months’'];
export const SALUTATIONS = ['Mr.', 'Ms.', 'Mx.', 'Dr.'];

const longDate = (iso: string) => new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const inr = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const fyShort = (fy: string) => fy.slice(2); // 2026-27 -> 26-27
const isoDay = (d: any) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10) : null);
/** Last day of a term of `months` starting on `start`: 1 Mar 2027 + 12 months -> 29 Feb 2028. */
export function termEnd(start: string, months: number) {
  const d = new Date(start + 'T00:00:00Z');
  const day = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  t.setUTCDate(Math.min(day, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()));
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}
const dayAfter = (iso: string) => new Date(Date.parse(iso + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);

/** Wording that changes with the letter: a confirmed joining date, and a renewal instead of a first offer. */
function rewrites(f: OfferFields): [RegExp, string][] {
  const out: [RegExp, string][] = [];
  if (f.joining_type === 'actual' || f.renewal) out.push([/^(\s*)Tentative\s+(J)oining Date/i, '$1$2oining Date']);
  // the Engagement Details row ("[12] months, extendable …") also gives the term's dates once they are firm
  if (f.term_start && f.term_end && (f.joining_type === 'actual' || f.renewal))
    out.push([/^(\s*)months, extendable/, `$1months (${longDate(f.term_start)} to ${longDate(f.term_end)}), extendable`]);
  if (f.renewal) out.push(
    [/Offer of Consulting Engagement/, 'Renewal of Consulting Engagement'],
    [/Thank you for your interest in working with/, 'Thank you for your continued association with'],
    [/We are pleased to offer you the position of /, 'We are pleased to renew your engagement as '],
    [/^(\s*)Initial Term(\s*)$/, '$1Renewed Term$2'],
    [/for an initial term of/, 'for a renewed term of'],
    [/acceptance of the offer\./, 'acceptance of the renewal.'],
    [/^(\s*)Acceptance of Offer(\s*)$/, '$1Acceptance of Renewal$2'],
    [/terms of this offer letter/, 'terms of this letter'],
  );
  return out;
}

/** Value for a [placeholder]; `para` is the paragraph's text, to tell the letter date from the joining date. */
function valueFor(token: string, para: string, f: OfferFields, ref: string): string | undefined {
  const t = token.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^mr\.?\s*\/\s*ms\.?$/.test(t)) return f.salutation;
  if (t === 'candidate full name' || t === 'full name' || t === 'candidate name') return f.full_name;
  if (t === 'first name') return f.first_name;
  if (t.startsWith('candidate address')) return f.address ?? '';
  if (t === 'dd month yyyy') return /^\s*date\s*:/i.test(para) ? longDate(f.letter_date) : longDate(f.joining_date);
  if (t === 'city') return f.place;
  if (t === 'ref. no.' || t === 'ref no' || t === 'ref. no') return ref;
  if (t === 'designation') return f.designation;
  if (t === 'client name') return f.client_name;
  if (t.startsWith('remote') || t.includes('onsite')) return f.work_location;
  if (t.includes('project manager') || t === 'reporting to') return f.reporting_to;
  if (/^\d+$/.test(t)) return String(f.term_months);
  if (t === 'amount') return inr(f.monthly_fee);
  if (t.includes('month’s') || t.includes("month's") || t.includes('notice')) return f.notice;
  return undefined;
}

/** Fill one XML part. Returns the new XML and any placeholders that were not recognised. */
function fillPart(xml: string, f: OfferFields, ref: string, unknown: Set<string>) {
  const rw = rewrites(f);
  if (rw.length) xml = xml.replace(/(<w:t\b[^>]*>)([^<]*)<\/w:t>/g, (w, open: string, t: string) => {
    const v = rw.reduce((acc, [re, to]) => acc.replace(re, to), unesc(t));
    if (v === unesc(t)) return w;
    const o = /xml:space=/.test(open) ? open : open.replace('<w:t', '<w:t xml:space="preserve"');
    return `${o}${esc(v)}</w:t>`;
  });
  return xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, (p) => {
    const nodes: { start: number; end: number; text: string; open: string }[] = [];
    let full = '';
    for (const m of p.matchAll(/(<w:t\b[^>]*>)([^<]*)<\/w:t>/g)) {
      const text = unesc(m[2]);
      nodes.push({ start: full.length, end: full.length + text.length, text, open: m[1] });
      full += text;
    }
    if (!full.includes('[')) return p;
    const matches = [...full.matchAll(/\[([^\[\]]+)\]/g)];
    if (!matches.length) return p;
    // the optional address line disappears when there is no address
    if (matches.some((m) => /^candidate address/i.test(m[1].trim())) && !f.address?.trim()) return '';
    const texts = nodes.map((n) => n.text);
    const touched = new Set<number>();
    for (const m of [...matches].reverse()) {
      const v = valueFor(m[1], full, f, ref);
      if (v === undefined) { unknown.add(m[0]); continue; }
      const s = m.index!, e = s + m[0].length;
      const first = nodes.findIndex((n) => s >= n.start && s < n.end);
      const last = nodes.findIndex((n) => e > n.start && e <= n.end);
      if (first < 0 || last < 0) continue;
      const before = texts[first].slice(0, s - nodes[first].start);
      const after = texts[last].slice(e - nodes[last].start);
      for (let i = first; i <= last; i++) touched.add(i);
      if (first === last) texts[first] = before + v + after;
      else { texts[first] = before + v; for (let i = first + 1; i < last; i++) texts[i] = ''; texts[last] = after; }
    }
    let i = 0;
    const filled = p.replace(/(<w:t\b[^>]*>)([^<]*)<\/w:t>/g, (_w, open: string) => {
      const t = texts[i++] ?? '';
      const o = /xml:space=/.test(open) ? open : open.replace('<w:t', '<w:t xml:space="preserve"');
      return `${o}${esc(t)}</w:t>`;
    });
    // the template marks placeholders with a highlight; filled-in text should look like the rest of the letter
    let n = 0;
    return filled.replace(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g, (r) => {
      const count = (r.match(/<w:t\b/g) ?? []).length;
      const hit = [...Array(count).keys()].some((k) => touched.has(n + k));
      n += count;
      return hit ? r.replace(/<w:highlight\b[^>]*\/>/g, '') : r;
    });
  });
}

/** The filled letter as a .docx (the template is a .dotx: its content type is switched to a document). */
export async function buildOfferDocx(f: OfferFields, ref: string) {
  const zip = await JSZip.loadAsync(await fs.readFile(TEMPLATE));
  const unknown = new Set<string>();
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(n))) {
    zip.file(name, fillPart(await zip.file(name)!.async('string'), f, ref, unknown));
  }
  const ct = await zip.file('[Content_Types].xml')!.async('string');
  zip.file('[Content_Types].xml', ct.replace('wordprocessingml.template.main+xml', 'wordprocessingml.document.main+xml'));
  const core = zip.file('docProps/core.xml');
  if (core) zip.file('docProps/core.xml', (await core.async('string')).replace(/<dc:title>[^<]*<\/dc:title>/, `<dc:title>${esc(`Offer letter ${ref}`)}</dc:title>`));
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buf, unknown: [...unknown] };
}

export async function docxToPdf(docx: Buffer) {
  return officeConvert(docx, 'offer.docx', 'pdf:writer_pdf_Export', 'pdf', 'writer');
}

// ---------------------------------------------------------------- data
/** Who the letter is for: a candidate on a requirement's pipeline, or a contractor already on a contract. */
export type OfferSource = { submission_id?: number; placement_id?: number };
const srcOf = (x: number | OfferSource): OfferSource => (typeof x === 'number' ? { submission_id: x } : x);

/** Everything the letter is filled from, the same shape for both kinds of source. */
async function sourceContext(src: OfferSource): Promise<any> {
  if (src.placement_id) {
    const r = await one(`SELECT pl.id AS placement_id, pl.submission_id, pl.person_id, pl.requirement_id, pl.client_id, pl.role_title AS title,
        pl.start_date, pl.end_date, pl.pay_rate, pl.rate_unit, k.end_date AS contract_end, k.name AS contract_name,
        p.full_name, rq.work_mode, rq.locations, rq.duration_months,
        c.name AS client_name, c.code AS client_code, c.offer_start_seq, c.offer_start_fy, c.billing_city
      FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
      LEFT JOIN contracts k ON k.id = pl.contract_id LEFT JOIN requirements rq ON rq.id = pl.requirement_id WHERE pl.id = $1`, [src.placement_id]);
    if (!r) return null;
    const iso = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : null);
    const start = iso(r.start_date), end = iso(r.end_date) ?? iso(r.contract_end);
    const months = start && end ? Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / (30.44 * 864e5))) : null;
    return { ...r, kind: 'placement' as const, stage: null, joining: start, term: months ?? (Number(r.duration_months) || 12),
      pay: r.pay_rate != null ? Number(r.pay_rate) : null, pay_unit: r.rate_unit,
      location: r.work_mode ? workLocation(r.work_mode, r.locations) : r.billing_city ? `Onsite – ${r.billing_city}` : 'As agreed with the client' };
  }
  const r = await one(`SELECT s.id AS submission_id, s.stage, s.offered_pay, s.pay_unit, s.available_from, s.requirement_id, s.person_id,
      p.full_name, r.title, r.work_mode, r.locations, r.start_date, r.duration_months, r.rate_unit, r.client_id,
      c.name AS client_name, c.code AS client_code, c.offer_start_seq, c.offer_start_fy,
      (SELECT id FROM placements WHERE submission_id = s.id LIMIT 1) AS placement_id
    FROM submissions s JOIN persons p ON p.id = s.person_id JOIN requirements r ON r.id = s.requirement_id JOIN clients c ON c.id = r.client_id
    WHERE s.id = $1`, [src.submission_id]);
  if (!r) return null;
  const joining = [r.available_from, r.start_date].filter(Boolean).map((d: any) => new Date(d).toISOString().slice(0, 10)).sort().pop() ?? null;
  return { ...r, kind: 'submission' as const, joining, term: Number(r.duration_months) || 12, pay: r.offered_pay != null ? Number(r.offered_pay) : null,
    pay_unit: r.pay_unit ?? r.rate_unit, location: workLocation(r.work_mode, r.locations) };
}

/** Offer letters already issued to this person for this candidacy or assignment. */
async function existingOffers(s: any) {
  return q(`SELECT id, ref_no, status, issued_at, to_char(term_start, 'YYYY-MM-DD') AS term_start, to_char(term_end, 'YYYY-MM-DD') AS term_end,
      renewal_of, (fields->>'renewal')::boolean AS renewal, fields->>'term_months' AS term_months FROM offer_letters
    WHERE ($1::int IS NOT NULL AND submission_id = $1) OR ($2::int IS NOT NULL AND placement_id = $2) ORDER BY term_start DESC NULLS LAST, issued_at DESC`, [s.submission_id ?? null, s.placement_id ?? null]);
}

function workLocation(mode: string, locations: any[]) {
  const cities = (locations ?? []).map((l: any) => l?.city).filter(Boolean);
  const where = cities.length ? cities.join(' / ') : '';
  if (mode === 'remote') return 'Remote';
  if (mode === 'onsite') return where ? `Onsite – ${where}` : 'Onsite';
  if (mode === 'hybrid') return where ? `Hybrid – ${where}` : 'Hybrid';
  return where || 'As agreed with the client';
}

/** Ref. No. for a client: the next unused number this FY, starting from the client's starting number. */
async function nextRef(c: any, client: { id: number; code: string; offer_start_seq?: number | null; offer_start_fy?: string | null }, fy: string, lock = true) {
  if (lock) await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rax-offer-seq-${client.id}`]);
  const r = (await c.query(`SELECT coalesce(max(seq) FILTER (WHERE fy = $2), 0) AS last, count(*) FILTER (WHERE fy < $2) AS earlier FROM offer_letters WHERE client_id = $1`, [client.id, fy])).rows[0];
  const startApplies = !client.offer_start_fy || client.offer_start_fy === fy || (Number(r.earlier) === 0 && client.offer_start_fy < fy);
  let seq = Math.max(Number(r.last) + 1, startApplies ? Number(client.offer_start_seq) || 1 : 1);
  for (;;) {
    const ref = `OFFER/${client.code.toUpperCase()}/BLR/${fyShort(fy)}/${seq}`;
    if (!(await c.query('SELECT 1 FROM offer_letters WHERE ref_no = $1', [ref])).rowCount) return { ref, seq };
    seq++;
  }
}

const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10); // India date

/** What the letter will say, from the candidate or contractor, requirement, contract and client (all editable before issuing). */
export async function offerDefaults(source: number | OfferSource) {
  const s = await sourceContext(srcOf(source));
  if (!s) throw new Error(srcOf(source).placement_id ? 'Contractor not found' : 'Candidate not found on this requirement');
  const first = String(s.full_name).trim().split(/\s+/)[0] ?? '';
  const fee = s.pay && s.pay_unit === 'month' ? s.pay : s.pay && s.pay_unit === 'hour' ? Math.round(s.pay * 168) : null;
  const fields: Partial<OfferFields> = {
    salutation: '', full_name: s.full_name, first_name: first, address: '', letter_date: today(), place: 'Bengaluru',
    designation: s.title, client_name: s.client_name, work_location: s.location,
    reporting_to: 'Client-appointed Project Manager', term_months: s.term, joining_date: s.joining ?? '', joining_type: s.kind === 'placement' && s.joining ? 'actual' : 'tentative', monthly_fee: fee ?? undefined, notice: 'one (1) month’s',
  };
  const warnings: string[] = [];
  if (!s.client_code) warnings.push(`${s.client_name} has no client code yet: add one (Clients → Edit) so the letter can be numbered.`);
  if (s.pay && s.pay_unit === 'hour') warnings.push(`The ${s.kind === 'placement' ? 'pay rate' : 'offered pay'} is ₹${inr(s.pay)}/hour; the monthly fee is filled in as 168 hours. Check it.`);
  if (!fee) warnings.push(`No ${s.kind === 'placement' ? 'pay rate' : 'offered pay'} is recorded: enter the monthly fee.`);
  if (fields.joining_date) { fields.term_start = fields.joining_date; fields.term_end = termEnd(fields.joining_date, s.term); }
  // a renewal carries on from the latest letter still in force; the joining date stays the original one
  const existing = await existingOffers(s);
  const last = existing.find((o: any) => ['issued', 'accepted'].includes(o.status));
  let renewal: Partial<OfferFields> & { renewal_of?: number; previous?: any } | null = null;
  if (last) {
    const prev = (await one('SELECT fields FROM offer_letters WHERE id = $1', [last.id]))!.fields as OfferFields;
    const start = last.term_end ? dayAfter(last.term_end) : today();
    renewal = { ...fields, ...pick(prev, ['salutation', 'address', 'first_name', 'reporting_to', 'notice']),
      joining_date: s.kind === 'placement' && s.joining ? s.joining : prev.joining_date, joining_type: 'actual', renewal: true,
      term_start: start, term_months: 12, term_end: termEnd(start, 12), renewal_of: last.id,
      previous: { id: last.id, ref_no: last.ref_no, term_start: last.term_start, term_end: last.term_end } };
    if (s.contract_end && renewal.term_end! > isoDay(s.contract_end)!) warnings.push(`The client contract ends on ${longDate(isoDay(s.contract_end)!)}, before this renewal would (${longDate(renewal.term_end!)}). That's fine if you expect the contract to be extended.`);
  }
  const fy = financialYear(new Date());
  const next = s.client_code ? (await nextRef(plainQuery, { id: s.client_id, code: s.client_code, offer_start_seq: s.offer_start_seq, offer_start_fy: s.offer_start_fy }, fy, false)).ref : null;
  return { fields, renewal, warnings, next_ref: next, existing, stage: s.stage, kind: s.kind, pay_rate: s.kind === 'placement' ? fee : null, options: { salutations: SALUTATIONS, notice: NOTICE_OPTIONS } };
}
const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => o?.[k] != null && o[k] !== '').map((k) => [k, o[k]]));
/** Same shape as a pg client, for reading the next number without taking it. */
const plainQuery = { query: async (t: string, p: any[]) => { const rows = await q(t, p); return { rows, rowCount: rows.length }; } };

/** Check and tidy what will be printed. */
export function cleanFields(b: any): OfferFields {
  const str = (v: any, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const date = (v: any, label: string) => { const d = str(v, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d))) throw new Error(`Enter the ${label}`); return d; };
  const f: OfferFields = {
    salutation: str(b.salutation, 10), full_name: str(b.full_name), first_name: str(b.first_name, 60), address: String(b.address ?? '').trim().slice(0, 300),
    letter_date: date(b.letter_date, 'letter date'), place: str(b.place, 60) || 'Bengaluru', designation: str(b.designation),
    client_name: str(b.client_name), work_location: str(b.work_location), reporting_to: str(b.reporting_to) || 'Client-appointed Project Manager',
    term_months: Number(b.term_months), joining_date: date(b.joining_date, 'joining date'), joining_type: b.joining_type === 'actual' ? 'actual' : 'tentative', monthly_fee: Number(b.monthly_fee), notice: str(b.notice, 40) || 'one (1) month’s',
  };
  if (!SALUTATIONS.includes(f.salutation)) throw new Error('Choose Mr., Ms., Mx. or Dr.');
  if (!f.full_name) throw new Error('Enter the candidate’s full name');
  if (!f.first_name) f.first_name = f.full_name.split(' ')[0];
  if (!f.designation) throw new Error('Enter the designation');
  if (!f.client_name) throw new Error('Enter the client name');
  if (!f.work_location) throw new Error('Enter the work location');
  if (!Number.isInteger(f.term_months) || f.term_months < 1 || f.term_months > 60) throw new Error('The initial term is a whole number of months (1–60)');
  if (!Number.isFinite(f.monthly_fee) || f.monthly_fee <= 0) throw new Error('Enter the monthly consulting fee');
  f.monthly_fee = Math.round(f.monthly_fee * 100) / 100;
  // the term: a first letter's starts on the joining date; a renewal's is given (the day after the previous term)
  f.renewal = b.renewal === true || b.renewal === 'true';
  if (f.renewal) f.joining_type = 'actual';
  f.term_start = f.renewal ? date(b.term_start, 'date the renewed term starts') : f.joining_date;
  const end = str(b.term_end, 10);
  f.term_end = /^\d{4}-\d{2}-\d{2}$/.test(end) && !isNaN(Date.parse(end)) ? end : termEnd(f.term_start, f.term_months);
  if (f.term_end <= f.term_start) throw new Error('The term has to end after it starts');
  if (f.renewal && f.term_start < f.joining_date) throw new Error('A renewed term can’t start before the joining date');
  return f;
}

/** A preview with a provisional Ref. No. (no number is taken). */
export async function previewOffer(source: number | OfferSource, b: any) {
  const f = cleanFields(b);
  const d = await offerDefaults(source);
  const ref = d.next_ref ? `${d.next_ref} (draft)` : 'OFFER/—/BLR/—/— (draft)';
  return buildOfferDocx(f, ref);
}

const fileName = (ref: string, name: string, ext: string) => `Offer Letter ${ref.replace(/\//g, '-')} ${name}`.replace(/[^\p{L}\p{N} ._-]+/gu, '-').replace(/\s+/g, ' ').trim() + `.${ext}`;

async function storeDocx(id: number, ref: string, buf: Buffer) {
  const p = await saveFile(`offers/${id}`, `${ref.replace(/\//g, '-')}.docx`, buf);
  await encryptStoredFile(p);
  await q('UPDATE offer_letters SET storage_path = $2 WHERE id = $1', [id, p]);
}

/**
 * Issue an offer letter: takes the next Ref. No. for the client and keeps the .docx as issued.
 * (For a pipeline candidate the caller first moves them to Offered, through the usual margin check.)
 */
export async function issueOffer(source: number | OfferSource, b: any, userId?: number) {
  const f = cleanFields(b);
  const s = await sourceContext(srcOf(source));
  if (!s) throw new Error(srcOf(source).placement_id ? 'Contractor not found' : 'Candidate not found on this requirement');
  if (!s.client_code) throw new Error(`${s.client_name} has no client code yet. Add one (Clients → Edit) so the letter can be numbered.`);
  const existing = await existingOffers(s);
  const clash = overlapping(existing, f);
  if (clash) throw new Error(clash.term_end
    ? `${f.full_name} already has ${clash.ref_no} for ${longDate(clash.term_start)} to ${longDate(clash.term_end)}. Renew from ${longDate(dayAfter(clash.term_end))}, or revise or withdraw that letter.`
    : `${f.full_name} already has offer letter ${clash.ref_no}. Revise that one, or withdraw it first.`);
  // a renewal follows the latest letter in force that ended before it starts
  const renewalOf = f.renewal ? existing.find((o: any) => ['issued', 'accepted'].includes(o.status) && o.term_end && o.term_end < f.term_start!)?.id ?? null : null;
  const fy = financialYear(new Date(f.letter_date + 'T00:00:00Z'));
  const { row, buf, unknown } = await tx(async (c) => {
    const { ref, seq } = await nextRef(c, { id: s.client_id, code: s.client_code, offer_start_seq: s.offer_start_seq, offer_start_fy: s.offer_start_fy }, fy);
    const doc = await buildOfferDocx(f, ref);
    const row = (await c.query(`INSERT INTO offer_letters (submission_id, placement_id, requirement_id, person_id, client_id, ref_no, fy, seq, fields, issued_by, term_start, term_end, renewal_of)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`, [s.submission_id ?? null, s.placement_id ?? null, s.requirement_id ?? null, s.person_id, s.client_id, ref, fy, seq, JSON.stringify(f), userId ?? null, f.term_start, f.term_end, renewalOf])).rows[0];
    return { row, ...doc };
  });
  await storeDocx(row.id, row.ref_no, buf);
  const pay = s.kind === 'placement' && s.pay ? (s.pay_unit === 'hour' ? Math.round(s.pay * 168) : s.pay) : null;
  return { ...row, unknown_placeholders: unknown, note: pay && pay !== f.monthly_fee ? `The letter says ₹${inr(f.monthly_fee)}/month but ${f.full_name}'s pay rate on the contract is ₹${inr(pay)}/month. Update the pay rate on the contract if the letter is right.` : undefined };
}

/** A letter in force (issued or accepted) whose term overlaps the new one; letters without dates count as overlapping. */
function overlapping(existing: any[], f: OfferFields, exceptId?: number) {
  return existing.find((o: any) => o.id !== exceptId && ['issued', 'accepted'].includes(o.status)
    && (!o.term_start || !o.term_end || !(o.term_end < f.term_start! || o.term_start > f.term_end!)));
}

/** Change an issued letter: same Ref. No., new document. */
export async function reviseOffer(id: number, b: any, userId?: number) {
  const o = await one('SELECT * FROM offer_letters WHERE id = $1', [id]);
  if (!o) throw new Error('Offer letter not found');
  if (o.status !== 'issued') throw new Error(`This offer letter is ${o.status}; only an issued letter can be revised`);
  const f = cleanFields(b);
  const clash = overlapping(await existingOffers(o), f, id);
  if (clash) throw new Error(`These dates overlap ${clash.ref_no}${clash.term_end ? ` (${longDate(clash.term_start)} to ${longDate(clash.term_end)})` : ''}.`);
  const doc = await buildOfferDocx(f, o.ref_no);
  await q('UPDATE offer_letters SET fields = $2, revised_at = now(), term_start = $3, term_end = $4 WHERE id = $1', [id, JSON.stringify(f), f.term_start, f.term_end]);
  await storeDocx(id, o.ref_no, doc.buf);
  if (o.submission_id) await q(`UPDATE submissions SET offered_pay = $2, pay_unit = 'month' WHERE id = $1 AND stage IN ('selected', 'offered')`, [o.submission_id, f.monthly_fee]);
  return { ...(await one('SELECT * FROM offer_letters WHERE id = $1', [id])), unknown_placeholders: doc.unknown, revised_by: userId };
}

export async function setOfferStatus(id: number, status: string, note: string | undefined, userId?: number) {
  if (!['issued', 'accepted', 'declined', 'withdrawn'].includes(status)) throw new Error('Unknown status');
  const o = await one('SELECT * FROM offer_letters WHERE id = $1', [id]);
  if (!o) throw new Error('Offer letter not found');
  const r = await one(`UPDATE offer_letters SET status = $2, status_note = $3, status_at = now(), status_by = $4 WHERE id = $1 RETURNING *`, [id, status, note?.trim() || null, userId ?? null]);
  // a declined or withdrawn offer takes the candidate off the Offered stage
  if (['declined', 'withdrawn'].includes(status) && o.submission_id) await q(`UPDATE submissions SET stage = 'dropped' WHERE id = $1 AND stage = 'offered'`, [o.submission_id]);
  if (status === 'issued' && o.submission_id) await q(`UPDATE submissions SET stage = 'offered' WHERE id = $1 AND stage = 'dropped'`, [o.submission_id]);
  return r;
}

export async function offerFile(id: number, format: 'docx' | 'pdf') {
  const o = await one('SELECT o.*, (o.fields->>\'full_name\') AS name FROM offer_letters o WHERE id = $1', [id]);
  if (!o) return null;
  const docx = o.storage_path ? await readFile(o.storage_path) : (await buildOfferDocx(o.fields, o.ref_no)).buf;
  if (format === 'docx') return { buf: docx, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: fileName(o.ref_no, o.name, 'docx') };
  return { buf: await docxToPdf(docx), mime: 'application/pdf', filename: fileName(o.ref_no, o.name, 'pdf') };
}

export async function listOffers(filter: { requirement_id?: number; client_id?: number; person_id?: number; placement_id?: number } = {}) {
  const where: string[] = [], params: any[] = [];
  for (const [k, v] of Object.entries(filter)) if (v) { params.push(v); where.push(`o.${k} = $${params.length}`); }
  return q(`SELECT o.id, o.ref_no, o.status, o.issued_at, o.revised_at, o.status_at, o.status_note, o.submission_id, o.placement_id, o.requirement_id, o.person_id, o.client_id,
      o.fields->>'full_name' AS full_name, o.fields->>'designation' AS designation, o.fields->>'joining_date' AS joining_date, coalesce(o.fields->>'joining_type', 'tentative') AS joining_type,
      (o.fields->>'monthly_fee')::numeric AS monthly_fee, to_char(o.term_start, 'YYYY-MM-DD') AS term_start, to_char(o.term_end, 'YYYY-MM-DD') AS term_end,
      o.renewal_of, coalesce((o.fields->>'renewal')::boolean, false) AS renewal, c.name AS client, r.title AS requirement, u.name AS issued_by_name, k.name AS contract_name
    FROM offer_letters o JOIN clients c ON c.id = o.client_id LEFT JOIN requirements r ON r.id = o.requirement_id LEFT JOIN users u ON u.id = o.issued_by
      LEFT JOIN placements opl ON opl.id = o.placement_id LEFT JOIN contracts k ON k.id = opl.contract_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY o.issued_at DESC`, params);
}

/**
 * Contractors whose engagement term (their latest letter in force) ends within `days`, or ended in the last week
 * with no renewal yet: with their joining date, the letter's term and the client contract's end.
 */
export async function termsEndingSoon(days = 30) {
  return q(`SELECT o.id, o.ref_no, o.status, o.person_id, o.placement_id, o.submission_id, o.client_id, o.fields->>'full_name' AS full_name,
      o.fields->>'designation' AS designation, c.name AS client,
      to_char(coalesce(pl.start_date, (o.fields->>'joining_date')::date), 'YYYY-MM-DD') AS joining_date,
      to_char(o.term_start, 'YYYY-MM-DD') AS term_start, to_char(o.term_end, 'YYYY-MM-DD') AS term_end, (o.term_end - CURRENT_DATE) AS days_left,
      k.id AS contract_id, k.name AS contract_name, to_char(k.end_date, 'YYYY-MM-DD') AS contract_end, pl.status AS placement_status
    FROM offer_letters o JOIN clients c ON c.id = o.client_id
      LEFT JOIN placements pl ON pl.id = o.placement_id LEFT JOIN contracts k ON k.id = pl.contract_id
    WHERE o.status IN ('issued', 'accepted') AND o.term_end BETWEEN CURRENT_DATE - 7 AND CURRENT_DATE + $1::int
      AND coalesce(pl.status, 'active') <> 'ended'
      AND NOT EXISTS (SELECT 1 FROM offer_letters n WHERE n.id <> o.id AND n.status IN ('issued', 'accepted') AND n.person_id = o.person_id
        AND n.client_id = o.client_id AND n.term_start > o.term_start)
    ORDER BY o.term_end`, [days]);
}

/** The next Ref. No. a client's offer letter would get (nothing is taken). */
export async function peekOfferRef(client: { id: number; code?: string | null; offer_start_seq?: number | null; offer_start_fy?: string | null }) {
  if (!client.code) return null;
  return (await nextRef(plainQuery, { id: client.id, code: client.code, offer_start_seq: client.offer_start_seq, offer_start_fy: client.offer_start_fy }, financialYear(new Date()), false)).ref;
}
