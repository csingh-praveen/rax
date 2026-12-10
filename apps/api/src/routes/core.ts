import { protectBeforeMasterUpdate } from '../lib/invoiceEdit.js';
import type { FastifyInstance } from 'fastify';
import { q, one, insert, update } from '../db/index.js';
import { checkPassword, hashPassword, signUser, roles } from '../lib/auth.js';
import { getSettings, saveSettings } from '../lib/settings.js';
import { integrationStatus } from '../config.js';
import { TEMPLATES } from '../lib/messaging.js';
import { runDueJobs, runDailyIfDue } from '../lib/jobs.js';

export default async function coreRoutes(app: FastifyInstance) {
  app.get('/health', async () => ({ ok: true }));

  app.post('/auth/login', async (req, reply) => {
    const { email, password } = req.body as any;
    const u = await one('SELECT * FROM users WHERE lower(email) = lower($1)', [email ?? '']);
    if (!u || !(await checkPassword(password ?? '', u.password_hash))) return reply.code(401).send({ error: 'Wrong email or password' });
    const user = { id: u.id, email: u.email, name: u.name, role: u.role };
    return { token: signUser(user), user };
  });
  app.get('/auth/me', async (req) => ({ user: req.user }));

  app.get('/users', async () => q('SELECT id, email, name, role, phone, created_at FROM users ORDER BY name'));
  app.post('/users', { preHandler: roles() }, async (req) => {
    const b = req.body as any;
    const u = await insert('users', { email: b.email, name: b.name, role: b.role, phone: b.phone, password_hash: await hashPassword(b.password) });
    delete u.password_hash; return u;
  });
  app.patch('/users/:id', { preHandler: roles() }, async (req) => {
    const b = req.body as any;
    const patch: any = { name: b.name, role: b.role, phone: b.phone };
    if (b.password) patch.password_hash = await hashPassword(b.password);
    const u = await update('users', Number((req.params as any).id), patch); if (u) delete u.password_hash; return u;
  });

  app.get('/system/errors', { preHandler: roles() }, async () => (await import('../lib/errlog.js')).recentErrors());
  app.get('/settings', async () => ({ company: await getSettings(), integrations: integrationStatus(), templates: Object.entries(TEMPLATES).map(([k, t]) => ({ key: k, whatsapp_template: t.wa, text: t.text })) }));
  app.put('/settings', { preHandler: roles() }, async (req) => {
    await protectBeforeMasterUpdate('settings', null, req.body as any); // issued invoices keep the company and bank details they were sent with
    return saveSettings(req.body as any);
  });

  app.get('/dashboard', async () => {
    const [counts] = await q(`SELECT
      (SELECT count(*) FROM requirements WHERE status NOT IN ('filled','cancelled')) AS open_requirements,
      (SELECT coalesce(sum(positions),0) FROM requirements WHERE status NOT IN ('filled','cancelled')) AS open_positions,
      (SELECT count(*) FROM submissions WHERE submitted_at >= date_trunc('month', now())) AS submissions_mtd,
      (SELECT count(*) FROM interviews WHERE start_at BETWEEN now() AND now() + interval '7 days' AND status NOT IN ('cancelled')) AS interviews_7d,
      (SELECT count(*) FROM placements WHERE status = 'active') AS active_contractors,
      (SELECT count(*) FROM persons WHERE status = 'bench') AS bench,
      (SELECT count(*) FROM persons) AS talent_pool,
      (SELECT count(*) FROM persons WHERE needs_review) AS needs_review,
      (SELECT count(*) FROM timesheets WHERE status = 'approved' AND invoice_id IS NULL) AS unbilled_timesheets,
      (SELECT count(*) FROM timesheets WHERE status IN ('draft','rejected') AND period_end < CURRENT_DATE) AS overdue_timesheets,
      (SELECT coalesce(sum(total - amount_received - tds_received),0) FROM invoices WHERE status IN ('issued','part_paid')) AS receivables,
      (SELECT coalesce(sum(subtotal),0) FROM invoices WHERE status <> 'cancelled' AND issue_date >= date_trunc('month', CURRENT_DATE)) AS revenue_mtd,
      (SELECT coalesce(sum(net),0) FROM payouts WHERE status IN ('pending','approved')) AS payouts_due,
      (SELECT count(*) FROM placements WHERE status = 'active' AND end_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30) AS ending_30d`);
    const margins = await q(`SELECT c.name AS client, count(pl.id) AS contractors,
      round(avg(CASE WHEN pl.bill_rate > 0 THEN (pl.bill_rate - pl.pay_rate) / pl.bill_rate * 100 END), 1) AS avg_margin_pct
      FROM placements pl JOIN clients c ON c.id = pl.client_id WHERE pl.status = 'active' GROUP BY c.name ORDER BY contractors DESC`);
    const funnel = await q(`SELECT stage, count(*) AS n FROM submissions GROUP BY stage`);
    const upcoming = await q(`SELECT i.id, i.start_at, i.round, i.status, p.full_name, r.title, c.name AS client FROM interviews i
      JOIN submissions s ON s.id = i.submission_id JOIN persons p ON p.id = s.person_id JOIN requirements r ON r.id = s.requirement_id
      JOIN clients c ON c.id = r.client_id WHERE i.start_at >= now() - interval '2 hours' AND i.status NOT IN ('cancelled','completed') ORDER BY i.start_at LIMIT 8`);
    return { counts, margins, funnel, upcoming };
  });

  app.get('/messages', async (req) => {
    const { ref_type, ref_id, person_id } = req.query as any;
    const where: string[] = []; const p: any[] = [];
    if (ref_type) { p.push(ref_type); where.push(`m.ref_type = $${p.length}`); }
    if (ref_id) { p.push(Number(ref_id)); where.push(`m.ref_id = $${p.length}`); }
    if (person_id) { p.push(Number(person_id)); where.push(`m.person_id = $${p.length}`); }
    return q(`SELECT m.*, p.full_name FROM message_logs m LEFT JOIN persons p ON p.id = m.person_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY m.id DESC LIMIT 300`, p);
  });

  app.get('/jobs', { preHandler: roles() }, async () => q(`SELECT * FROM jobs ORDER BY run_at DESC LIMIT 200`));
  app.post('/jobs/run', { preHandler: roles() }, async (req) => {
    const { daily } = (req.body ?? {}) as any;
    return { processed: await runDueJobs(), daily: daily ? await runDailyIfDue(new Date(), true) : false };
  });
}
