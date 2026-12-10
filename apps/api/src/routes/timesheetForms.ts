import type { FastifyInstance } from 'fastify';
import { q, one, update } from '../db/index.js';
import { roles, DELIVERY } from '../lib/auth.js';
import { saveFile, readFile } from '../lib/storage.js';
import { loadForm, saveForm, editProblem, totals, type Day } from '../lib/timesheetForm.js';
import { readTimesheetFile, checksFor, matchContractor } from '../lib/timesheetImport.js';
import { ensureTimesheet, submitTimesheet, decideTimesheet, adminApproveTimesheet, periodLabel } from '../lib/hr.js';
import { fillTemplate } from '../lib/xlsxTemplate.js';
import { getSettings } from '../lib/settings.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates/timesheet-form.xlsx');
const KIND_LABEL: Record<string, string> = { work: 'Working day', weekend: 'Weekend', holiday: 'Holiday', leave: 'Leave', unbooked: 'Not on assignment' };
const canEdit = roles('hr_ops', 'account_manager');
const disposition = (name: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** Day-by-day timesheet form: view, edit, submit, approve (admin), read client files, download as Excel. */
export default async function timesheetFormRoutes(app: FastifyInstance) {
  const view = async (id: number, role: string) => {
    const f = await loadForm(id);
    if (!f) return null;
    const problem = editProblem(f, role);
    return { ...f, can_edit: !problem && ['admin', 'hr_ops', 'account_manager'].includes(role), edit_problem: problem, can_approve: role === 'admin' && !f.invoice_id,
      period_label: periodLabel(f.period_start), kind_labels: KIND_LABEL };
  };

  app.get('/timesheets/:id/form', { preHandler: roles(...DELIVERY) }, async (req, reply) => {
    const v = await view(Number((req.params as any).id), req.user!.role);
    return v ?? reply.code(404).send({ error: 'Not found' });
  });

  /** Save the form. `source` records a file it was filled from (kept as the timesheet's proof). */
  const save = async (req: any) => {
    const id = Number(req.params.id);
    const b = req.body ?? {};
    await saveForm(id, { header: b.header, days: b.days, working_days: b.working_days }, req.user.role, req.user);
    if (b.source?.path && String(b.source.path).startsWith('timesheet-imports/')) {
      await update('timesheets', id, { attachment_path: b.source.path, source: `import:${String(b.source.format ?? 'file').slice(0, 30)}`, source_filename: String(b.source.filename ?? '').slice(0, 200) || null, imported_at: new Date() });
    }
    return id;
  };
  app.put('/timesheets/:id/form', { preHandler: canEdit }, async (req, reply) => {
    try { const id = await save(req); return view(id, req.user!.role); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  /** Save and send to the client approver (the usual route). */
  app.post('/timesheets/:id/form/submit', { preHandler: canEdit }, async (req, reply) => {
    try {
      const id = await save(req);
      const ts = await one('SELECT status FROM timesheets WHERE id = $1', [id]);
      if (ts!.status === 'approved') return reply.code(400).send({ error: 'Already approved' });
      await submitTimesheet(id, {});
      return view(id, req.user!.role);
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  /** Admin: save and approve (the client approved outside RAX), or correct an approved one before invoicing. */
  app.post('/timesheets/:id/form/approve', { preHandler: roles() }, async (req, reply) => {
    try {
      const id = await save(req);
      const b = (req.body ?? {}) as any;
      await adminApproveTimesheet(id, { keep: true, anyStatus: true, client_approver: b.client_approver, approved_on: b.approved_on }, req.user!);
      return view(id, req.user!.role);
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/timesheets/:id/form/reject', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id), reason = String((req.body as any)?.reason ?? '').trim();
    if (!reason) return reply.code(400).send({ error: 'Say why it is sent back' });
    try {
      const ts = await one('SELECT status, invoice_id FROM timesheets WHERE id = $1', [id]);
      if (ts?.status === 'approved') {
        if (req.user!.role !== 'admin') return reply.code(403).send({ error: 'Only an admin can reopen an approved timesheet' });
        if (ts.invoice_id) return reply.code(400).send({ error: 'Already invoiced: cancel the invoice first' });
        await update('timesheets', id, { status: 'rejected', rejection_reason: reason, approved_by: `${req.user!.name} (reopened)` });
      } else await decideTimesheet(id, false, req.user!.name, reason);
      return view(id, req.user!.role);
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  /** Read client timesheet files (Excel, CSV, PDF): nothing is saved but the files, which wait to be attached. */
  app.post('/timesheets/import/read', { preHandler: canEdit }, async (req, reply) => {
    if (!req.isMultipart()) return reply.code(400).send({ error: 'Choose the timesheet files' });
    const items: any[] = [];
    let period: string | undefined, forTimesheet: number | undefined;
    for await (const part of req.parts()) {
      if (part.type !== 'file') { if (part.fieldname === 'period' && /^\d{4}-\d{2}$/.test(String(part.value))) period = String(part.value); if (part.fieldname === 'timesheet_id') forTimesheet = Number(part.value); continue; }
      const buf = await part.toBuffer();
      const item: any = { filename: part.filename };
      try {
        const stored = await saveFile('timesheet-imports', part.filename, buf);
        item.path = stored;
        const p = await readTimesheetFile(buf, part.filename, period);
        const t = totals(p.days);
        const working = p.declared.working_days ?? t.working_days;
        const m = await matchContractor(p, part.filename);
        Object.assign(item, { parsed: p, totals: t, working_days: working, checks: checksFor(p, working), match: { best: m.best, candidates: m.candidates }, everyone: m.everyone.map((x: any) => ({ placement_id: x.placement_id, full_name: x.full_name, client: x.client, role_title: x.role_title, rate_unit: x.rate_unit, timesheet_status: x.timesheet_status, invoice_id: x.invoice_id })) });
      } catch (e: any) { item.error = e.message; }
      items.push(item);
    }
    if (!items.length) return reply.code(400).send({ error: 'Choose the timesheet files' });
    if (forTimesheet) { // filling one form: say if the file is for someone else
      const ts = await one('SELECT ts.placement_id, ts.period_start::text AS ps FROM timesheets ts WHERE ts.id = $1', [forTimesheet]);
      for (const it of items) if (it.parsed && ts) {
        it.same_month = it.parsed.period_start === ts.ps;
        it.same_person = !it.match?.best || it.match.best.placement_id === ts.placement_id;
      }
    }
    return { items };
  });

  /** Save read files as timesheets: create the month's timesheet if needed, fill the days, attach the file, approve (admin) or leave for approval. */
  app.post('/timesheets/import/apply', { preHandler: canEdit }, async (req, reply) => {
    const list: any[] = ((req.body as any)?.items ?? []).filter((x: any) => x && x.placement_id);
    if (!list.length) return reply.code(400).send({ error: 'Choose who each file is for' });
    const isAdmin = req.user!.role === 'admin';
    const results: any[] = [];
    for (const it of list) {
      const who = String(it.filename ?? 'file');
      try {
        if (!/^\d{4}-\d{2}-01$/.test(String(it.period_start))) throw new Error('no month');
        const pl = await one('SELECT pl.*, p.full_name FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.id = $1', [Number(it.placement_id)]);
        if (!pl) throw new Error('That assignment no longer exists');
        const ts = await ensureTimesheet(pl.id, new Date(it.period_start + 'T00:00:00Z'));
        const f = await loadForm(ts.id);
        const p = editProblem(f, req.user!.role);
        if (p) throw new Error(`${pl.full_name}, ${periodLabel(it.period_start)}: ${p}`);
        await saveForm(ts.id, { header: it.header, days: it.days, working_days: it.working_days }, req.user!.role, req.user!);
        if (it.path && String(it.path).startsWith('timesheet-imports/')) await update('timesheets', ts.id, { attachment_path: it.path, source: `import:${String(it.format ?? 'file').slice(0, 30)}`, source_filename: who.slice(0, 200), imported_at: new Date() });
        if (it.header?.client_employee_ref && !pl.client_employee_ref) await q('UPDATE placements SET client_employee_ref = $2 WHERE id = $1', [pl.id, String(it.header.client_employee_ref).slice(0, 60)]);
        let status = (await one('SELECT status FROM timesheets WHERE id = $1', [ts.id]))!.status;
        if (it.approve && isAdmin) { await adminApproveTimesheet(ts.id, { keep: true, anyStatus: true, client_approver: it.client_approver, approved_on: it.approved_on }, req.user!); status = 'approved'; }
        else if (status !== 'approved') { await update('timesheets', ts.id, { status: 'submitted', submitted_at: new Date(), rejection_reason: null }); status = 'submitted'; }
        const t = await one('SELECT days_worked, hours, billable_days FROM timesheets WHERE id = $1', [ts.id]);
        results.push({ filename: who, timesheet_id: ts.id, name: pl.full_name, status, days_worked: Number(t!.days_worked), hours: Number(t!.hours), working_days: Number(t!.billable_days) });
      } catch (e: any) { results.push({ filename: who, error: e.message }); }
    }
    return { results };
  });

  /** The timesheet as an Excel sheet in the daily layout, ready to print and sign. */
  app.get('/timesheets/:id/form.xlsx', { preHandler: roles(...DELIVERY) }, async (req, reply) => {
    const f = await loadForm(Number((req.params as any).id));
    if (!f) return reply.code(404).send({ error: 'Not found' });
    const s: any = await getSettings();
    const t = f.totals;
    const fmt = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const leaveRest = [f.leave_taken, f.leave_lop, f.leave_carry_out].map((x) => (x == null ? '–' : Number(x))).join(' / ');
    const approvedOn = f.status === 'approved' && f.approved_at ? new Date(f.approved_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';
    const buf = await fillTemplate(await fs.readFile(TEMPLATE), {
      fields: {
        company: s.company_name ?? '', name: f.full_name, client: f.client, role: f.role_title ?? '', project: f.project ?? '', employee_ref: f.client_employee_ref ?? f.pl_employee_ref ?? '',
        manager: f.client_manager ?? f.client_approver ?? '', period: `${fmt(f.period_start)} to ${fmt(f.period_end)}`, status: f.status,
        calendar_days: t.calendar_days, working_days: Number(f.billable_days) || t.working_days, days_worked: t.days_worked, hours: t.hours, ot_hours: t.ot_hours,
        leave_carry_in: f.leave_carry_in == null ? '' : Number(f.leave_carry_in), leave_allowed: f.leave_allowed == null ? '' : Number(f.leave_allowed), leave_rest: leaveRest,
        notes: f.notes ?? '', approved_by: f.status === 'approved' ? String(f.approved_by ?? '').split(' · ')[0] : '', approved_on: approvedOn,
      },
      lines: (f.days as Day[]).map((d) => ({
        date: fmt(d.day), dow: new Date(d.day + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }), type: KIND_LABEL[d.kind] ?? d.kind,
        billed: Number(d.billed), hours: Number(d.hours), ot: Number(d.ot_hours) || '', tasks: d.tasks ?? '', client_status: d.client_status ?? '',
      })),
    });
    const name = `Timesheet ${f.full_name} ${new Date(f.period_start + 'T00:00:00Z').toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })}.xlsx`;
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', disposition(name));
    return reply.send(buf);
  });

  /** The file a timesheet was filled from (or its proof). */
  app.get('/timesheets/:id/source', { preHandler: roles(...DELIVERY) }, async (req, reply) => {
    const ts = await one('SELECT attachment_path, source_filename FROM timesheets WHERE id = $1', [Number((req.params as any).id)]);
    if (!ts?.attachment_path) return reply.code(404).send({ error: 'No file' });
    reply.header('content-disposition', disposition(ts.source_filename ?? path.basename(ts.attachment_path)));
    return reply.send(await readFile(ts.attachment_path));
  });
}

