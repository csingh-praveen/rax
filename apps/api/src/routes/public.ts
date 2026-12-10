import type { FastifyInstance } from 'fastify';
import { q, one, update } from '../db/index.js';
import { verifyLink } from '../lib/auth.js';
import { submitTimesheet, decideTimesheet, periodLabel } from '../lib/hr.js';
import { loadForm, saveForm } from '../lib/timesheetForm.js';
import { applyReply } from '../lib/interviews.js';
import { saveFile } from '../lib/storage.js';
import { config } from '../config.js';
import { getSettings } from '../lib/settings.js';

const bad = (reply: any, e: any) => reply.code(400).send({ error: /jwt|token|signature/i.test(String(e?.message)) ? 'This link is invalid or has expired' : e?.message });

/** Magic-link endpoints for contractors and client approvers, plus provider webhooks. No login. */
export default async function publicRoutes(app: FastifyInstance) {
  const tsView = async (id: number) => one(`SELECT ts.id, ts.period_start, ts.period_end, ts.hours, ts.ot_hours, ts.days_worked, ts.billable_days, ts.status, ts.notes,
      ts.rejection_reason, pl.rate_unit, pl.role_title, p.full_name, c.name AS client FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id
      JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id WHERE ts.id = $1`, [id]);

  /** With the day-by-day form: days, totals and what may still be changed. */
  const formView = async (id: number) => {
    const ts = await tsView(id);
    const f = await loadForm(id);
    return { ...ts, period_label: periodLabel(ts!.period_start), days: f?.days ?? [], totals: f?.totals, project: f?.project, client_manager: f?.client_manager, editable: !f?.invoice_id && ts!.status !== 'approved' };
  };
  app.get('/public/timesheet/:token', async (req, reply) => {
    try { return await formView(verifyLink((req.params as any).token, 'timesheet')); }
    catch (e) { return bad(reply, e); }
  });
  app.post('/public/timesheet/:token', async (req, reply) => {
    try {
      const id = verifyLink((req.params as any).token, 'timesheet');
      const data: any = {};
      if (req.isMultipart()) {
        for await (const part of req.parts()) {
          if (part.type === 'file') data.attachment_path = await saveFile('timesheets', part.filename, await part.toBuffer());
          else data[part.fieldname] = part.value;
        }
      } else Object.assign(data, req.body);
      // the day-by-day form (days sent as JSON, or as a JSON field next to a file)
      const days = typeof data.days === 'string' ? JSON.parse(data.days) : data.days;
      if (Array.isArray(days)) {
        const header = Object.fromEntries(Object.entries({ notes: data.notes, project: data.project }).filter(([, v]) => v !== undefined && v !== null));
        await saveForm(id, { days, header }, 'contractor');
        await submitTimesheet(id, data.attachment_path ? { attachment_path: data.attachment_path } : {});
        return formView(id);
      }
      const clean = { hours: data.hours != null ? Number(data.hours) : undefined, ot_hours: data.ot_hours != null ? Number(data.ot_hours) : undefined,
        days_worked: data.days_worked != null ? Number(data.days_worked) : undefined, notes: data.notes, attachment_path: data.attachment_path };
      await submitTimesheet(id, clean);
      return formView(id);
    } catch (e) { return bad(reply, e); }
  });

  app.get('/public/approve/:token', async (req, reply) => {
    try { return await formView(verifyLink((req.params as any).token, 'approve')); }
    catch (e) { return bad(reply, e); }
  });
  app.post('/public/approve/:token', async (req, reply) => {
    try {
      const id = verifyLink((req.params as any).token, 'approve');
      const b = req.body as any;
      const approver = await one(`SELECT ct.name, ct.email FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id LEFT JOIN contacts ct ON ct.id = pl.approver_contact_id WHERE ts.id = $1`, [id]);
      await decideTimesheet(id, !!b.approve, `${approver?.name ?? 'Client approver'} <${approver?.email ?? 'via link'}>`, b.reason);
      return formView(id);
    } catch (e) { return bad(reply, e); }
  });

  app.get('/public/consent/:token', async (req, reply) => {
    try {
      const id = verifyLink((req.params as any).token, 'consent');
      const p = await one('SELECT id, full_name, email, phone, city, current_org, current_designation, consent_status FROM persons WHERE id = $1', [id]);
      return { ...p, company: (await getSettings()).company_name };
    } catch (e) { return bad(reply, e); }
  });
  app.post('/public/consent/:token', async (req, reply) => {
    try {
      const id = verifyLink((req.params as any).token, 'consent');
      const b = req.body as any;
      if (b.decision === 'give') {
        await update('persons', id, { consent_status: 'given', consent_at: new Date(), whatsapp_opt_in: !!b.whatsapp_opt_in,
          email: b.email || undefined, phone: b.phone || undefined, city: b.city || undefined });
      } else {
        await update('persons', id, { consent_status: 'withdrawn', status: 'do_not_engage', whatsapp_opt_in: false });
      }
      return { ok: true };
    } catch (e) { return bad(reply, e); }
  });

  // WhatsApp Cloud API webhook: verification + delivery statuses + candidate replies
  app.get('/webhooks/whatsapp', async (req, reply) => {
    const qy = req.query as any;
    if (qy['hub.mode'] === 'subscribe' && qy['hub.verify_token'] === config.whatsapp.verifyToken) return reply.send(qy['hub.challenge']);
    return reply.code(403).send('forbidden');
  });
  app.post('/webhooks/whatsapp', async (req) => {
    const results: any[] = [];
    for (const entry of (req.body as any)?.entry ?? []) for (const ch of entry.changes ?? []) {
      const v = ch.value ?? {};
      for (const s of v.statuses ?? []) await q(`UPDATE message_logs SET status = $2 WHERE provider_id = $1`, [s.id, s.status]);
      for (const m of v.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? '';
        results.push(await applyReply(m.from, text));
      }
    }
    return { ok: true, results };
  });
  // Generic inbound SMS webhook (configure your gateway to POST {from, text})
  app.post('/webhooks/sms', async (req) => { const b = req.body as any; return applyReply(String(b.from ?? ''), String(b.text ?? '')); });
}
