import type { FastifyInstance } from 'fastify';
import { q, one, update, tx } from '../db/index.js';
import { gstSplit } from '../lib/invoiceData.js';
import { refreshLaterMonths } from '../lib/timesheetForm.js';
import { roles, FINANCE, DELIVERY } from '../lib/auth.js';
import { createPlacement, ensureTimesheet, submitTimesheet, decideTimesheet, timesheetLink, runTimesheetChasers, adminApproveTimesheet } from '../lib/hr.js';
import { deleteDraftInvoice, runInvoices, recordPayment, runPayouts, markPayoutPaid, payoutBankCsv, ageing, invoiceHtml, sendInvoiceReminder } from '../lib/accounting.js';
import { notifyPerson } from '../lib/messaging.js';
import { saveFile, readFile } from '../lib/storage.js';
import { periodLabel } from '../lib/hr.js';
import { getSettings } from '../lib/settings.js';
import { registerViaApi, fetchViaApi, cancelViaApi, EInvoiceProblems } from '../lib/einvoice.js';
import { IrpError as IrpApiError, irpActive, irpStatus, testIrpConnection } from '../lib/irp.js';
import { buildEInvoice, einvoiceInfo, markExported, readIrpFile, importIrpResults, saveRegistration, recordCancellation, decodeSigned, parseIrpDate, qrPng, CANCEL_REASONS, SUPPLY_TYPES } from '../lib/einvoice.js';
import { invoiceEditor, editorLayout, saveInvoiceEdit, protectBeforeMasterUpdate } from '../lib/invoiceEdit.js';
import { renderInvoiceXlsx, renderInvoicePdf, listTemplates, uploadTemplate, setMaster, deleteTemplate, previewTemplate, templateBytes, templateFor, PLACEHOLDER_HELP, templateWarnings } from '../lib/invoiceTemplate.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const disposition = (name: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const pick = (b: any, keys: string[]) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k] === '' ? null : b[k]]));
const hr = roles('hr_ops', 'account_manager');
const fin = roles(...FINANCE);

/** e-invoice API failures -> a clear answer for the screen. */
function einvError(reply: any, e: any, extra: any = {}) {
  if (e instanceof EInvoiceProblems) return reply.code(400).send({ error: e.message, problems: [{ ...extra, errors: e.problems }] });
  if (e instanceof IrpApiError) return reply.code(e.kind === 'network' ? 503 : 400).send({ error: e.message, irp_codes: e.codes, kind: e.kind });
  return reply.code(400).send({ error: e?.message ?? String(e) });
}

export default async function deliveryRoutes(app: FastifyInstance) {
  // ---------------- Placements (contractors on assignment)
  /** Contractors on assignment. `q` searches the name (every word), email, phone, client, role and contract. */
  app.get('/placements', { preHandler: roles(...DELIVERY) }, async (req) => {
    const { status, q: text, client_id, contract_id } = req.query as any;
    const params: any[] = [], where: string[] = [];
    if (status) { params.push(status); where.push(`pl.status = $${params.length}`); }
    if (client_id) { params.push(Number(client_id)); where.push(`pl.client_id = $${params.length}`); }
    if (contract_id) { params.push(Number(contract_id)); where.push(`pl.contract_id = $${params.length}`); }
    const words = String(text ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
    for (const w of words) { params.push(`%${w}%`); const i = params.length; where.push(`(p.full_name ILIKE $${i} OR p.email ILIKE $${i} OR p.phone ILIKE $${i} OR c.name ILIKE $${i} OR pl.role_title ILIKE $${i} OR k.name ILIKE $${i} OR k.po_number ILIKE $${i})`); }
    return q(`SELECT pl.*, p.full_name, p.phone, p.email, c.name AS client, ct.name AS approver, k.name AS contract_name, k.po_number AS contract_po,
        round(CASE WHEN pl.bill_rate > 0 THEN (pl.bill_rate - pl.pay_rate) / pl.bill_rate * 100 END, 1) AS margin_pct,
        (SELECT count(*)::int FROM person_kyc_documents kd WHERE kd.person_id = pl.person_id) AS kyc_docs
      FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id LEFT JOIN contacts ct ON ct.id = pl.approver_contact_id
      LEFT JOIN contracts k ON k.id = pl.contract_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${words.length ? `(lower(p.full_name) LIKE lower($${params.push(`${words[0]}%`)})) DESC, ` : ''}pl.status, p.full_name`, params);
  });
  app.post('/placements', { preHandler: hr }, async (req, reply) => {
    try { return await createPlacement(req.body as any); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.patch('/placements/:id', { preHandler: hr }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const body = pick(req.body, ['bill_rate', 'pay_rate', 'rate_unit', 'start_date', 'end_date', 'approver_contact_id', 'payout_policy', 'tds_pct', 'status', 'onboarding', 'role_title', 'contract_id']);
    if (body.contract_id != null) {
      const [pl, k] = [await one('SELECT client_id FROM placements WHERE id = $1', [id]), await one('SELECT client_id, name FROM contracts WHERE id = $1', [Number(body.contract_id)])];
      if (!pl || !k) return reply.code(404).send({ error: 'Not found' });
      if (k.client_id !== pl.client_id) return reply.code(400).send({ error: `Contract "${k.name}" belongs to another client` });
    }
    await protectBeforeMasterUpdate('placement', id, body); // issued invoices keep the role and joining date they were sent with
    return update('placements', id, body);
  });

  // ---------------- Timesheets
  app.get('/timesheets', { preHandler: roles(...DELIVERY) }, async (req) => {
    const { status, period } = req.query as any; // period = YYYY-MM
    const p: any[] = []; const w: string[] = [];
    if (status) { p.push(status); w.push(`ts.status = $${p.length}`); }
    if (period) { p.push(`${period}-01`); w.push(`ts.period_start = $${p.length}::date`); }
    return q(`SELECT ts.*, pl.rate_unit, pl.role_title, pl.bill_rate, pl.client_id, p.full_name, p.id AS person_id, c.name AS client, ac.name AS client_approver, inv.status AS invoice_status, inv.number AS invoice_number
      FROM timesheets ts
      JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
      LEFT JOIN contacts ac ON ac.id = pl.approver_contact_id LEFT JOIN invoices inv ON inv.id = ts.invoice_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ts.period_start DESC, p.full_name`, p);
  });
  // Open timesheets for every active placement for a month
  app.post('/timesheets/open-period', { preHandler: hr }, async (req) => {
    const { period } = req.body as any;
    const d = new Date(`${period}-01T00:00:00Z`);
    const pls = await q(`SELECT id FROM placements WHERE status IN ('active','upcoming','ended') AND start_date <= $2 AND (end_date IS NULL OR end_date >= $1)`,
      [`${period}-01`, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)]);
    const out = []; for (const pl of pls) out.push(await ensureTimesheet(pl.id, d));
    return out;
  });
  app.post('/timesheets/:id/upload', { preHandler: roles(...DELIVERY) }, async (req) => {
    const id = Number((req.params as any).id);
    const file = await req.file();
    if (!file) return { error: 'No file' };
    const path = await saveFile('timesheets', file.filename, await file.toBuffer());
    return update('timesheets', id, { attachment_path: path });
  });
  app.get('/timesheets/:id/attachment', { preHandler: roles(...DELIVERY) }, async (req, reply) => {
    const ts = await one('SELECT attachment_path FROM timesheets WHERE id = $1', [Number((req.params as any).id)]);
    if (!ts?.attachment_path) return reply.code(404).send({ error: 'No attachment' });
    return reply.header('content-disposition', `attachment; filename="${ts.attachment_path.split('/').pop()}"`).send(await readFile(ts.attachment_path));
  });
  // Working days for the month (client holidays): only before the timesheet is invoiced
  app.patch('/timesheets/:id', { preHandler: hr }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const ts = await one('SELECT * FROM timesheets WHERE id = $1', [id]);
    if (!ts) return reply.code(404).send({ error: 'Not found' });
    if (ts.invoice_id) return reply.code(400).send({ error: 'Already invoiced: cancel the invoice first' });
    const b = pick(req.body, ['billable_days']);
    if (b.billable_days !== undefined && !(Number(b.billable_days) > 0 && Number(b.billable_days) <= 31)) return reply.code(400).send({ error: 'Working days must be between 1 and 31' });
    return update('timesheets', id, b);
  });
  app.post('/timesheets/:id/submit', { preHandler: roles(...DELIVERY) }, async (req, reply) => {
    try { return await submitTimesheet(Number((req.params as any).id), pick(req.body, ['hours', 'ot_hours', 'days_worked', 'notes'])); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  // Internal approval when the client approved by email / portal outside RAX (attach proof first)
  app.post('/timesheets/:id/decision', { preHandler: hr }, async (req, reply) => {
    const b = req.body as any;
    try { return await decideTimesheet(Number((req.params as any).id), !!b.approve, `${req.user!.name} (on behalf of client)`, b.reason); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  // ---- Admin: enter and approve in one step (the client approved outside RAX), correct before invoicing, approve in bulk
  app.post('/timesheets/:id/admin-approve', { preHandler: roles() }, async (req, reply) => {
    try { return await adminApproveTimesheet(Number((req.params as any).id), (req.body ?? {}) as any, req.user!); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/timesheets/admin-approve-bulk', { preHandler: roles() }, async (req, reply) => {
    const ids: number[] = (((req.body as any)?.ids ?? []) as any[]).map(Number).filter(Boolean);
    if (!ids.length) return reply.code(400).send({ error: 'Choose timesheets' });
    const approved: number[] = [], skipped: { id: number; name: string; why: string }[] = [];
    for (const id of ids) {
      const ts = await one(`SELECT ts.*, p.full_name FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id WHERE ts.id = $1`, [id]);
      if (!ts) continue;
      if (ts.status !== 'submitted') { skipped.push({ id, name: ts.full_name, why: ts.status === 'approved' ? 'already approved' : `${ts.status}: enter the days or hours first` }); continue; }
      await adminApproveTimesheet(id, { keep: true }, req.user!); approved.push(id);
    }
    return { approved: approved.length, skipped };
  });
  /** A timesheet for a contractor who has none for the month yet (then enter and approve it). */
  app.post('/timesheets/add', { preHandler: roles() }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    if (!/^\d{4}-\d{2}$/.test(String(b.period ?? ''))) return reply.code(400).send({ error: 'Choose the month' });
    const pl = await one('SELECT * FROM placements WHERE id = $1', [Number(b.placement_id)]);
    if (!pl) return reply.code(400).send({ error: 'Choose the contractor' });
    const start = `${b.period}-01`, d = new Date(`${start}T00:00:00Z`), end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    if (pl.start_date > end || (pl.end_date && pl.end_date < start)) return reply.code(400).send({ error: `This assignment runs ${pl.start_date} to ${pl.end_date ?? 'open'}, outside that month` });
    return ensureTimesheet(pl.id, d);
  });
  /** Moving around from one timesheet: the same contractor's other months, and other contractors in the same month. */
  app.get('/timesheets/:id/nav', { preHandler: roles(...DELIVERY) }, async (req, reply) => {
    const ts = await one(`SELECT ts.id, ts.period_start, ts.placement_id, pl.start_date, pl.end_date, pl.client_id FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id WHERE ts.id = $1`, [Number((req.params as any).id)]);
    if (!ts) return reply.code(404).send({ error: 'Not found' });
    const mine = await q(`SELECT id, to_char(period_start, 'YYYY-MM') AS period, status FROM timesheets WHERE placement_id = $1`, [ts.placement_id]);
    const month = (d: string, k: number) => { const x = new Date(`${d.slice(0, 7)}-01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + k); return x.toISOString().slice(0, 7); };
    const first = String(ts.start_date).slice(0, 7), last = ts.end_date ? String(ts.end_date).slice(0, 7) : month(new Date().toISOString(), 0);
    const months: { period: string; id: number | null; status: string | null }[] = [];
    for (let m = month(String(ts.period_start), -12); m <= month(String(ts.period_start), 12); m = month(m, 1)) {
      if (m < first || m > (last > String(ts.period_start).slice(0, 7) ? last : String(ts.period_start).slice(0, 7))) continue;
      const t = mine.find((x: any) => x.period === m);
      months.push({ period: m, id: t?.id ?? null, status: t?.status ?? null });
    }
    const others = await q(`SELECT ts.id, p.full_name, c.name AS client, ts.status FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
      WHERE ts.period_start = $1 ORDER BY (pl.client_id = $2) DESC, c.name, p.full_name`, [ts.period_start, ts.client_id]);
    return { placement_id: ts.placement_id, months, others };
  });
  /**
   * Delete a timesheet (admin), even an approved one, as long as no issued invoice is based on it.
   * A draft invoice loses the timesheet's lines (and is deleted if nothing is left); a payout not yet paid goes too.
   */
  app.delete('/timesheets/:id', { preHandler: roles() }, async (req, reply) => {
    const id = Number((req.params as any).id);
    try { return await deleteTimesheet(id); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  /** Contractors on assignment in a month, and whether they have a timesheet yet. */
  app.get('/timesheets/missing', { preHandler: roles(...DELIVERY) }, async (req) => {
    const period = String((req.query as any).period ?? '');
    if (!/^\d{4}-\d{2}$/.test(period)) return [];
    const start = `${period}-01`, d = new Date(`${start}T00:00:00Z`), end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    return q(`SELECT pl.id AS placement_id, p.full_name, c.name AS client, pl.role_title, pl.rate_unit, pl.bill_rate FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
      WHERE pl.start_date <= $2 AND (pl.end_date IS NULL OR pl.end_date >= $1) AND NOT EXISTS (SELECT 1 FROM timesheets ts WHERE ts.placement_id = pl.id AND ts.period_start = $1::date)
      ORDER BY p.full_name`, [start, end]);
  });

  app.post('/timesheets/:id/remind', { preHandler: roles(...DELIVERY) }, async (req) => {
    const ts = await one(`SELECT ts.*, p.*, p.id AS pid, c.name AS client FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id
      JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id WHERE ts.id = $1`, [Number((req.params as any).id)]);
    if (!ts) return { error: 'Not found' };
    const id = Number((req.params as any).id);
    return notifyPerson({ ...ts, id: ts.pid }, 'timesheet_reminder', { name: ts.full_name.split(' ')[0], period: periodLabel(ts.period_start), client: ts.client, due: ts.period_end, link: timesheetLink(id) }, { type: 'timesheet', id }, ['whatsapp', 'email']);
  });
  app.get('/timesheets/:id/link', { preHandler: roles(...DELIVERY) }, async (req) => ({ link: timesheetLink(Number((req.params as any).id)) }));
  app.post('/timesheets/run-chasers', { preHandler: hr }, async () => ({ sent: (await runTimesheetChasers(new Date())).length }));

  // ---------------- Invoices & receivables
  // contractor names as printed on the invoice (an edit to the name on the invoice wins), in line order
  app.get('/invoices', { preHandler: fin }, async () => q(`SELECT i.*, c.name AS client, (i.total - i.amount_received - i.tds_received) AS outstanding,
      (SELECT array_agg(n ORDER BY first_line) FROM (
         SELECT coalesce(nullif(l.overrides->>'contractor', ''), p.full_name) AS n, min(l.id) AS first_line
         FROM invoice_lines l LEFT JOIN placements pl ON pl.id = l.placement_id LEFT JOIN persons p ON p.id = pl.person_id
         WHERE l.invoice_id = i.id GROUP BY 1) names WHERE n IS NOT NULL) AS contractors
    FROM invoices i JOIN clients c ON c.id = i.client_id ORDER BY i.issue_date DESC, i.id DESC`));
  app.get('/invoices/:id', { preHandler: fin }, async (req) => {
    const id = Number((req.params as any).id);
    const invoice = await one(`SELECT i.*, c.name AS client, c.gstin FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [id]);
    return { invoice, lines: await q('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY id', [id]), payments: await q('SELECT * FROM payments WHERE invoice_id = $1 ORDER BY paid_on', [id]) };
  });
  // ---- on-screen editing, laid out like the invoice template
  app.get('/invoices/:id/editor', { preHandler: fin }, async (req, reply) => {
    try { return await invoiceEditor(Number((req.params as any).id)); } catch (e: any) { return reply.code(404).send({ error: e.message }); }
  });
  app.post('/invoices/:id/editor/layout', { preHandler: fin }, async (req) => editorLayout(Number((req.params as any).id), Math.min(500, Math.max(0, Number((req.body as any)?.lines ?? 0)))));
  app.put('/invoices/:id/editor', { preHandler: fin }, async (req, reply) => {
    const id = Number((req.params as any).id);
    try {
      const r = await saveInvoiceEdit(id, req.body as any, req.user?.id);
      return { ...r, editor: await invoiceEditor(id) };
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/invoices/:id/html', { preHandler: fin }, async (req, reply) => reply.type('text/html').send(await invoiceHtml(Number((req.params as any).id))));
  app.get('/invoices/:id/xlsx', { preHandler: fin }, async (req, reply) => {
    const x = await renderInvoiceXlsx(Number((req.params as any).id));
    return reply.header('content-type', XLSX).header('content-disposition', disposition(x.filename)).header('x-template', encodeURIComponent(x.template)).send(x.buf);
  });
  app.get('/invoices/:id/pdf', { preHandler: fin }, async (req, reply) => {
    const x = await renderInvoicePdf(Number((req.params as any).id));
    if (!x) return reply.code(501).send({ error: 'PDF export needs LibreOffice on the server. Download the Excel file instead.' });
    return reply.header('content-type', 'application/pdf').header('content-disposition', disposition(x.filename).replace(/^attachment/, 'inline')).send(x.buf);
  });

  // ---------------- Invoice templates (master + per-client overrides)
  app.get('/invoice-templates', { preHandler: fin }, async () => ({ templates: (await listTemplates()).map((t: any) => ({ ...t, warnings: t.built_in ? [] : templateWarnings(t.placeholders) })), placeholders: PLACEHOLDER_HELP }));
  app.post('/invoice-templates', { preHandler: roles('admin', 'finance') }, async (req, reply) => {
    let name = '', filename = '', buf: Buffer | null = null, master = false;
    for await (const part of req.parts()) {
      if (part.type === 'file') { filename = part.filename; buf = await part.toBuffer(); }
      else if (part.fieldname === 'name') name = String(part.value ?? '');
      else if (part.fieldname === 'make_master') master = String(part.value) === 'true';
    }
    if (!buf) return reply.code(400).send({ error: 'Choose an .xlsx file' });
    try {
      const t: any = await uploadTemplate(name, filename, buf, req.user?.id);
      if (master) await setMaster(t.id);
      return { ...t, is_master: master };
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/invoice-templates/:id/master', { preHandler: roles('admin', 'finance') }, async (req, reply) => {
    try { return await setMaster(Number((req.params as any).id)); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.patch('/invoice-templates/:id', { preHandler: roles('admin', 'finance') }, async (req) => update('invoice_templates', Number((req.params as any).id), pick(req.body, ['name'])));
  app.delete('/invoice-templates/:id', { preHandler: roles('admin', 'finance') }, async (req, reply) => {
    try { return await deleteTemplate(Number((req.params as any).id)); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/invoice-templates/:id/file', { preHandler: fin }, async (req, reply) => {
    const t = await one('SELECT * FROM invoice_templates WHERE id = $1', [Number((req.params as any).id)]);
    if (!t) return reply.code(404).send({ error: 'Not found' });
    return reply.header('content-type', XLSX).header('content-disposition', disposition(`${t.name}.xlsx`)).send(await templateBytes(t));
  });
  app.get('/invoice-templates/:id/sample', { preHandler: fin }, async (req, reply) => {
    try { const x = await previewTemplate(Number((req.params as any).id)); return reply.header('content-type', XLSX).header('content-disposition', disposition(x.filename)).send(x.buf); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/clients/:id/invoice-template', { preHandler: fin }, async (req) => templateFor(Number((req.params as any).id)));

  app.post('/invoices/run', { preHandler: fin }, async (req) => {
    const b = req.body as any;
    return runInvoices(b.period_start, b.period_end, b.client_id ? Number(b.client_id) : undefined, new Date(), { dryRun: !!b.preview });
  });
  app.delete('/invoices/:id', { preHandler: fin }, async (req, reply) => {
    try { return await deleteDraftInvoice(Number((req.params as any).id)); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  /** Delete several drafts at once; anything that is not a deletable draft is listed and left alone. */
  app.post('/invoices/delete-drafts', { preHandler: fin }, async (req) => {
    const ids: number[] = ((req.body as any)?.ids ?? []).map(Number);
    const deleted: string[] = [], skipped: { id: number; error: string }[] = [];
    // highest numbers first, so freed numbers are reused from the bottom up
    const rows = await q('SELECT id FROM invoices WHERE id = ANY($1) ORDER BY seq DESC NULLS LAST, id DESC', [ids]);
    for (const r of rows) { try { deleted.push((await deleteDraftInvoice(r.id)).number); } catch (e: any) { skipped.push({ id: r.id, error: e.message }); } }
    return { deleted, skipped };
  });
  app.post('/invoices/:id/issue', { preHandler: fin }, async (req) => {
    const id = Number((req.params as any).id);
    const inv = await one(`UPDATE invoices SET status = 'issued', issue_date = CURRENT_DATE,
      due_date = CURRENT_DATE + (SELECT payment_terms_days FROM clients WHERE id = invoices.client_id) WHERE id = $1 AND status = 'draft' RETURNING *`, [id]);
    // optionally register the IRN straight away; the invoice stays issued even if that fails (retry from the invoice)
    const s: any = await getSettings();
    if (inv && s.einvoice_enabled !== 'no' && s.einvoice_auto_on_issue === 'yes' && (await irpActive())) {
      try { return { ...inv, einvoice: { ok: true, ...(await registerViaApi(id, req.user!.id)) } }; }
      catch (e: any) { return { ...inv, einvoice: { ok: false, error: e.message, problems: e instanceof EInvoiceProblems ? e.problems : undefined } }; }
    }
    return inv;
  });
  app.post('/invoices/:id/cancel', { preHandler: fin }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const inv = await one('SELECT * FROM invoices WHERE id = $1', [id]);
    if (!inv) return reply.code(404).send({ error: 'Not found' });
    if (Number(inv.amount_received) > 0) return reply.code(400).send({ error: 'Payments are recorded against this invoice' });
    if (inv.einv_status === 'registered') return reply.code(400).send({ error: 'This invoice has an e-invoice IRN. Cancel the IRN on the IRP (within 24 hours of registration) and record it here first, or issue a credit note.' });
    await q(`UPDATE timesheets SET invoice_id = NULL WHERE invoice_id = $1`, [id]);
    return one(`UPDATE invoices SET status = 'cancelled' WHERE id = $1 RETURNING *`, [id]);
  });

  // ---------------- GST e-invoicing (INV-01 JSON out, IRN + signed QR back in)
  app.get('/invoices/:id/einvoice', { preHandler: fin }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const info = await einvoiceInfo(id);
    if (!info) return reply.code(404).send({ error: 'Not found' });
    const s: any = await getSettings();
    const check = info.einv_status === 'registered' ? null : await buildEInvoice(id).then(({ payload, errors, warnings }) => ({ payload, errors, warnings }));
    const { signed_qr, ...rest } = info as any;
    return { ...rest, has_qr: !!signed_qr, check, enabled: s.einvoice_enabled !== 'no', api: await irpActive(), api_mode: (await irpActive()) ? (await irpStatus()).mode : null, method: s.einvoice_method === 'api' ? 'api' : 'portal', applies_30_day: s.einvoice_30_day_limit === 'yes', cancel_reasons: CANCEL_REASONS, supply_types: SUPPLY_TYPES };
  });
  /** INV-01 JSON for one or more invoices, ready for the IRP's bulk upload (or a GSP). Refuses if any has errors. */
  app.get('/einvoice/json', { preHandler: fin }, async (req, reply) => {
    const ids = String((req.query as any).ids ?? '').split(',').map(Number).filter(Boolean);
    if (!ids.length) return reply.code(400).send({ error: 'Choose invoices' });
    const problems: any[] = [], payloads = new Map<number, any>(), numbers: string[] = [];
    for (const id of ids) {
      const b = await buildEInvoice(id);
      if (b.invoice.einv_status === 'registered') { problems.push({ id, number: b.invoice.number, errors: [{ field: 'IRN', message: 'Already registered on the IRP' }] }); continue; }
      if (b.errors.length) problems.push({ id, number: b.invoice.number, errors: b.errors });
      else { payloads.set(id, b.payload); numbers.push(b.invoice.number); }
    }
    if (problems.length) return reply.code(400).send({ error: `${problems.length} invoice(s) need fixing before they can be registered`, problems });
    await markExported([...payloads.keys()], payloads, req.user!.id);
    const name = ids.length === 1 ? `e-invoice ${numbers[0].replace(/[/\\]/g, '-')}.json` : `e-invoices ${numbers.length} ${new Date().toISOString().slice(0, 10)}.json`;
    reply.header('content-type', 'application/json; charset=utf-8').header('content-disposition', disposition(name));
    return reply.send(JSON.stringify([...payloads.values()], null, 2));
  });
  /** The IRP's or GSP's answer: JSON (single, wrapped or bulk), the bulk result as Excel/CSV, or a signed QR code. */
  app.post('/einvoice/import', { preHandler: fin }, async (req, reply) => {
    let buf: Buffer, name = '';
    let invoiceId: number | undefined;
    if (req.isMultipart()) {
      const file = await req.file();
      if (!file) return reply.code(400).send({ error: 'Choose the file the IRP gave you' });
      buf = await file.toBuffer(); name = file.filename;
      const f = (file.fields as any)?.invoice_id; invoiceId = f?.value ? Number(f.value) : undefined;
    } else {
      const b = (req.body ?? {}) as any;
      if (!String(b.text ?? '').trim()) return reply.code(400).send({ error: 'Paste what the IRP returned' });
      buf = Buffer.from(String(b.text)); invoiceId = b.invoice_id ? Number(b.invoice_id) : undefined;
    }
    let parsed;
    try { parsed = await readIrpFile(buf, name); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
    if (!parsed.results.length && !parsed.failures.length) return reply.code(400).send({ error: 'No IRN found. Use the response the IRP or your GSP gave after registering: it contains Irn, AckNo, AckDt and SignedQRCode.' });
    return importIrpResults(parsed, req.user!.id, invoiceId);
  });
  /** Typed in from the IRP screen: IRN, Ack No, Ack Date and the Signed QR Code. */
  app.post('/invoices/:id/einvoice/register', { preHandler: fin }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body ?? {}) as any;
    const signedQr = String(b.signed_qr ?? '').trim() || null;
    const qrData = signedQr ? decodeSigned(signedQr) : null;
    if (signedQr && !qrData) return reply.code(400).send({ error: 'The Signed QR Code could not be read. Copy all of it: three long parts separated by dots.' });
    const irn = String(b.irn ?? qrData?.Irn ?? '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(irn)) return reply.code(400).send({ error: 'The IRN is 64 letters and digits (0-9, a-f)' });
    const ackNo = String(b.ack_no ?? '').replace(/\s/g, '') || null;
    if (ackNo && !/^\d{10,20}$/.test(ackNo)) return reply.code(400).send({ error: 'The Ack No is a number of 10 to 20 digits' });
    const ackDate = parseIrpDate(b.ack_date) ?? parseIrpDate(qrData?.IrnDt);
    if (!ackDate) return reply.code(400).send({ error: 'Add the Ack Date' });
    try {
      return await saveRegistration(id, { docNo: qrData?.DocNo ?? null, sellerGstin: qrData?.SellerGstin ?? null, irn, ackNo, ackDate, signedQr, signedInvoice: null, qrData, status: 'ACT', raw: { entered: true } }, req.user!.id);
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  // ---- live connection to the e-invoice system (GSP / IRP API)
  app.get('/einvoice/connection', { preHandler: fin }, async () => ({ ...(await irpStatus()), auto_on_issue: (await getSettings() as any).einvoice_auto_on_issue === 'yes', method: (await getSettings() as any).einvoice_method === 'api' ? 'api' : 'portal' }));
  app.post('/einvoice/connection/test', { preHandler: fin }, async (req, reply) => {
    try { return await testIrpConnection(); } catch (e: any) { return einvError(reply, e); }
  });
  app.post('/invoices/:id/einvoice/generate', { preHandler: fin }, async (req, reply) => {
    const id = Number((req.params as any).id);
    try { return await registerViaApi(id, req.user!.id); } catch (e: any) { return einvError(reply, e, { id }); }
  });
  /** Several invoices, one after another; each result reported separately. */
  app.post('/einvoice/generate', { preHandler: fin }, async (req, reply) => {
    const ids = ((req.body as any)?.ids ?? []).map(Number).filter(Boolean) as number[];
    if (!ids.length) return reply.code(400).send({ error: 'Choose invoices' });
    const done: any[] = [], failed: any[] = [];
    for (const id of ids) {
      const inv = await one('SELECT number FROM invoices WHERE id = $1', [id]);
      try { done.push(await registerViaApi(id, req.user!.id)); }
      catch (e: any) {
        failed.push({ id, number: inv?.number ?? `#${id}`, error: e.message, errors: e instanceof EInvoiceProblems ? e.problems : undefined });
        if (e instanceof IrpApiError && e.kind !== 'irp') { // sign-in or network trouble: the rest would fail the same way
          for (const rest of ids.slice(ids.indexOf(id) + 1)) failed.push({ id: rest, number: (await one('SELECT number FROM invoices WHERE id = $1', [rest]))?.number, error: 'Not sent: ' + e.message });
          break;
        }
      }
    }
    return { done, failed };
  });
  app.post('/invoices/:id/einvoice/fetch', { preHandler: fin }, async (req, reply) => {
    try { return await fetchViaApi(Number((req.params as any).id), req.user!.id); } catch (e: any) { return einvError(reply, e); }
  });
  app.post('/invoices/:id/einvoice/cancel', { preHandler: fin }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    // with the live connection the IRN is cancelled on the IRP too; "record_only" just notes a cancellation done elsewhere
    if ((await irpActive()) && !b.record_only) {
      try { return await cancelViaApi(Number((req.params as any).id), String(b.reason ?? ''), String(b.remark ?? ''), req.user!.id); } catch (e: any) { return einvError(reply, e); }
    }
    try { return await recordCancellation(Number((req.params as any).id), String(b.reason ?? ''), String(b.remark ?? ''), req.user!.id, b.cancelled_at ? parseIrpDate(b.cancelled_at) ?? undefined : undefined); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/invoices/:id/einvoice/qr.png', { preHandler: fin }, async (req, reply) => {
    const e = await one(`SELECT ie.signed_qr, i.number FROM invoice_einvoice ie JOIN invoices i ON i.id = ie.invoice_id WHERE ie.invoice_id = $1 AND i.einv_status = 'registered'`, [Number((req.params as any).id)]);
    if (!e?.signed_qr) return reply.code(404).send({ error: 'No signed QR code for this invoice' });
    reply.header('content-type', 'image/png').header('content-disposition', disposition(`e-invoice QR ${e.number.replace(/[/\\]/g, '-')}.png`));
    return reply.send(await qrPng(e.signed_qr));
  });
  app.post('/invoices/:id/payments', { preHandler: fin }, async (req, reply) => {
    const b = req.body as any;
    try { return await recordPayment(Number((req.params as any).id), Number(b.amount), Number(b.tds_amount ?? 0), b.paid_on, b.reference); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/invoices/:id/remind', { preHandler: fin }, async (req, reply) => {
    try { return await sendInvoiceReminder(Number((req.params as any).id)); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/reports/ageing', { preHandler: fin }, async () => ageing());

  // ---------------- Contractor payouts
  app.get('/payouts', { preHandler: fin }, async () => q(`SELECT po.*, p.full_name, c.name AS client, ts.period_start, i.number AS invoice_number, i.status AS invoice_status,
      (SELECT account_last4 FROM contractor_bank_accounts b WHERE b.person_id = po.person_id) AS bank_last4
    FROM payouts po JOIN persons p ON p.id = po.person_id JOIN placements pl ON pl.id = po.placement_id JOIN clients c ON c.id = pl.client_id
    LEFT JOIN timesheets ts ON ts.id = po.timesheet_id LEFT JOIN invoices i ON i.id = coalesce(po.invoice_id, ts.invoice_id) ORDER BY po.id DESC`));
  app.post('/payouts/run', { preHandler: fin }, async (req) => { const b = req.body as any; return runPayouts(b.period_start, b.period_end); });
  app.post('/payouts/approve', { preHandler: roles('finance') }, async (req) => q(`UPDATE payouts SET status = 'approved' WHERE id = ANY($1) AND status = 'pending' RETURNING *`, [(req.body as any).ids ?? []]));
  app.post('/payouts/:id/paid', { preHandler: roles('finance') }, async (req, reply) => {
    try { const b = req.body as any; return await markPayoutPaid(Number((req.params as any).id), b.reference, b.paid_on); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/payouts/bank-file', { preHandler: roles('finance') }, async (req, reply) => {
    const { csv } = await payoutBankCsv();
    return reply.header('content-type', 'text/csv').header('content-disposition', `attachment; filename="payouts-${new Date().toISOString().slice(0, 10)}.csv"`).send(csv);
  });
  app.get('/payouts/bank-file/check', { preHandler: roles('finance') }, async () => { const r = await payoutBankCsv(); return { count: r.count, missingBank: r.missingBank }; });
}

async function deleteTimesheet(id: number) {
  const ts = await one(`SELECT ts.*, p.full_name, to_char(ts.period_start, 'Mon YYYY') AS month, i.number AS invoice_number, i.status AS invoice_status, i.einv_status
    FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id LEFT JOIN invoices i ON i.id = ts.invoice_id WHERE ts.id = $1`, [id]);
  if (!ts) throw new Error('Timesheet not found');
  const lineInv = await q(`SELECT DISTINCT i.id, i.number, i.status, i.einv_status FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.timesheet_id = $1`, [id]);
  const invoices = [...new Map([...lineInv, ...(ts.invoice_id ? [{ id: ts.invoice_id, number: ts.invoice_number, status: ts.invoice_status, einv_status: ts.einv_status }] : [])].map((x: any) => [x.id, x])).values()];
  const issued = invoices.find((x: any) => x.status !== 'draft' && x.status !== 'cancelled' || x.einv_status === 'registered');
  if (issued) throw new Error(`Invoice ${issued.number} (${issued.status}) is based on this timesheet: cancel it or raise a credit note first`);
  const payout = ts.payout_id ? await one('SELECT * FROM payouts WHERE id = $1', [ts.payout_id]) : await one('SELECT * FROM payouts WHERE timesheet_id = $1', [id]);
  if (payout?.status === 'paid') throw new Error(`${ts.full_name} was already paid for ${ts.month} from this timesheet`);
  const s = await getSettings();
  const out = await tx(async (c) => {
    if (payout) await c.query('DELETE FROM payouts WHERE id = $1', [payout.id]);
    const touched: string[] = [], removed: string[] = [];
    for (const inv of invoices as any[]) {
      if (inv.status === 'cancelled') { await c.query('UPDATE invoice_lines SET timesheet_id = NULL WHERE invoice_id = $1 AND timesheet_id = $2', [inv.id, id]); continue; }
      await c.query('DELETE FROM invoice_lines WHERE invoice_id = $1 AND timesheet_id = $2', [inv.id, id]);
      const left = (await c.query('SELECT coalesce(sum(amount), 0)::float AS sub, count(*)::int AS n FROM invoice_lines WHERE invoice_id = $1', [inv.id])).rows[0];
      if (!left.n) { await c.query('UPDATE timesheets SET invoice_id = NULL WHERE invoice_id = $1', [inv.id]); await c.query('UPDATE payouts SET invoice_id = NULL WHERE invoice_id = $1', [inv.id]); await c.query('DELETE FROM invoices WHERE id = $1', [inv.id]); removed.push(inv.number); continue; }
      const full = (await c.query('SELECT i.*, cl.state_code, cl.gstin, cl.gst_supply_type FROM invoices i JOIN clients cl ON cl.id = i.client_id WHERE i.id = $1', [inv.id])).rows[0];
      const g = gstSplit(left.sub, full.state_code ?? (full.gstin ? String(full.gstin).slice(0, 2) : null), s.company_state_code, s.gst_rate, full.gst_supply_type ?? 'B2B');
      await c.query('UPDATE invoices SET subtotal = $2, cgst = $3, sgst = $4, igst = $5, total = $6 WHERE id = $1', [inv.id, left.sub, g.cgst, g.sgst, g.igst, Math.round((left.sub + g.cgst + g.sgst + g.igst) * 100) / 100]);
      touched.push(inv.number);
    }
    await c.query('DELETE FROM timesheets WHERE id = $1', [id]);
    return { deleted: `${ts.full_name} · ${ts.month}`, invoices_updated: touched, invoices_deleted: removed, payout_removed: !!payout };
  });
  await refreshLaterMonths(ts.placement_id, '0000-00'); // the leave balance carried into later months
  return out;
}
