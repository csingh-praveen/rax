/**
 * End-to-end API test: requirement -> sourcing -> shortlist -> resume -> interview & reminders
 * -> placement -> timesheet -> invoice (GST) -> payment -> contractor payout.
 * Runs against a throwaway Postgres database (TEST_DATABASE_URL, default rax_test).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import JSZip from 'jszip';
import { Document, Packer, Paragraph } from 'docx';

const ADMIN_URL = process.env.TEST_ADMIN_URL ?? 'postgres://rax:rax@localhost:5432/postgres';
const DB = 'rax_test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? `postgres://rax:rax@localhost:5432/${DB}`;
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rax-store-'));
process.env.IMPORT_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'rax-import-'));
process.env.NODE_ENV = 'test';
process.env.WORKER_ENABLED = 'false';

const fx = (n: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', n), 'utf8');
let app: any; let token = ''; let recruiterToken = ''; let db: typeof import('../src/db/index.js');
const H = (t = token) => ({ authorization: `Bearer ${t}` });
const call = async (method: string, url: string, payload?: any, t = token) => {
  const r = await app.inject({ method, url, payload, headers: H(t) });
  let body: any; try { body = r.json(); } catch { body = r.body; }
  return { status: r.statusCode, body, raw: r };
};

function multipart(fields: Record<string, string>, files: { name: string; data: Buffer; type?: string }[]) {
  const boundary = '----raxtest' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const f of files) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`), f.data, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const docxOf = async (text: string) => Packer.toBuffer(new Document({ sections: [{ children: text.split('\n').map((l) => new Paragraph(l)) }] }));

before(async () => {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  db = await import('../src/db/index.js');
  const { seed } = await import('../src/db/seed.js');
  await seed(false);
  const { buildApp } = await import('../src/app.js');
  app = await buildApp();
  token = (await call('POST', '/auth/login', { email: 'admin@rax.local', password: 'admin123' })).body.token;
  await call('POST', '/users', { email: 'rec@test', name: 'Rec', role: 'recruiter', password: 'pw' });
  recruiterToken = (await call('POST', '/auth/login', { email: 'rec@test', password: 'pw' })).body.token;
  await call('PUT', '/settings', { company_state_code: '29', company_gstin: '29AAACD1234E1Z5', min_margin_pct: 15 });
});
after(async () => { await app?.close(); await db?.pool.end(); });

const ctx: Record<string, any> = {};

test('auth: rejects missing token and wrong password, enforces roles', async () => {
  assert.equal((await app.inject({ method: 'GET', url: '/clients' })).statusCode, 401);
  assert.equal((await call('POST', '/auth/login', { email: 'admin@rax.local', password: 'nope' })).status, 401);
  assert.equal((await call('GET', '/invoices', undefined, recruiterToken)).status, 403);
});

test('CRM: client with GSTIN-derived state, contacts, hourly contract', async () => {
  const c = await call('POST', '/clients', { name: 'Globex', gstin: '27AAACG2222C1Z9', payment_terms_days: 30 });
  assert.equal(c.body.state_code, '27');
  ctx.client = c.body;
  ctx.spoc = (await call('POST', '/contacts', { client_id: c.body.id, name: 'Neha', email: 'neha@globex.test', role: 'hiring' })).body;
  ctx.approver = (await call('POST', '/contacts', { client_id: c.body.id, name: 'Approver', email: 'approver@globex.test', role: 'approver' })).body;
  await call('POST', '/contacts', { client_id: c.body.id, name: 'AP', email: 'ap@globex.test', role: 'finance' });
  ctx.contract = (await call('POST', '/contracts', { client_id: c.body.id, name: 'SOW', billing_model: 'hourly', po_number: 'PO-1', payout_policy: 'pay_when_paid' })).body;
  const detail = await call('GET', `/clients/${c.body.id}`);
  assert.equal(detail.body.contacts.length, 3);
});

test('requirement: skills, experience, mode and location parsed from the JD', async () => {
  const jd = 'Oracle Fusion SCM Lead\nMust have: Oracle Fusion SCM, OIC, BI Publisher, FBDI. 7-12 years. Hybrid, Bengaluru.\nNice to have: OTBI, Agile';
  const r = await call('POST', '/requirements', { client_id: ctx.client.id, contact_id: ctx.spoc.id, contract_id: ctx.contract.id, jd_text: jd, bill_rate: 1800, rate_unit: 'hour', positions: 1 });
  assert.equal(r.status, 200);
  assert.ok(r.body.must_skills.includes('Oracle Integration Cloud'));
  assert.deepEqual([r.body.exp_min, r.body.exp_max, r.body.work_mode], [7, 12, 'hybrid']);
  assert.equal(r.body.locations[0].city, 'Bengaluru');
  ctx.req = r.body;
});

test('manual upload: consent recorded by default, single DOCX, ZIP batch, duplicates detected', async () => {
  const single = multipart({ source: 'referral', requirement_id: String(ctx.req.id) },
    [{ name: 'Ananya_Rao_Resume.docx', data: await docxOf(fx('resume_ananya.txt')), type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }]);
  const s = (await app.inject({ method: 'POST', url: '/uploads/resumes', headers: { ...H(), ...single.headers }, payload: single.payload })).json();
  assert.equal(s.results[0].docClass, 'resume');
  assert.equal(s.results[0].status, 'processed');
  assert.equal(s.results[0].confidence, 1);
  ctx.ananya = s.results[0].personId;

  const zip = new JSZip();
  for (const f of ['resume_rahul.txt', 'resume_priya.txt', 'resume_arjun.txt', 'resume_meera.txt']) zip.file(`batch/${f}`, fx(f));
  const bulk = multipart({ source: 'job_board', send_consent: 'true' }, [{ name: 'batch.zip', data: await zip.generateAsync({ type: 'nodebuffer' }) }]);
  const b = (await app.inject({ method: 'POST', url: '/uploads/resumes', headers: { ...H(), ...bulk.headers }, payload: bulk.payload })).json();
  assert.equal(b.counts.found, 4);
  assert.equal(b.counts.processed, 4, JSON.stringify(b.results));

  const again = multipart({}, [{ name: 'copy.txt', data: Buffer.from(fx('resume_rahul.txt')) }]);
  const d = (await app.inject({ method: 'POST', url: '/uploads/resumes', headers: { ...H(), ...again.headers }, payload: again.payload })).json();
  assert.equal(d.results[0].status, 'duplicate');

  // the uploaded candidate landed in the requirement pipeline with a match score
  const pipe = (await call('GET', `/requirements/${ctx.req.id}`)).body.pipeline;
  assert.equal(pipe[0].person_id, ctx.ananya);
  assert.ok(pipe[0].match_score >= 80, `score ${pipe[0].match_score}`);
  // default: consent recorded as held, no message; opted-in batch: consent requests queued
  const jobs = (await call('GET', '/jobs')).body;
  assert.ok(!jobs.some((j: any) => j.type === 'consent_request' && j.payload.personId === ctx.ananya));
  assert.equal((await call('GET', `/persons/${ctx.ananya}`)).body.person.consent_status, 'given');
  assert.equal(jobs.filter((j: any) => j.type === 'consent_request').length, 4);
});

test('contractor DB: parsed fields, tags, review approval', async () => {
  const p = (await call('GET', `/persons/${ctx.ananya}`)).body;
  assert.equal(p.person.current_org, 'Infosys Limited');
  assert.equal(p.person.total_exp_months, 108);
  assert.ok(p.person.tags.includes('practice:Oracle Fusion'));
  assert.ok(p.skills.find((s: any) => s.skill === 'Oracle Fusion SCM').months >= 100);
  assert.equal(p.employment.length, 3);
  await call('POST', `/persons/${ctx.ananya}/approve-review`);
  assert.equal((await call('GET', `/persons/${ctx.ananya}`)).body.person.needs_review, false);
});

test('search: ALL vs ANY, location, work mode, experience range, keyword hits', async () => {
  const all = (await call('POST', '/search', { skills: ['Oracle Fusion SCM', 'Snowflake'], skillMode: 'all' })).body;
  assert.equal(all.total, 0);
  const any = (await call('POST', '/search', { skills: ['Oracle Fusion SCM', 'Snowflake'], skillMode: 'any' })).body;
  assert.deepEqual(any.results.map((r: any) => r.name).sort(), ['Ananya Rao', 'Priya Sharma']);
  const blr = (await call('POST', '/search', { cities: ['Bengaluru'], workModes: ['onsite'] })).body;
  assert.deepEqual(blr.results.map((r: any) => r.name), ['Arjun Nair']);
  const exp = (await call('POST', '/search', { expMin: 10, expMax: 15 })).body;
  assert.deepEqual(exp.results.map((r: any) => r.name), ['Rahul Menon']);
  const hits = (await call('POST', '/search', { skills: ['AJO', 'XDM'], skillMode: 'all' })).body.results[0];
  assert.equal(hits.name, 'Rahul Menon');
  assert.equal(hits.current_organisation, 'Deloitte');
  assert.equal(hits.work_mode, 'remote');
  assert.ok(hits.current_tenure);
  const ajo = hits.keyword_hits.find((h: any) => h.term === 'AJO');
  assert.ok(ajo.sections.includes('current role') && ajo.sections.includes('skills'), JSON.stringify(ajo));
  assert.match(ajo.snippet, /\[\[/);
  const scored = (await call('POST', '/search', { requirementId: ctx.req.id })).body.results;
  assert.equal(scored[0].name, 'Ananya Rao');
});

test('shortlist: margin computed, low-margin offer blocked for recruiters until approved', async () => {
  const pipe = (await call('GET', `/requirements/${ctx.req.id}`)).body.pipeline;
  ctx.sub = pipe[0];
  const ok = await call('PATCH', `/submissions/${ctx.sub.id}`, { stage: 'shortlisted', offered_pay: 1400, pay_unit: 'hour', expected_ctc: 2400000 });
  assert.equal(ok.body.margin_pct, 22.2);
  const low = await call('PATCH', `/submissions/${ctx.sub.id}`, { offered_pay: 1650 }, recruiterToken);
  assert.equal(low.body.margin_pct, 8.3);
  assert.match(low.body.margin_warning, /below/);
  const blocked = await call('PATCH', `/submissions/${ctx.sub.id}`, { stage: 'offered' }, recruiterToken);
  assert.equal(blocked.status, 400);
  await call('PATCH', `/submissions/${ctx.sub.id}`, { offered_pay: 1400, stage: 'submitted' });
});

test('resume generation: JD-relevant skills first, DOCX output, anonymised template hides contact', async () => {
  const g = (await call('POST', '/resumes/generate', { person_id: ctx.ananya, requirement_id: ctx.req.id, template: 'standard', submission_id: ctx.sub.id })).body;
  // the first skills row is the JD skills the candidate has, in JD order
  assert.equal(g.content.skills[0].category, 'Key skills for this role');
  assert.equal(g.content.key_skills[0], ctx.req.must_skills.find((s: string) => g.content.key_skills.includes(s)));
  assert.ok(g.content.experience.length >= 1 && g.content.experience.every((e: any) => e.projects.length >= 1), 'every role has at least one project');
  assert.ok(g.content.jd_coverage.every((c: any) => c.present || ['Agile', 'OTBI'].includes(c.skill)));
  assert.equal(g.content.header.email, 'ananya.rao@example.com');
  const file = await app.inject({ method: 'GET', url: `/resumes/${g.id}/file`, headers: H() });
  assert.equal(file.rawPayload.subarray(0, 2).toString(), 'PK');
  const anon = (await call('POST', '/resumes/generate', { person_id: ctx.ananya, requirement_id: ctx.req.id, template: 'anonymised' })).body;
  assert.equal(anon.content.header.email, undefined);
  assert.match(anon.content.header.name, /^Candidate A\. R\.$/);
});

test('bulk export: shortlisted candidates as JD-aligned Word resumes, contact details only when chosen', async () => {
  const JSZip = (await import('jszip')).default;
  await call('PATCH', `/submissions/${ctx.sub.id}`, { stage: 'shortlisted' });
  const none = await call('POST', `/requirements/${ctx.req.id}/export-resumes`, { stages: ['joined'] });
  assert.equal(none.status, 400);
  const ex = (await call('POST', `/requirements/${ctx.req.id}/export-resumes`, { contact: { phone: true, email: false, linkedin: false } })).body;
  assert.equal(ex.items.length, 1);
  assert.match(ex.filename, /\.docx$/);
  const f = await app.inject({ method: 'GET', url: `/resume-exports/${ex.id}/file`, headers: H() });
  const xml = await (await JSZip.loadAsync(f.rawPayload)).file('word/document.xml')!.async('string');
  const text = xml.replace(/<[^>]+>/g, '');
  assert.match(text, /PROFESSIONAL SUMMARY/); assert.match(text, /TECHNICAL SKILLS/); assert.match(text, /PROFESSIONAL EXPERIENCE/);
  assert.match(text, /Project/);
  assert.ok(!text.includes('ananya.rao@example.com'), 'email left out');
  assert.match(text, /Phone:/);
  // built from the company template: its header (logo, company name) stays, the footer names the candidate
  const zf = await JSZip.loadAsync(f.rawPayload);
  assert.match((await zf.file('word/header1.xml')!.async('string')).replace(/<[^>]+>/g, ''), /Vermis Technology Labs/);
  assert.match((await zf.file('word/footer1.xml')!.async('string')).replace(/<[^>]+>/g, ''), /Ananya Rao/);
  assert.match(text, /Roles &amp; Responsibilities:|Tools &amp; Technologies:/);
  const sample = await app.inject({ method: 'GET', url: '/resume-template/sample', headers: H() });
  assert.equal(sample.rawPayload.subarray(0, 2).toString(), 'PK');
  assert.equal((await call('GET', '/resume-template')).body.custom, false);
  // two people, zip
  const two = (await call('POST', `/requirements/${ctx.req.id}/export-resumes`, { submission_ids: (await call('GET', `/requirements/${ctx.req.id}`)).body.pipeline.map((s: any) => s.id), contact: { email: true } })).body;
  const z = await app.inject({ method: 'GET', url: `/resume-exports/${two.id}/file`, headers: H() });
  if (two.items.length > 1) { assert.match(two.filename, /\.zip$/); assert.equal(Object.keys((await JSZip.loadAsync(z.rawPayload)).files).length, two.items.length); }
  await call('PATCH', `/submissions/${ctx.sub.id}`, { stage: 'submitted' });
});

test('interviews: reminders scheduled, sent, rescheduled, WhatsApp reply confirms', async () => {
  await call('PATCH', `/persons/${ctx.ananya}`, { whatsapp_opt_in: true });
  const start = new Date(Date.now() + 3 * 864e5);
  const i = (await call('POST', '/interviews', { submission_id: ctx.sub.id, round: 'L1', start_at: start.toISOString(), duration_minutes: 45, link: 'https://meet.example/abc' })).body;
  const jobs = (await call('GET', '/jobs')).body.filter((j: any) => j.dedupe_key?.startsWith(`interview:${i.id}:`));
  assert.deepEqual(jobs.map((j: any) => j.dedupe_key.split(':')[2]).sort(), ['confirmation', 'feedback', 't-15m', 't-24h', 't-2h']);
  await call('POST', '/jobs/run', {});
  const msgs = (await call('GET', `/messages?ref_type=interview&ref_id=${i.id}`)).body;
  assert.deepEqual(msgs.map((m: any) => m.channel).sort(), ['email', 'sms', 'whatsapp']);
  assert.ok(msgs.every((m: any) => m.status === 'simulated' && m.template === 'interview_confirmation'));
  // simulate the T-2h reminder firing
  const { runDueJobs } = await import('../src/lib/jobs.js');
  await runDueJobs(new Date(start.getTime() - 119 * 60e3));
  const after2h = (await call('GET', `/messages?ref_type=interview&ref_id=${i.id}`)).body.filter((m: any) => m.template === 'interview_reminder');
  assert.ok(after2h.length >= 3 && /in 2 hours|in 24 hours/.test(after2h[0].body));
  // reschedule: old reminders cancelled, new ones queued
  const later = new Date(start.getTime() + 864e5);
  await call('PATCH', `/interviews/${i.id}`, { start_at: later.toISOString(), end_at: new Date(later.getTime() + 45 * 60e3).toISOString() });
  const pending = (await call('GET', '/jobs')).body.filter((j: any) => j.dedupe_key?.startsWith(`interview:${i.id}:t-24h`) && j.status === 'pending');
  assert.equal(pending.length, 1);
  assert.equal(new Date(pending[0].run_at).getTime(), later.getTime() - 24 * 3600e3);
  const wa = await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: { entry: [{ changes: [{ value: { messages: [{ from: '919845012345', text: { body: 'CONFIRM' } }] } }] }] } });
  assert.equal(wa.json().results[0].action, 'confirmed');
  ctx.interview = i;
});

test('placement + timesheet via magic links + client approval', async () => {
  const pl = (await call('POST', '/placements', { submission_id: ctx.sub.id, start_date: '2026-11-03', end_date: '2027-10-31', approver_contact_id: ctx.approver.id, pay_rate: 1400, bill_rate: 1800, rate_unit: 'hour', tds_pct: 10 })).body;
  assert.equal(pl.payout_policy, 'pay_when_paid');
  const person = (await call('GET', `/persons/${ctx.ananya}`)).body.person;
  assert.equal(person.status, 'active');
  const opened = (await call('POST', '/timesheets/open-period', { period: '2026-11' })).body;
  const ts = opened.find((t: any) => t.placement_id === pl.id);
  assert.equal(ts.billable_days, 20); // 3-30 Nov 2026 weekdays
  const link = (await call('GET', `/timesheets/${ts.id}/link`)).body.link as string;
  const tok = link.split('/').pop();
  const view = await app.inject({ method: 'GET', url: `/public/timesheet/${tok}` });
  assert.equal(view.json().full_name, 'Ananya Rao', view.body);
  const sub = await app.inject({ method: 'POST', url: `/public/timesheet/${tok}`, payload: { hours: 160, ot_hours: 4 } });
  assert.equal(sub.json().status, 'submitted');
  const approvalMail = (await call('GET', `/messages?ref_type=timesheet&ref_id=${ts.id}`)).body.find((m: any) => m.template === 'timesheet_approval_request');
  assert.equal(approvalMail.recipient, 'approver@globex.test');
  const approveTok = approvalMail.body.match(/\/p\/approve\/([\w.-]+)/)[1];
  assert.equal((await app.inject({ method: 'POST', url: `/public/timesheet/${approveTok}`, payload: { hours: 1 } })).statusCode, 400, 'approve token cannot submit');
  const ap = await app.inject({ method: 'POST', url: `/public/approve/${approveTok}`, payload: { approve: true } });
  assert.equal(ap.json().status, 'approved');
  ctx.pl = pl; ctx.ts = ts;
});

test('accounting: inter-state IGST invoice, pay-when-paid payouts, payment release, bank file, remittance', async () => {
  const invs = (await call('POST', '/invoices/run', { period_start: '2026-11-01', period_end: '2026-11-30' })).body;
  assert.equal(invs.length, 1);
  const inv = invs[0];
  // 160h x 1800 + 4h OT x 2700 = 288,000 + 10,800
  assert.equal(inv.subtotal, 298800);
  assert.equal(inv.igst, 53784);
  assert.equal(inv.cgst, 0);
  assert.equal(inv.total, 352584);
  assert.match(inv.number, /^RAX\/26-27\/001$/);
  const html = await app.inject({ method: 'GET', url: `/invoices/${inv.id}/html`, headers: H() });
  assert.match(html.body, /IGST @ 18%/);
  // Excel invoice from the master template: header, line and tax cells filled, formulas kept
  const xl = await app.inject({ method: 'GET', url: `/invoices/${inv.id}/xlsx`, headers: H() });
  assert.equal(xl.statusCode, 200, xl.body);
  const JSZip = (await import('jszip')).default;
  const sheet = await (await JSZip.loadAsync(xl.rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, /RAX\/26-27\/001/);
  assert.match(sheet, /Ananya Rao \(DOJ: 03-Nov-2026\)/);
  assert.match(sheet, /OT Hours/);
  assert.match(sheet, /IGST 18%/);
  assert.match(sheet, /ROUND\(M\d+\*18\/100,2\)/);
  assert.match(sheet, /Rupees Three Lakh Fifty Two Thousand Five Hundred Eighty Four Only/);
  assert.doesNotMatch(sheet, /\{\{/);
  ctx.inv = inv;
  await call('POST', `/invoices/${inv.id}/issue`);

  const pays = (await call('POST', '/payouts/run', { period_start: '2026-11-01', period_end: '2026-11-30' })).body;
  assert.equal(pays[0].status, 'on_hold');
  assert.equal(pays[0].gross, 232400); // 160x1400 + 4x2100
  assert.equal(pays[0].tds, 23240);
  assert.equal((await call('POST', `/payouts/${pays[0].id}/paid`, { reference: 'X' })).status, 400);

  const part = (await call('POST', `/invoices/${inv.id}/payments`, { amount: 200000 })).body;
  assert.equal(part.status, 'part_paid');
  const ageing = (await call('GET', '/reports/ageing')).body;
  assert.equal(ageing.items[0].outstanding, 152584);
  const full = (await call('POST', `/invoices/${inv.id}/payments`, { amount: 122704, tds_amount: 29880 })).body;
  assert.equal(full.status, 'paid');
  const released = (await call('GET', '/payouts')).body.find((p: any) => p.id === pays[0].id);
  assert.equal(released.status, 'pending');

  await call('PUT', `/persons/${ctx.ananya}/bank`, { account_name: 'Ananya Rao', account_number: '123456789012', ifsc: 'HDFC0001234', bank_name: 'HDFC Bank' });
  await call('POST', '/payouts/approve', { ids: [pays[0].id] });
  const csv = await app.inject({ method: 'GET', url: '/payouts/bank-file', headers: H() });
  assert.match(csv.body, /123456789012/);
  assert.match(csv.body, /209160\.00/);
  const p = (await call('GET', `/persons/${ctx.ananya}`)).body;
  assert.equal(p.bank.account, '••••9012');
  const paid = (await call('POST', `/payouts/${pays[0].id}/paid`, { reference: 'UTR123' })).body;
  assert.equal(paid.status, 'paid');
  const rem = (await call('GET', `/messages?ref_type=payout&ref_id=${pays[0].id}`)).body;
  assert.ok(rem.some((m: any) => m.template === 'payout_remittance' && /₹2,09,160\.00/.test(m.body)));
});

test('invoice templates: upload a client override, sample, master fallback', async () => {
  const fs = await import('node:fs/promises');
  const JSZip = (await import('jszip')).default;
  const list = (await call('GET', '/invoice-templates')).body;
  const master = list.templates.find((t: any) => t.is_master);
  assert.ok(master.built_in);
  // client template: the master with a different heading
  const zip = await JSZip.loadAsync(await fs.readFile(new URL('../templates/invoice-master.xlsx', import.meta.url)));
  const sx = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  zip.file('xl/worksheets/sheet1.xml', sx.replace('{{client_name}}', 'Bill to: {{client_name}} / PO {{po_number}}'));
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  const boundary = '----rax';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\nGlobex format\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="globex.xlsx"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    buf, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const up = await app.inject({ method: 'POST', url: '/invoice-templates', headers: { ...H(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
  assert.equal(up.statusCode, 200, up.body);
  const t = up.json();
  assert.ok(t.placeholders.lineFields.includes('line.contractor'));
  assert.deepEqual(t.warnings, []);
  const bad = await app.inject({ method: 'POST', url: '/invoice-templates', headers: { ...H(), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.xlsx"\r\n\r\n`), Buffer.from('not excel'), Buffer.from(`\r\n--${boundary}--\r\n`)]) });
  assert.equal(bad.statusCode, 400);
  const sample = await app.inject({ method: 'GET', url: `/invoice-templates/${t.id}/sample`, headers: H() });
  assert.equal(sample.statusCode, 200);

  await call('PATCH', `/clients/${ctx.inv.client_id}`, { invoice_template_id: t.id });
  const read = async () => (await JSZip.loadAsync((await app.inject({ method: 'GET', url: `/invoices/${ctx.inv.id}/xlsx`, headers: H() })).rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(await read(), /Bill to: /, 'client override wins');
  await call('DELETE', `/invoice-templates/${t.id}`);
  assert.doesNotMatch(await read(), /Bill to: /, 'falls back to the master');
  assert.equal((await call('DELETE', `/invoice-templates/${master.id}`)).status, 400, 'master cannot be deleted');
});

test('HRMS daily routines: timesheet chaser and contract-end alert', async () => {
  const { runTimesheetChasers, runContractAlerts } = await import('../src/lib/hr.js');
  // 29 Dec 2026: December timesheet not submitted yet -> reminder
  const sent = await runTimesheetChasers(new Date('2026-12-29T00:00:00Z'));
  assert.ok(sent.some((m: any) => m.template === 'timesheet_reminder'));
  const again = await runTimesheetChasers(new Date('2026-12-29T00:00:00Z'));
  assert.equal(again.filter((m: any) => m.template === 'timesheet_reminder').length, 0, 'one reminder per day');
  const alerts = await runContractAlerts(new Date('2027-10-01T00:00:00Z'));
  assert.ok(alerts.some((m: any) => m.template === 'contract_end_alert'));
});

test('folder import: resume + sensitive ID document classified and attached', async () => {
  const root = process.env.IMPORT_ROOT!;
  fs.mkdirSync(path.join(root, 'contractors', 'Clients', 'Acme'), { recursive: true });
  fs.writeFileSync(path.join(root, 'contractors', 'Clients', 'Acme', 'kiran_cv.txt'),
    'Kiran Das\nSenior Java Developer\nkiran.das@example.com | +91 98450 99887 | Chennai\nExperience\nSenior Java Developer | Infosys\nJan 2019 - Present\n- Java, Spring Boot, Microservices on AWS\nSkills: Java, Spring Boot, Kubernetes');
  fs.writeFileSync(path.join(root, 'contractors', 'pan_kiran.txt'), 'INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nABCDE1234F\nKIRAN DAS\nkiran.das@example.com');
  const job = (await call('POST', '/imports', { kind: 'local', folder_ref: 'contractors' })).body;
  let state: any;
  for (let k = 0; k < 50; k++) { await new Promise((r) => setTimeout(r, 100)); state = (await call('GET', '/imports')).body.find((j: any) => j.id === job.id); if (state.status === 'done') break; }
  assert.equal(state.status, 'done', JSON.stringify(state));
  assert.equal(state.counts.found, 2);
  const docs = (await call('GET', `/documents?import_job_id=${job.id}`)).body;
  const pan = docs.find((d: any) => d.filename === 'pan_kiran.txt');
  assert.equal(pan.doc_class, 'id_proof');
  assert.equal(pan.sensitive, true);
  const stored = await db.one('SELECT storage_path FROM documents WHERE id = $1', [pan.id]);
  const raw = fs.readFileSync(path.join(process.env.STORAGE_DIR!, stored!.storage_path));
  assert.ok(!raw.toString('latin1').includes('ABCDE1234F'), 'PAN document is encrypted on disk');
  const served = await app.inject({ method: 'GET', url: `/documents/${pan.id}/file`, headers: H() });
  assert.match(served.body, /ABCDE1234F/, 'admins get the decrypted file');
  const kiran = docs.find((d: any) => d.filename === 'kiran_cv.txt');
  assert.ok(pan.person_id && pan.person_id === kiran.person_id, 'ID proof attached to the same person');
  const p = (await call('GET', `/persons/${kiran.person_id}`)).body.person;
  assert.ok(p.tags.includes('client:Acme'));
  const recView = (await call('GET', `/persons/${kiran.person_id}`, undefined, recruiterToken)).body;
  assert.ok(!recView.documents.some((d: any) => d.sensitive), 'recruiters do not see sensitive documents');
});

test('dashboard aggregates', async () => {
  const d = (await call('GET', '/dashboard')).body;
  assert.equal(Number(d.counts.active_contractors), 1);
  assert.ok(Number(d.counts.talent_pool) >= 6);
  assert.equal(d.margins[0].avg_margin_pct, 22.2);
});

test('regression: empty lists stay lists in JSON columns; resume works without education', async () => {
  const r = (await call('POST', '/requirements', { client_id: ctx.client.id, title: 'Anywhere role', jd_text: 'Python developer, 3-5 years', locations: [] })).body;
  assert.ok(Array.isArray(r.locations) && r.locations.length === 0);
  const rahul = (await call('POST', '/search', { text: 'Rahul' })).body.results[0];
  const p = (await call('GET', `/persons/${rahul.id}`)).body.person;
  assert.ok(Array.isArray(p.education));
  const g = await call('POST', '/resumes/generate', { person_id: rahul.id, requirement_id: r.id, template: 'client_minimal' });
  assert.equal(g.status, 200, JSON.stringify(g.body));
});
