import { protectBeforeMasterUpdate } from '../lib/invoiceEdit.js';
import type { FastifyInstance } from 'fastify';
import { q, one, insert, update } from '../db/index.js';
import { checkPassword, hashPassword, signUser, roles } from '../lib/auth.js';
import { getSettings, saveSettings } from '../lib/settings.js';
import { integrationStatus } from '../config.js';
import { irpConfigured } from '../lib/irp.js';
import { TEMPLATES } from '../lib/messaging.js';
import { runDueJobs, runDailyIfDue } from '../lib/jobs.js';
import { officeStatus } from '../lib/office.js';
import { termsEndingSoon } from '../lib/offerLetter.js';

export default async function coreRoutes(app: FastifyInstance) {
  app.get('/health', async () => ({ ok: true, pdf: officeStatus() }));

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
  app.put('/settings', { preHandler: roles() }, async (req, reply) => {
    const m = (req.body as any)?.einvoice_method;
    if (m !== undefined && m !== 'portal' && m !== 'api') return reply.code(400).send({ error: 'e-Invoice method is "portal" or "api"' });
    if (m === 'api' && !irpConfigured()) return reply.code(400).send({ error: 'The e-invoice API connection is not set up yet: add the EINV_… values to .env and restart, then switch.' });
    await protectBeforeMasterUpdate('settings', null, req.body as any); // issued invoices keep the company and bank details they were sent with
    return saveSettings(req.body as any);
  });

  /** Search box (Ctrl/Cmd+K): clients, people, requirements, contractors on assignment, timesheets and invoices. */
  app.get('/search', async (req) => {
    const raw = String((req.query as any).q ?? '').trim();
    if (raw.length < 2) return { results: [] };
    const like = `%${raw.replace(/[%_\\]/g, (m) => '\\' + m)}%`, start = `${raw.replace(/[%_\\]/g, (m) => '\\' + m)}%`;
    const role = req.user?.role ?? '';
    const fin = ['admin', 'finance', 'account_manager'].includes(role);
    const [clients, people, reqs, placements, invoices] = await Promise.all([
      q(`SELECT id, name, code, legal_name, stage FROM clients WHERE name ILIKE $1 OR legal_name ILIKE $1 OR code ILIKE $1 OR gstin ILIKE $1
        ORDER BY (name ILIKE $2 OR code ILIKE $2) DESC, name LIMIT 5`, [like, start]),
      q(`SELECT id, full_name, coalesce(profile_headline, headline) AS sub, status, email FROM persons
        WHERE archived_at IS NULL AND quality <> 'junk' AND (full_name ILIKE $1 OR email ILIKE $1 OR phone ILIKE $1)
        ORDER BY (full_name ILIKE $2) DESC, (status = 'active') DESC, full_name LIMIT 6`, [like, start]),
      q(`SELECT r.id, r.title, c.name AS client, r.status FROM requirements r JOIN clients c ON c.id = r.client_id
        WHERE r.title ILIKE $1 OR c.name ILIKE $1 ORDER BY (r.status = 'open') DESC, r.id DESC LIMIT 5`, [like]),
      q(`SELECT pl.id, pl.person_id, p.full_name, pl.role_title, c.name AS client, pl.status,
          (SELECT ts.id FROM timesheets ts WHERE ts.placement_id = pl.id ORDER BY ts.period_start DESC LIMIT 1) AS timesheet_id,
          (SELECT to_char(ts.period_start, 'Mon YYYY') FROM timesheets ts WHERE ts.placement_id = pl.id ORDER BY ts.period_start DESC LIMIT 1) AS timesheet_month
        FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
        WHERE p.full_name ILIKE $1 ORDER BY (pl.status = 'active') DESC, pl.start_date DESC LIMIT 4`, [like]),
      fin ? q(`SELECT i.id, i.number, c.name AS client, i.status, i.total FROM invoices i JOIN clients c ON c.id = i.client_id
        WHERE i.number ILIKE $1 OR c.name ILIKE $2 OR i.po_number ILIKE $1 ORDER BY (i.number ILIKE $3) DESC, i.issue_date DESC, i.id DESC LIMIT 5`, [like, like, start]) : Promise.resolve([]),
    ]);
    const results: { kind: string; label: string; sub: string; href: string }[] = [];
    for (const c of clients) results.push({ kind: 'Client', label: c.name + (c.code ? ` · ${c.code}` : ''), sub: [c.legal_name, c.stage].filter(Boolean).join(' · '), href: `/clients/${c.id}` });
    for (const p of placements) {
      results.push({ kind: 'Contractor', label: p.full_name, sub: `${p.role_title} at ${p.client} · ${p.status}`, href: `/talent/${p.person_id}` });
      if (p.timesheet_id) results.push({ kind: 'Timesheet', label: `${p.full_name} · ${p.timesheet_month}`, sub: `${p.client} · latest timesheet`, href: `/timesheets/${p.timesheet_id}` });
    }
    const shown = new Set(placements.map((p: any) => p.person_id));
    for (const p of people) if (!shown.has(p.id)) results.push({ kind: 'Person', label: p.full_name, sub: [p.sub, p.email].filter(Boolean).join(' · ').slice(0, 120), href: `/talent/${p.id}` });
    for (const r of reqs) results.push({ kind: 'Requirement', label: r.title, sub: `${r.client} · ${r.status}`, href: `/requirements/${r.id}` });
    for (const i of invoices) results.push({ kind: 'Invoice', label: i.number, sub: `${i.client} · ${i.status} · ₹${Number(i.total).toLocaleString('en-IN')}`, href: `/invoices/${i.id}` });
    return { results };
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
    const upcoming = await q(`SELECT i.id, i.start_at, i.round, i.status, p.full_name, p.id AS person_id, r.title, c.name AS client FROM interviews i
      JOIN submissions s ON s.id = i.submission_id JOIN persons p ON p.id = s.person_id JOIN requirements r ON r.id = s.requirement_id
      JOIN clients c ON c.id = r.client_id WHERE i.start_at >= now() - interval '2 hours' AND i.status NOT IN ('cancelled','completed') ORDER BY i.start_at LIMIT 8`);
    // what ends within a month: contractors' engagement terms (their offer letters) and client contracts
    const terms_ending = await termsEndingSoon(30);
    const contracts_ending = await q(`SELECT k.id, k.name, k.client_id, c.name AS client, to_char(k.start_date, 'YYYY-MM-DD') AS start_date,
        to_char(k.end_date, 'YYYY-MM-DD') AS end_date, (k.end_date - CURRENT_DATE) AS days_left, k.po_number,
        (SELECT coalesce(json_agg(json_build_object('placement_id', pl.id, 'person_id', pl.person_id, 'name', p.full_name,
            'joining_date', to_char(pl.start_date, 'YYYY-MM-DD'), 'end_date', to_char(pl.end_date, 'YYYY-MM-DD'),
            'term_end', (SELECT to_char(max(o.term_end), 'YYYY-MM-DD') FROM offer_letters o WHERE o.status IN ('issued', 'accepted')
              AND (o.placement_id = pl.id OR (o.person_id = pl.person_id AND o.client_id = pl.client_id))))
          ORDER BY p.full_name), '[]')
          FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.contract_id = k.id AND pl.status <> 'ended') AS contractors
      FROM contracts k JOIN clients c ON c.id = k.client_id
      WHERE k.end_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 30
        AND EXISTS (SELECT 1 FROM placements pl WHERE pl.contract_id = k.id AND pl.status <> 'ended')
      ORDER BY k.end_date`);
    return { counts, margins, funnel, upcoming, terms_ending, contracts_ending };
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
