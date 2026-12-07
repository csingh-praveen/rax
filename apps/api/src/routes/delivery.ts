import type { FastifyInstance } from 'fastify';
import { q, one, update } from '../db/index.js';
import { roles, FINANCE, DELIVERY } from '../lib/auth.js';
import { createPlacement, ensureTimesheet, submitTimesheet, decideTimesheet, timesheetLink, runTimesheetChasers } from '../lib/hr.js';
import { runInvoices, recordPayment, runPayouts, markPayoutPaid, payoutBankCsv, ageing, invoiceHtml, sendInvoiceReminder } from '../lib/accounting.js';
import { notifyPerson } from '../lib/messaging.js';
import { saveFile, readFile } from '../lib/storage.js';
import { periodLabel } from '../lib/hr.js';
import { renderInvoiceXlsx, renderInvoicePdf, listTemplates, uploadTemplate, setMaster, deleteTemplate, previewTemplate, templateBytes, templateFor, PLACEHOLDER_HELP, templateWarnings } from '../lib/invoiceTemplate.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const disposition = (name: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

const pick = (b: any, keys: string[]) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k] === '' ? null : b[k]]));
const hr = roles('hr_ops', 'account_manager');
const fin = roles(...FINANCE);

export default async function deliveryRoutes(app: FastifyInstance) {
  // ---------------- Placements (contractors on assignment)
  app.get('/placements', { preHandler: roles(...DELIVERY) }, async (req) => {
    const { status } = req.query as any;
    return q(`SELECT pl.*, p.full_name, p.phone, p.email, c.name AS client, ct.name AS approver,
        round(CASE WHEN pl.bill_rate > 0 THEN (pl.bill_rate - pl.pay_rate) / pl.bill_rate * 100 END, 1) AS margin_pct
      FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id LEFT JOIN contacts ct ON ct.id = pl.approver_contact_id
      ${status ? 'WHERE pl.status = $1' : ''} ORDER BY pl.status, p.full_name`, status ? [status] : []);
  });
  app.post('/placements', { preHandler: hr }, async (req) => createPlacement(req.body as any));
  app.patch('/placements/:id', { preHandler: hr }, async (req) =>
    update('placements', Number((req.params as any).id), pick(req.body, ['bill_rate', 'pay_rate', 'rate_unit', 'start_date', 'end_date', 'approver_contact_id', 'payout_policy', 'tds_pct', 'status', 'onboarding', 'role_title'])));

  // ---------------- Timesheets
  app.get('/timesheets', { preHandler: roles(...DELIVERY) }, async (req) => {
    const { status, period } = req.query as any; // period = YYYY-MM
    const p: any[] = []; const w: string[] = [];
    if (status) { p.push(status); w.push(`ts.status = $${p.length}`); }
    if (period) { p.push(`${period}-01`); w.push(`ts.period_start = $${p.length}::date`); }
    return q(`SELECT ts.*, pl.rate_unit, pl.role_title, p.full_name, p.id AS person_id, c.name AS client FROM timesheets ts
      JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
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
  app.get('/invoices', { preHandler: fin }, async () => q(`SELECT i.*, c.name AS client, (i.total - i.amount_received - i.tds_received) AS outstanding FROM invoices i JOIN clients c ON c.id = i.client_id ORDER BY i.issue_date DESC, i.id DESC`));
  app.get('/invoices/:id', { preHandler: fin }, async (req) => {
    const id = Number((req.params as any).id);
    const invoice = await one(`SELECT i.*, c.name AS client, c.gstin FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [id]);
    return { invoice, lines: await q('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY id', [id]), payments: await q('SELECT * FROM payments WHERE invoice_id = $1 ORDER BY paid_on', [id]) };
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
    return runInvoices(b.period_start, b.period_end, b.client_id ? Number(b.client_id) : undefined);
  });
  app.post('/invoices/:id/issue', { preHandler: fin }, async (req) => {
    const id = Number((req.params as any).id);
    return one(`UPDATE invoices SET status = 'issued', issue_date = CURRENT_DATE,
      due_date = CURRENT_DATE + (SELECT payment_terms_days FROM clients WHERE id = invoices.client_id) WHERE id = $1 AND status = 'draft' RETURNING *`, [id]);
  });
  app.post('/invoices/:id/cancel', { preHandler: fin }, async (req) => {
    const id = Number((req.params as any).id);
    await q(`UPDATE timesheets SET invoice_id = NULL WHERE invoice_id = $1`, [id]);
    return one(`UPDATE invoices SET status = 'cancelled' WHERE id = $1 AND amount_received = 0 RETURNING *`, [id]);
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
