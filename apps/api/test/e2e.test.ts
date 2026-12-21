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
  const c = await call('POST', '/clients', { name: 'Globex', gstin: '27AAACG2222C1ZC', payment_terms_days: 30 });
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
  assert.match(sheet, /Reverse Charge:<\/t>[\s\S]*?<t xml:space="preserve">No<\/t>/);
  assert.match(html.body, /Reverse charge: No/);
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

/** A stand-in for the IRP's signed JWT (header.payload.signature); the app reads it, the IRP signs it. */
const fakeSigned = (data: any) => ['eyJhbGciOiJSUzI1NiJ9', Buffer.from(JSON.stringify({ data: JSON.stringify(data), iss: 'NIC' })).toString('base64url'), 'c2ln'].join('.');

test('GST e-invoice: checks, INV-01 JSON, IRP response import, QR on the invoice, IRN cancellation', async () => {
  const { gstinProblem, parseIrpResponse } = await import('../src/lib/einvoice.js');
  const { gstSplit } = await import('../src/lib/accounting.js');
  assert.equal(gstinProblem('27AAPFU0939F1ZV'), null);
  assert.match(gstinProblem('27AAPFU0939F1ZW')!, /check digit/);
  assert.deepEqual(gstSplit(1000, '29', '29', 18, 'SEZWOP'), { cgst: 0, sgst: 0, igst: 0 });
  assert.deepEqual(gstSplit(1000, '29', '29', 18, 'SEZWP'), { cgst: 0, sgst: 0, igst: 180 });

  const inv = ctx.inv;
  // nothing about addresses yet: the check says exactly what is missing and where to fix it
  let e = (await call('GET', `/invoices/${inv.id}/einvoice`)).body;
  assert.equal(e.einv_status, null);
  const fields = e.check.errors.map((x: any) => x.field);
  assert.ok(fields.includes('SellerDtls.Pin') && fields.includes('BuyerDtls.Pin') && fields.includes('BuyerDtls.Loc'), JSON.stringify(e.check.errors));
  assert.equal((await call('GET', `/einvoice/json?ids=${inv.id}`)).status, 400);

  await call('PUT', '/settings', { company_name: 'Demo Staffing', company_legal_name: 'Demo Staffing Private Limited', company_address: '100 Feet Road, Indiranagar, Bengaluru 560038', company_city: 'Bengaluru', company_pincode: '560038', company_email: 'billing@demo.test' });
  await call('PATCH', `/clients/${ctx.client.id}`, { legal_name: 'Globex Retail Pvt Ltd', billing_address: 'G Block, Bandra Kurla Complex\nMumbai 400051' });
  e = (await call('GET', `/invoices/${inv.id}/einvoice`)).body;
  assert.deepEqual(e.check.errors, []);
  const p = e.check.payload;
  assert.equal(p.Version, '1.1');
  assert.deepEqual(p.TranDtls, { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', EcmGstin: null, IgstOnIntra: 'N' });
  assert.equal(p.DocDtls.No, 'RAX/26-27/001');
  assert.match(p.DocDtls.Dt, /^\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(p.SellerDtls.Pin, 560038); assert.equal(p.SellerDtls.Loc, 'Bengaluru'); assert.equal(p.SellerDtls.Stcd, '29');
  assert.equal(p.SellerDtls.Addr1, '100 Feet Road, Indiranagar');
  assert.equal(p.BuyerDtls.Gstin, '27AAACG2222C1ZC'); assert.equal(p.BuyerDtls.Pos, '27'); assert.equal(p.BuyerDtls.Pin, 400051); assert.equal(p.BuyerDtls.Loc, 'Mumbai');
  assert.equal(p.ItemList.length, 2);
  assert.deepEqual([p.ItemList[1].Qty, p.ItemList[1].UnitPrice, p.ItemList[1].TotAmt], [4, 2700, 10800]); // overtime line
  assert.equal(p.ItemList[0].HsnCd, '998314'); assert.equal(p.ItemList[0].IsServc, 'Y'); assert.equal(p.ItemList[0].GstRt, 18);
  const igst = p.ItemList.reduce((a: number, it: any) => a + it.IgstAmt, 0);
  assert.equal(Math.round(igst * 100) / 100, 53784);
  assert.deepEqual(p.ValDtls, { AssVal: 298800, CgstVal: 0, SgstVal: 0, IgstVal: 53784, CesVal: 0, StCesVal: 0, Discount: 0, OthChrg: 0, RndOffAmt: 0, TotInvVal: 352584 });
  assert.deepEqual(p.RefDtls.ContrDtls, [{ PORefr: 'PO-1' }]);

  // JSON for the IRP's bulk upload
  const dl = await app.inject({ method: 'GET', url: `/einvoice/json?ids=${inv.id}`, headers: H() });
  assert.equal(dl.statusCode, 200, dl.body);
  assert.match(String(dl.headers['content-disposition']), /e-invoice RAX-26-27-001\.json/);
  assert.equal(JSON.parse(dl.body).length, 1);
  assert.equal((await call('GET', `/invoices/${inv.id}/einvoice`)).body.einv_status, 'exported');

  // the IRP's answer, as a GSP wraps it: Status 1 + Data (a JSON string)
  const irn = 'a'.repeat(32) + '0123456789abcdef0123456789abcdef';
  const qr = fakeSigned({ SellerGstin: '29AAACD1234E1Z5', BuyerGstin: '27AAACG2222C1ZC', DocNo: 'RAX/26-27/001', DocTyp: 'INV', DocDt: p.DocDtls.Dt, TotInvVal: 352584, ItemCnt: 2, MainHsnCode: '998314', Irn: irn, IrnDt: '2026-12-10 15:20:00' });
  const answer = JSON.stringify({ Status: 1, Data: JSON.stringify({ AckNo: 112610000123456, AckDt: '2026-12-10 15:20:00', Irn: irn, SignedInvoice: fakeSigned({ DocDtls: { No: 'RAX/26-27/001' } }), SignedQRCode: qr, Status: 'ACT' }) });
  const imp = (await call('POST', '/einvoice/import', { text: answer })).body;
  assert.equal(imp.saved.length, 1, JSON.stringify(imp));
  assert.deepEqual(imp.saved[0].mismatch, []);
  e = (await call('GET', `/invoices/${inv.id}/einvoice`)).body;
  assert.equal(e.einv_status, 'registered'); assert.equal(e.irn, irn); assert.equal(e.ack_no, '112610000123456'); assert.equal(e.has_qr, true);
  assert.equal(new Date(e.ack_date).toISOString(), '2026-12-10T09:50:00.000Z'); // IST
  // a rejection and a duplicate are reported, not saved
  const dup = parseIrpResponse({ Status: 0, ErrorDetails: [{ ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' }], InfoDtls: [{ InfCd: 'DUPIRN', Desc: { AckNo: 1, AckDt: '2026-12-10 15:20:00', Irn: irn } }] });
  assert.equal(dup.failures[0].messages[0], '2150: Duplicate IRN');
  assert.equal(dup.results[0].irn, irn);
  // the same IRN cannot go on another invoice
  const other = await db.insert('invoices', { number: 'RAX/26-27/900', client_id: ctx.client.id, period_start: '2026-11-01', period_end: '2026-11-30', due_date: '2026-12-31', status: 'issued', subtotal: 100, igst: 18, total: 118 });
  assert.equal((await call('POST', `/invoices/${other.id}/einvoice/register`, { irn, ack_no: '112610000123457', ack_date: '2026-12-10 15:30:00' })).status, 400);
  assert.match((await call('POST', `/invoices/${other.id}/einvoice/register`, { signed_qr: qr, ack_date: '2026-12-10 15:30:00' })).body.error, /different IRN|not RAX\/26-27\/900|already recorded/);

  // the QR and IRN print on the Excel invoice and the HTML view
  const xl = await app.inject({ method: 'GET', url: `/invoices/${inv.id}/xlsx`, headers: H() });
  const zip = await JSZip.loadAsync(xl.rawPayload);
  assert.ok(zip.file('xl/media/rax-picture1.png'), 'QR picture in the workbook');
  const drawing = Object.keys(zip.files).find((f) => /^xl\/drawings\/drawing\d+\.xml$/.test(f))!;
  assert.match(await zip.file(drawing)!.async('string'), /e-Invoice QR/);
  assert.match(await zip.file('[Content_Types].xml')!.async('string'), /Extension="png"/);
  const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, new RegExp(`e-Invoice IRN: ${irn}`));
  assert.match(sheet, /<drawing r:id=/);
  const html = (await app.inject({ method: 'GET', url: `/invoices/${inv.id}/html`, headers: H() })).body;
  assert.match(html, new RegExp(irn)); assert.match(html, /data:image\/png;base64/);
  const png = await app.inject({ method: 'GET', url: `/invoices/${inv.id}/einvoice/qr.png`, headers: H() });
  assert.equal(png.headers['content-type'], 'image/png');

  // an invoice with a live IRN cannot just be cancelled in the app; the IRN is cancelled first (within 24 hours)
  await db.q(`UPDATE invoices SET einv_status = 'registered', irn = $2, ack_no = '1', ack_date = now() - interval '2 days' WHERE id = $1`, [other.id, 'b'.repeat(64)]);
  assert.match((await call('POST', `/invoices/${other.id}/cancel`)).body.error, /Cancel the IRN/);
  assert.match((await call('POST', `/invoices/${other.id}/einvoice/cancel`, { reason: '2', remark: 'Wrong rate' })).body.error, /within 24 hours/);
  await db.q(`UPDATE invoices SET ack_date = now() - interval '2 hours' WHERE id = $1`, [other.id]);
  assert.equal((await call('POST', `/invoices/${other.id}/einvoice/cancel`, { reason: '2', remark: '' })).status, 400);
  assert.equal((await call('POST', `/invoices/${other.id}/einvoice/cancel`, { reason: '2', remark: 'Wrong rate' })).body.ok, true);
  assert.equal((await call('POST', `/invoices/${other.id}/cancel`)).body.status, 'cancelled');
  const hist = (await call('GET', `/invoices/${other.id}/einvoice`)).body;
  assert.equal(hist.einv_status, 'cancelled'); assert.equal(hist.cancel_reason_label, 'Data entry mistake');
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

test('contractors: search by name; contracts created and edited with their contractors', async () => {
  // a second person to place, straight from the database (no requirement pipeline)
  const ravi = (await call('POST', '/persons', { full_name: 'Ravi Shankar Menon', email: 'ravi.menon@test.in', phone: '+919800000001' })).body;
  // name search: only names, starts-with first; not people whose resumes merely mention the word
  const look = (await call('GET', '/persons/lookup?q=ravi%20men')).body;
  assert.equal(look[0].id, ravi.id);
  const byName = (await call('GET', '/persons?name=Ananya')).body;
  assert.ok(byName.results.every((p: any) => /ananya/i.test(p.name ?? p.full_name)), JSON.stringify(byName.results.map((p: any) => p.name)));
  assert.equal(byName.results[0].id, ctx.ananya);
  // contractors (HRMS) search
  const found = (await call('GET', '/placements?q=ananya')).body;
  assert.deepEqual(found.map((p: any) => p.person_id), [ctx.ananya]);
  assert.equal(found[0].contract_name, 'SOW');
  assert.equal((await call('GET', '/placements?q=nobody-like-this')).body.length, 0);
  assert.equal((await call('GET', '/placements?q=globex')).body.length >= 1, true);

  // new contract with a contractor in the same step; a missing pay rate saves nothing
  const bad = await call('POST', '/contracts', { client_id: ctx.client.id, name: 'MSA 2027', billing_model: 'monthly', po_number: 'PO-77',
    contractors: { add: [{ person_id: ravi.id, role_title: 'Data Engineer', start_date: '2027-01-04', bill_rate: 250000 }] } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /Ravi Shankar Menon: add the pay rate/);
  assert.equal((await db.q(`SELECT 1 FROM contracts WHERE name = 'MSA 2027'`)).length, 0, 'nothing saved');
  const msa = (await call('POST', '/contracts', { client_id: ctx.client.id, name: 'MSA 2027', billing_model: 'monthly', po_number: 'PO-77', payout_policy: 'pay_when_paid',
    contractors: { add: [{ person_id: ravi.id, role_title: 'Data Engineer', start_date: '2027-01-04', end_date: '2027-12-31', bill_rate: 250000, pay_rate: 190000, approver_contact_id: ctx.approver.id }] } })).body;
  assert.equal(msa.contractors.added, 1);
  const rp = (await call('GET', `/placements?contract_id=${msa.id}`)).body;
  assert.equal(rp.length, 1);
  assert.equal(rp[0].full_name, 'Ravi Shankar Menon'); assert.equal(rp[0].rate_unit, 'month'); assert.equal(rp[0].status, 'upcoming');
  assert.equal(rp[0].payout_policy, 'pay_when_paid'); assert.equal(Number(rp[0].margin_pct), 24);
  // the same person twice on one contract is refused
  const twice = await call('PATCH', `/contracts/${msa.id}`, { contractors: { add: [{ person_id: ravi.id, role_title: 'X', start_date: '2027-02-01', bill_rate: 1, pay_rate: 1 }] } });
  assert.match(twice.body.error, /already on this contract/);

  // edit: rename, move Ananya onto it from the old SOW, take Ravi off (his assignment stays)
  const ed = (await call('PATCH', `/contracts/${msa.id}`, { name: 'MSA 2027 (signed)', contractors: { link: [ctx.pl.id], unlink: [rp[0].id] } })).body;
  assert.equal(ed.name, 'MSA 2027 (signed)'); assert.equal(ed.client_id, ctx.client.id);
  assert.deepEqual((await call('GET', `/placements?contract_id=${msa.id}`)).body.map((p: any) => p.person_id), [ctx.ananya]);
  assert.equal((await db.one('SELECT contract_id FROM placements WHERE id = $1', [rp[0].id]))!.contract_id, null);

  // a contract of another client cannot take this client's contractors
  const other = (await call('POST', '/clients', { name: 'Initech', gstin: '29AAACA1111B1ZM' })).body;
  const k2 = (await call('POST', '/contracts', { client_id: other.id, name: 'Initech SOW', billing_model: 'hourly' })).body;
  assert.match((await call('PATCH', `/contracts/${k2.id}`, { contractors: { link: [ctx.pl.id] } })).body.error, /another client/);
  assert.match((await call('PATCH', `/placements/${ctx.pl.id}`, { contract_id: k2.id })).body.error, /another client/);
  // put Ananya back on the original SOW so later checks see the original setup
  await call('PATCH', `/placements/${ctx.pl.id}`, { contract_id: ctx.contract.id });
});

test('two contract flows: requirement pipeline -> selected -> contract, and contract <- client-selected pool', async () => {
  const req = (await call('POST', '/requirements', { client_id: ctx.client.id, contact_id: ctx.spoc.id, title: 'Data Engineer', jd_text: 'Data Engineer: Spark, Python. 4-8 years.', bill_rate: 200000, rate_unit: 'month', positions: 2, start_date: '2027-02-01', duration_months: 6 })).body;
  const p1 = (await call('POST', '/persons', { full_name: 'Meera Pillai', email: 'meera.p@test.in' })).body;
  const p2 = (await call('POST', '/persons', { full_name: 'Arjun Rao', email: 'arjun.r@test.in' })).body;
  const s1 = (await call('POST', '/submissions', { requirement_id: req.id, person_id: p1.id })).body;
  const s2 = (await call('POST', '/submissions', { requirement_id: req.id, person_id: p2.id })).body;
  await call('PATCH', `/submissions/${s1.id}`, { stage: 'selected', offered_pay: 150000, pay_unit: 'month' });
  await call('PATCH', `/submissions/${s2.id}`, { stage: 'submitted', offered_pay: 180000, pay_unit: 'month' });

  // only the selected candidate is in the client's pool
  let pool = (await call('GET', `/clients/${ctx.client.id}/selected`)).body;
  assert.deepEqual(pool.map((x: any) => x.submission_id), [s1.id]);
  assert.equal(pool[0].requirement, 'Data Engineer'); assert.equal(Number(pool[0].offered_pay), 150000);
  assert.ok((await call('GET', `/clients/${ctx.client.id}`)).body.selected.some((x: any) => x.submission_id === s1.id));

  // a candidate who is not selected cannot be assigned
  const early = await call('POST', '/contracts', { client_id: ctx.client.id, name: 'DE SOW', billing_model: 'monthly', contractors: { add: [{ submission_id: s2.id, role_title: 'Data Engineer', start_date: '2027-02-01', bill_rate: 200000, pay_rate: 180000 }] } });
  assert.match(early.body.error, /only selected candidates/);
  // a recruiter cannot push a low margin through; an account manager / admin can
  await call('PATCH', `/submissions/${s2.id}`, { stage: 'selected' });
  const low = await call('POST', '/contracts', { client_id: ctx.client.id, name: 'DE SOW', billing_model: 'monthly', contractors: { add: [{ submission_id: s2.id, role_title: 'Data Engineer', start_date: '2027-02-01', bill_rate: 200000, pay_rate: 180000 }] } }, recruiterToken);
  assert.equal(low.status, 403); // recruiters do not edit contracts at all

  // flow 2: requirement -> selected -> new contract, both selected candidates assigned in one step
  const de = (await call('POST', '/contracts', { client_id: ctx.client.id, name: 'Data Engineering SOW', billing_model: 'monthly', po_number: 'PO-DE-1',
    contractors: { add: [
      { submission_id: s1.id, role_title: 'Data Engineer', start_date: '2027-02-01', end_date: '2027-07-31', bill_rate: 200000, pay_rate: 150000, approver_contact_id: ctx.approver.id },
      { submission_id: s2.id, role_title: 'Data Engineer', start_date: '2027-02-15', bill_rate: 200000, pay_rate: 180000 },
    ] } })).body;
  assert.equal(de.contractors.added, 2, JSON.stringify(de));
  const pls = (await call('GET', `/placements?contract_id=${de.id}`)).body;
  assert.deepEqual(pls.map((p: any) => p.full_name).sort(), ['Arjun Rao', 'Meera Pillai']);
  assert.ok(pls.every((p: any) => p.requirement_id === req.id && p.submission_id));
  const after = (await call('GET', `/requirements/${req.id}`)).body;
  assert.deepEqual(after.pipeline.map((s: any) => s.stage), ['joined', 'joined']);
  assert.ok(after.pipeline.every((s: any) => s.placement_id && s.contract_name === 'Data Engineering SOW'));
  assert.equal(after.requirement.status, 'filled');               // 2 of 2 positions
  assert.equal(after.requirement.contract_id, de.id);             // the requirement now points at its contract
  pool = (await call('GET', `/clients/${ctx.client.id}/selected`)).body;
  assert.equal(pool.length, 0);
  // and nobody is assigned twice
  const again = await call('PATCH', `/contracts/${de.id}`, { contractors: { add: [{ submission_id: s1.id, role_title: 'x', start_date: '2027-02-01', bill_rate: 1, pay_rate: 1 }] } });
  assert.match(again.body.error, /already assigned|no longer|only selected/);
});

test('admin enters and approves timesheets (client approved outside RAX), corrects before invoicing, bulk approves; invoices follow', async () => {
  const hrUser = (await call('POST', '/users', { email: 'hr2@test', name: 'HR Two', role: 'hr_ops', password: 'pw' })).body;
  const hrToken = (await call('POST', '/auth/login', { email: 'hr2@test', password: 'pw' })).body.token;
  assert.ok(hrUser.id);
  // Ananya (hourly): December, nothing submitted by her
  const dec = (await call('POST', '/timesheets/open-period', { period: '2026-12' })).body.find((t: any) => t.placement_id === ctx.pl.id);
  assert.equal((await call('POST', `/timesheets/${dec.id}/admin-approve`, { hours: 150 }, hrToken)).status, 403, 'admin only');
  assert.match((await call('POST', `/timesheets/${dec.id}/admin-approve`, {})).body.error, /Enter the hours/);
  assert.match((await call('POST', `/timesheets/${dec.id}/admin-approve`, { hours: 9999 })).body.error, /cannot be more than 744/);
  const ok = (await call('POST', `/timesheets/${dec.id}/admin-approve`, { hours: 152, ot_hours: 6, client_approver: 'Approver', approved_on: '2026-12-05' })).body;
  assert.equal(ok.status, 'approved'); assert.equal(Number(ok.hours), 152); assert.equal(Number(ok.ot_hours), 6);
  assert.match(ok.approved_by, /^Approver · recorded by Admin$/);
  assert.equal((await db.q(`SELECT 1 FROM message_logs WHERE ref_type = 'timesheet' AND ref_id = $1 AND template = 'timesheet_approval_request'`, [dec.id])).length, 0, 'nothing sent to the client');
  // correct it before invoicing
  assert.equal(Number((await call('POST', `/timesheets/${dec.id}/admin-approve`, { hours: 160, ot_hours: 0 })).body.hours), 160);
  // the November one is invoiced: locked
  assert.match((await call('POST', `/timesheets/${ctx.ts.id}/admin-approve`, { hours: 1 })).body.error, /already invoiced/);
  assert.ok((await db.one('SELECT 1 AS x FROM audit_log WHERE entity = $1 AND entity_id = $2 AND action = $3', ['timesheet', dec.id, 'admin_approve'])));

  // Data Engineering contractors (monthly) in February 2027: no timesheets yet
  const missing = (await call('GET', '/timesheets/missing?period=2027-02')).body;
  const meera = missing.find((m: any) => m.full_name === 'Meera Pillai');
  assert.ok(meera, JSON.stringify(missing));
  assert.match((await call('POST', '/timesheets/add', { placement_id: meera.placement_id, period: '2026-05' })).body.error, /outside that month/);
  const feb = (await call('POST', '/timesheets/add', { placement_id: meera.placement_id, period: '2027-02' })).body;
  assert.equal(feb.billable_days, 20);
  assert.match((await call('POST', `/timesheets/${feb.id}/admin-approve`, { days_worked: 25 })).body.error, /cannot be more than the working days/);
  const fa = (await call('POST', `/timesheets/${feb.id}/admin-approve`, { days_worked: 18, billable_days: 19 })).body;
  assert.equal(fa.status, 'approved'); assert.equal(Number(fa.days_worked), 18); assert.equal(Number(fa.billable_days), 19);

  // bulk: a submitted one is approved as entered, a draft one is skipped
  const arjun = missing.find((m: any) => m.full_name === 'Arjun Rao');
  const at = (await call('POST', '/timesheets/add', { placement_id: arjun.placement_id, period: '2027-03' })).body;
  const mt = (await call('POST', '/timesheets/add', { placement_id: meera.placement_id, period: '2027-03' })).body;
  await call('POST', `/timesheets/${at.id}/submit`, { days_worked: 20 });
  const bulk = (await call('POST', '/timesheets/admin-approve-bulk', { ids: [at.id, mt.id] })).body;
  assert.equal(bulk.approved, 1); assert.equal(bulk.skipped[0].id, mt.id);

  // and February invoices straight away: 18/19 of 2,00,000
  const inv = (await call('POST', '/invoices/run', { period_start: '2027-02-01', period_end: '2027-02-28', client_id: ctx.client.id })).body;
  const mine = inv.find((i: any) => Number(i.subtotal) === Math.round(18 / 19 * 200000 * 100) / 100);
  assert.ok(mine, JSON.stringify(inv.map((i: any) => i.subtotal)));
  assert.match((await call('POST', `/timesheets/${feb.id}/admin-approve`, { days_worked: 17 })).body.error, /already invoiced/);
});

/** multipart body with files (and fields) for app.inject */
function formData(fields: Record<string, string>, files: { name: string; data: Buffer; type?: string }[], field = 'files') {
  const boundary = '----raxts' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const f of files) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${f.name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`), f.data, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(parts) };
}

test('timesheet files from clients: read four real layouts, match contractors, import and approve, invoice; online form edit/approve/reopen; Excel; contractor link', async () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'timesheets');
  const files = fs.readdirSync(dir).sort();
  // the four contractors, on assignment in November 2026 (Mrigank by the hour)
  const k = (await call('POST', '/contracts', { client_id: ctx.client.id, name: 'Nov 2026 DevOps', billing_model: 'monthly' })).body;
  const people: Record<string, any> = {};
  for (const [name, unit, bill, pay] of [['Mannoj Kumar Modi', 'month', 210000, 160000], ['Ayush Singh Tomar', 'month', 180000, 140000], ['Mrigank Bhaskar', 'hour', 1500, 1100], ['Arun Kakkar', 'month', 200000, 150000]] as const) {
    const p = (await call('POST', '/persons', { full_name: name, email: `${name.split(' ')[0].toLowerCase()}@ts.test` })).body;
    const pl = (await call('POST', '/placements', { person_id: p.id, client_id: ctx.client.id, contract_id: k.id, role_title: 'DevOps Engineer', start_date: '2026-10-01', bill_rate: bill, pay_rate: pay, rate_unit: unit })).body;
    people[name] = pl;
  }
  // read all four files at once
  const up = formData({ period: '2026-11' }, files.map((f) => ({ name: f, data: fs.readFileSync(path.join(dir, f)) })));
  const read = await app.inject({ method: 'POST', url: '/timesheets/import/read', headers: { ...H(), ...up.headers }, payload: up.payload });
  assert.equal(read.statusCode, 200, read.body);
  const items = read.json().items;
  const by = (n: string) => items.find((i: any) => i.parsed?.name === n);
  for (const it of items) assert.ok(!it.error, `${it.filename}: ${it.error}`);
  const mannoj = by('Mannoj Kumar Modi'), ayush = by('Ayush Singh Tomar'), mrigank = by('Mrigank Bhaskar'), arun = by('Arun Kakkar');
  assert.equal(mannoj.parsed.format, 'daily_list'); assert.equal(mrigank.parsed.format, 'task_grid'); assert.equal(arun.parsed.format, 'booking_report');
  assert.deepEqual([mannoj.totals.days_worked, mannoj.working_days, mannoj.parsed.manager], [21, 21, 'Muralidharan Narayanan']);
  assert.deepEqual(mannoj.parsed.leave, { carry_in: 2, allowed: 1, taken: 1, lop: null, carry_out: 2 });
  assert.deepEqual([ayush.totals.days_worked, ayush.working_days], [20, 20]);
  assert.deepEqual([mrigank.totals.hours, mrigank.totals.days_worked], [168, 21]);
  assert.deepEqual([arun.totals.days_worked, arun.working_days, arun.totals.hours, arun.parsed.employee_ref], [18, 20, 152, 'ST/CNT/26/522']);
  for (const it of items) assert.ok(it.checks.every((c: any) => c.ok), `${it.filename}: ${JSON.stringify(it.checks)}`);
  for (const it of items) assert.equal(it.match.best?.placement_id, people[it.parsed.name].id, `${it.filename} matched to ${it.match.best?.full_name}`);
  assert.match(arun.parsed.notes.join(' '), /30 Nov is pending/);

  // a recruiter cannot import; HR can (they wait for approval), admin imports and approves
  assert.equal((await app.inject({ method: 'POST', url: '/timesheets/import/apply', headers: { authorization: `Bearer ${recruiterToken}`, 'content-type': 'application/json' }, payload: JSON.stringify({ items: [{}] }) })).statusCode, 403);
  const applyItems = items.map((it: any) => ({ filename: it.filename, path: it.path, format: it.parsed.format, placement_id: it.match.best.placement_id, period_start: it.parsed.period_start,
    days: it.parsed.days, working_days: it.working_days, approve: true, client_approver: it.parsed.manager ?? 'Client', approved_on: '2026-12-02',
    header: { client_employee_ref: it.parsed.employee_ref, project: it.parsed.project, client_manager: it.parsed.manager, leave_carry_in: it.parsed.leave.carry_in, leave_allowed: it.parsed.leave.allowed, leave_taken: it.parsed.leave.taken, leave_lop: it.parsed.leave.lop, leave_carry_out: it.parsed.leave.carry_out } }));
  const applied = (await call('POST', '/timesheets/import/apply', { items: applyItems })).body.results;
  for (const r of applied) assert.ok(!r.error, r.error);
  const res = (n: string) => applied.find((r: any) => r.name === n);
  assert.deepEqual([res('Mannoj Kumar Modi').status, res('Mannoj Kumar Modi').days_worked, res('Mannoj Kumar Modi').working_days], ['approved', 21, 21]);
  assert.deepEqual([res('Arun Kakkar').days_worked, res('Arun Kakkar').working_days], [18, 20]);
  assert.equal(res('Mrigank Bhaskar').hours, 168);
  const arunTs = res('Arun Kakkar').timesheet_id;
  assert.equal((await db.one('SELECT client_employee_ref FROM placements WHERE id = $1', [people['Arun Kakkar'].id])).client_employee_ref, 'ST/CNT/26/522', 'remembered for next month');
  const src = await app.inject({ method: 'GET', url: `/timesheets/${arunTs}/source`, headers: H() });
  assert.equal(src.statusCode, 200); assert.equal(src.rawPayload.subarray(0, 4).toString(), '%PDF');

  // the online form: days, totals, header; admin corrects Arun once 30 Nov is approved at the client
  const form = (await call('GET', `/timesheets/${arunTs}/form`)).body;
  assert.equal(form.days.length, 30); assert.equal(form.totals.days_worked, 18); assert.equal(form.client_employee_ref, 'ST/CNT/26/522'); assert.equal(form.can_approve, true);
  const days = form.days.map((d: any) => (d.day === '2026-11-30' ? { ...d, billed: 1, client_status: 'Approved' } : d));
  const hrForm = await app.inject({ method: 'PUT', url: `/timesheets/${arunTs}/form`, headers: { authorization: `Bearer ${(await call('POST', '/auth/login', { email: 'hr2@test', password: 'pw' })).body.token}`, 'content-type': 'application/json' }, payload: JSON.stringify({ days }) });
  assert.match(hrForm.json().error, /only an admin/i, 'approved: HR cannot change it');
  const fixed = (await call('POST', `/timesheets/${arunTs}/form/approve`, { days, client_approver: 'Dentsu PM', approved_on: '2026-12-03' })).body;
  assert.equal(fixed.totals.days_worked, 19); assert.equal(Number(fixed.days_worked), 19); assert.equal(fixed.status, 'approved'); assert.match(fixed.approved_by, /^Dentsu PM · recorded by Admin/);
  assert.match((await call('PUT', `/timesheets/${arunTs}/form`, { days: form.days.map((d: any) => ({ ...d, billed: 1 })) })).body.error, /more than the 20 working days/);
  assert.match((await call('PUT', `/timesheets/${arunTs}/form`, { days: [{ day: '2026-11-02', kind: 'work', billed: 2 }] })).body.error, /cannot be more than 1/);
  // reopen (admin) and approve again
  assert.equal((await call('POST', `/timesheets/${arunTs}/form/reject`, { reason: 'Check 16 Nov' })).body.status, 'rejected');
  assert.equal((await call('POST', `/timesheets/${arunTs}/form/approve`, { client_approver: 'Dentsu PM' })).body.status, 'approved');

  // Excel in the daily layout
  const x = await app.inject({ method: 'GET', url: `/timesheets/${res('Mannoj Kumar Modi').timesheet_id}/form.xlsx`, headers: H() });
  assert.equal(x.statusCode, 200);
  const zx = await JSZip.loadAsync(x.rawPayload);
  const sheet = await zx.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, /Mannoj Kumar Modi/); assert.match(sheet, /Availed a day off \(Diwali\)/); assert.match(sheet, /Muralidharan Narayanan/);
  assert.equal((sheet.match(/Weekend/g) ?? []).length >= 9, true);

  // invoices from the imported months: Mannoj 21/21 of 2,10,000; Arun 19/20 of 2,00,000; Mrigank 168 h x 1,500
  const inv = (await call('POST', '/invoices/run', { period_start: '2026-11-01', period_end: '2026-11-30', client_id: ctx.client.id })).body;
  const lines = (await db.q(`SELECT il.amount::float AS amount, il.description FROM invoice_lines il WHERE il.invoice_id = ANY($1)`, [inv.map((i: any) => i.id)]));
  const amt = (re: RegExp) => lines.filter((l: any) => re.test(l.description)).reduce((a: number, l: any) => a + l.amount, 0);
  assert.equal(amt(/Mannoj/), 210000); assert.equal(amt(/Arun/), 190000); assert.equal(amt(/Mrigank/), 252000); assert.equal(amt(/Ayush/), 180000);

  // the contractor's link uses the same day-by-day form
  const ts2 = (await call('POST', '/timesheets/add', { placement_id: people['Ayush Singh Tomar'].id, period: '2026-12' })).body;
  const { signLink } = await import('../src/lib/auth.js');
  const tok = signLink('timesheet', ts2.id, 5);
  const pub = (await app.inject({ method: 'GET', url: `/public/timesheet/${tok}` })).json();
  assert.equal(pub.days.length, 31); assert.equal(pub.editable, true);
  const mine = pub.days.map((d: any) => (d.day === '2026-12-25' ? { ...d, kind: 'holiday', billed: 0, hours: 0, tasks: 'Christmas' } : d.day === '2026-12-31' ? { ...d, kind: 'leave', billed: 0, hours: 0 } : d));
  const sent = (await app.inject({ method: 'POST', url: `/public/timesheet/${tok}`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ days: mine, notes: 'December' }) })).json();
  assert.equal(sent.status, 'submitted'); assert.equal(sent.totals.days_worked, 21); assert.equal(Number(sent.billable_days), 22);
  assert.equal((await app.inject({ method: 'GET', url: `/public/approve/${signLink('approve', ts2.id, 5)}` })).json().days.length, 31);
});

test('invoice editor: page laid out like the template, changes on this invoice or written back to the master, issued invoices keep what was sent', async () => {
  const invs = (await db.q(`SELECT DISTINCT i.id, p.full_name FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id JOIN placements pl ON pl.id = l.placement_id JOIN persons p ON p.id = pl.person_id WHERE i.client_id = $1`, [ctx.client.id]));
  const invOf = (name: string) => invs.find((r: any) => r.full_name === name)!.id;
  const mannoj = invOf('Mannoj Kumar Modi'), arun = invOf('Arun Kakkar');
  await call('POST', `/invoices/${arun}/issue`);

  let ed = (await call('GET', `/invoices/${mannoj}/editor`)).body;
  assert.equal(ed.editable, true);
  assert.equal(ed.fields.client_name.master.kind, 'client');
  assert.equal(ed.fields.company_name.master.kind, 'settings');
  assert.ok(ed.layout.cells.some((c: any) => c.tpl === '{{client_name}}'));
  assert.ok(ed.layout.cells.some((c: any) => c.f && /^ROUND\(K17\*L17,2\)$/.test(c.f) && c.line === 0));
  assert.ok(ed.layout.cols.length >= 13 && ed.layout.shapes.some((s: any) => s.kind === 'pic'));
  const line = ed.lines[0];
  assert.equal(line.values.base, 21); assert.equal(line.values.qty, 21); assert.equal(line.masters.rate.kind, 'placement');
  // more lines than the template has rows: the layout grows
  const big = (await call('POST', `/invoices/${mannoj}/editor/layout`, { lines: 7 })).body.layout;
  assert.ok(big.rows.length > ed.layout.rows.length);
  assert.ok(big.cells.some((c: any) => c.line === 6));

  const oldCompany = (await call('GET', '/settings')).body.company.company_name;
  assert.equal((await db.one('SELECT einv_status FROM invoices WHERE id = $1', [ctx.inv.id]))!.einv_status, 'registered'); // IRN on the IRP
  const r = await call('PUT', `/invoices/${mannoj}/editor`, {
    fields: { client_name: 'Dentsu Override Pvt Ltd', company_name: 'Vermis Labs Pvt Ltd', po_number: 'PO-7781' },
    lines: [{ id: line.id, values: { ...line.values, qty: 20, rate: 220000 } }, { values: { description: 'Laptop reimbursement', billing_note: 'Laptop reimbursement', uom: 'Unit', base: 1, rate: 5000, qty: 1 } }],
    master: ['field:company_name', `line:${line.id}:rate`],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 2,20,000 / 21 x 20 = 2,09,523.81, plus 5,000
  assert.equal(r.body.totals.subtotal, 214523.81);
  assert.equal(r.body.totals.total, Math.round((214523.81 + r.body.totals.cgst + r.body.totals.sgst + r.body.totals.igst) * 100) / 100);
  assert.ok(r.body.masterUpdates.some((m: string) => /Company settings/.test(m)));
  assert.ok(r.body.protectedInvoices >= 1);
  ed = r.body.editor;
  assert.equal(ed.fields.client_name.value, 'Dentsu Override Pvt Ltd'); assert.equal(ed.fields.client_name.changed, true);
  assert.equal(ed.fields.company_name.changed, false);
  assert.equal(ed.lines.length, 2); assert.equal(ed.lines[0].values.amount, 209523.81); assert.deepEqual(ed.lines[0].changed, ['qty']);
  assert.equal(ed.history.length, 1);

  // masters: assignment rate and company name updated; client name not
  assert.equal(Number((await db.one('SELECT bill_rate FROM placements WHERE id = (SELECT placement_id FROM invoice_lines WHERE id = $1)', [line.id]))!.bill_rate), 220000);
  assert.equal((await call('GET', '/settings')).body.company.company_name, 'Vermis Labs Pvt Ltd');
  assert.notEqual((await db.one('SELECT legal_name, name FROM clients WHERE id = $1', [ctx.client.id]))!.legal_name, 'Dentsu Override Pvt Ltd');
  // the e-invoice registered on the IRP keeps the company name it was registered with; other invoices follow the master
  assert.equal((await db.one('SELECT overrides FROM invoices WHERE id = $1', [ctx.inv.id]))!.overrides.company_name, oldCompany);
  assert.equal((await db.one('SELECT overrides FROM invoices WHERE id = $1', [arun]))!.overrides.company_name, undefined);
  const sheetOf = async (id: number) => (await JSZip.loadAsync((await app.inject({ method: 'GET', url: `/invoices/${id}/xlsx`, headers: H() })).rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  const sm = await sheetOf(mannoj);
  assert.match(sm, /Dentsu Override Pvt Ltd/); assert.match(sm, /Laptop reimbursement/); assert.match(sm, /PO-7781|>220000</);
  // the e-invoice uses the name on the invoice
  const { buildEInvoice } = await import('../src/lib/einvoice.js');
  assert.equal((await buildEInvoice(mannoj)).payload.BuyerDtls.LglNm, 'Dentsu Override Pvt Ltd');

  // renaming the client from the client page: an open invoice follows it, this invoice keeps its own name
  await call('PATCH', `/clients/${ctx.client.id}`, { legal_name: 'Renamed Client Ltd' });
  assert.equal((await call('GET', `/invoices/${arun}/editor`)).body.fields.client_name.value, 'Renamed Client Ltd');
  assert.equal((await call('GET', `/invoices/${mannoj}/editor`)).body.fields.client_name.value, 'Dentsu Override Pvt Ltd');

  // remove the added line; a removed timesheet line makes the timesheet billable again
  ed = (await call('GET', `/invoices/${mannoj}/editor`)).body;
  const r2 = (await call('PUT', `/invoices/${mannoj}/editor`, { lines: [{ id: ed.lines[0].id, values: {} }] })).body;
  assert.equal(r2.totals.subtotal, 209523.81);
  // checks
  assert.match((await call('PUT', `/invoices/${mannoj}/editor`, { fields: { invoice_number: (await db.one('SELECT number FROM invoices WHERE id = $1', [arun]))!.number } })).body.error, /already used/);
  assert.match((await call('PUT', `/invoices/${mannoj}/editor`, { lines: [] })).body.error, /at least one line/);
  // a paid invoice cannot be edited
  const paid = (await call('GET', `/invoices/${ctx.inv.id}/editor`)).body;
  assert.equal(paid.editable, false); assert.match(paid.lock, /paid/);
  assert.equal((await call('PUT', `/invoices/${ctx.inv.id}/editor`, { fields: { po_number: 'X' } })).status, 400);
});

test('client codes: invoices numbered CODE/FY/running number from the client\'s starting number, in contract order; preview; delete drafts', async () => {
  const cl = (await call('POST', '/clients', { name: 'Ibis Systems', legal_name: 'Ibis Systems Pvt Ltd', gstin: '29AAACI1234F1Z1', code: 'ibs', invoice_start_seq: 221, payment_terms_days: 30 })).body;
  assert.equal(cl.code, 'IBS'); assert.ok(cl.invoice_start_fy);
  assert.match((await call('POST', '/clients', { name: 'Other', code: 'IBS' })).body.error, /already used by Ibis Systems/);
  assert.match((await call('PATCH', `/clients/${cl.id}`, { code: 'I' })).body.error, /2 or more/);
  assert.match((await call('PATCH', `/clients/${cl.id}`, { code: 'IB1' })).body.error, /letters only/);
  assert.equal((await call('PATCH', `/clients/${cl.id}`, { code: 'ib' })).body.code, 'IB');
  assert.equal((await call('PATCH', `/clients/${cl.id}`, { code: 'IBSX' })).body.code, 'IBSX');
  await call('PATCH', `/clients/${cl.id}`, { code: 'IBS' });
  // two contracts, two contractors with approved timesheets for October
  const mk = async (name: string, contract: string, po: string) => {
    const k = (await call('POST', '/contracts', { client_id: cl.id, name: contract, billing_model: 'monthly', po_number: po })).body;
    const person = (await call('POST', '/persons', { full_name: name, email: `${name.split(' ')[0].toLowerCase()}@ibs.test` })).body;
    const pl = (await call('POST', '/placements', { person_id: person.id, client_id: cl.id, contract_id: k.contract?.id ?? k.id, role_title: 'Engineer', bill_rate: 100000, pay_rate: 70000, rate_unit: 'month', start_date: '2026-10-01' })).body;
    assert.ok(pl.id, JSON.stringify(pl));
    const ts = (await call('POST', '/timesheets/add', { placement_id: pl.id, period: '2026-10' })).body;
    const ap = await call('POST', `/timesheets/${ts.id}/form/approve`, { client_approver: 'PM' });
    assert.equal(ap.body.status, 'approved', JSON.stringify(ap.body));
    return { k: k.contract ?? k, person };
  };
  const a = await mk('Zed Alpha', 'Zeta contract', 'PO-Z'), b = await mk('Amy Beta', 'Alpha contract', 'PO-A');
  let detail = (await call('GET', `/clients/${cl.id}`)).body;
  assert.deepEqual(detail.contracts.map((c: any) => c.name), ['Zeta contract', 'Alpha contract']);
  // move Alpha first
  assert.equal((await call('PUT', `/clients/${cl.id}/contract-order`, { ids: [a.k.id] })).status, 400);
  await call('PUT', `/clients/${cl.id}/contract-order`, { ids: [b.k.id, a.k.id] });
  detail = (await call('GET', `/clients/${cl.id}`)).body;
  assert.deepEqual(detail.contracts.map((c: any) => c.name), ['Alpha contract', 'Zeta contract']);

  // preview: exact numbers, nothing saved
  const body = { period_start: '2026-10-01', period_end: '2026-10-31', client_id: cl.id };
  const pv = (await call('POST', '/invoices/run', { ...body, preview: true })).body;
  const fyS = (await import('../src/lib/accounting.js')).financialYear(new Date()).slice(2);
  assert.deepEqual(pv.map((x: any) => x.number), [`IBS/${fyS}/221`, `IBS/${fyS}/222`]);
  assert.equal(pv[0].contract, 'Alpha contract'); assert.equal(pv[0].lines.length, 1);
  assert.equal((await db.q('SELECT 1 FROM invoices WHERE client_id = $1', [cl.id])).length, 0);
  const made = (await call('POST', '/invoices/run', body)).body;
  assert.deepEqual(made.map((x: any) => x.number), [`IBS/${fyS}/221`, `IBS/${fyS}/222`]);
  assert.equal(made[0].po_number, 'PO-A');

  // delete the second draft: its timesheet is free again and the number is reused
  const d = (await call('DELETE', `/invoices/${made[1].id}`)).body;
  assert.equal(d.number, `IBS/${fyS}/222`); assert.equal(d.timesheets, 1);
  const again = (await call('POST', '/invoices/run', body)).body;
  assert.deepEqual(again.map((x: any) => x.number), [`IBS/${fyS}/222`]);
  // an issued invoice cannot be deleted
  await call('POST', `/invoices/${made[0].id}/issue`);
  assert.match((await call('DELETE', `/invoices/${made[0].id}`)).body.error, /Only draft invoices/);
  const bulk = (await call('POST', '/invoices/delete-drafts', { ids: [made[0].id, again[0].id] })).body;
  assert.deepEqual(bulk.deleted, [`IBS/${fyS}/222`]); assert.equal(bulk.skipped.length, 1);
  // raising the starting number jumps the series ahead
  await call('PATCH', `/clients/${cl.id}`, { invoice_start_seq: 300 });
  assert.deepEqual((await call('POST', '/invoices/run', body)).body.map((x: any) => x.number), [`IBS/${fyS}/300`]);
});

test('invoice form: a line\'s Particulars wording is printed as typed and becomes its description; clearing it goes back to the template sentence', async () => {
  const inv = (await db.q(`SELECT id FROM invoices WHERE status = 'draft' ORDER BY id LIMIT 1`))[0];
  let ed = (await call('GET', `/invoices/${inv.id}/editor`)).body;
  assert.match(ed.particulars, /\{\{line\.contractor\}\}/);
  const l = ed.lines[0];
  const r = await call('PUT', `/invoices/${inv.id}/editor`, { lines: [{ id: l.id, values: { ...l.values, particulars: 'Cloud migration support – November 2026' } }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ed = r.body.editor;
  assert.equal(ed.lines[0].values.particulars, 'Cloud migration support – November 2026');
  assert.equal(ed.lines[0].values.description, 'Cloud migration support – November 2026');
  const sheet = await (await JSZip.loadAsync((await app.inject({ method: 'GET', url: `/invoices/${inv.id}/xlsx`, headers: H() })).rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, /Cloud migration support – November 2026/);
  assert.doesNotMatch(sheet, /Resource on Contract - [^<]*\(DOJ/);
  // back to the template's sentence
  const back = (await call('PUT', `/invoices/${inv.id}/editor`, { lines: [{ id: l.id, values: { ...ed.lines[0].values, particulars: '' } }] })).body.editor;
  assert.equal(back.lines[0].values.particulars, undefined);
  const sheet2 = await (await JSZip.loadAsync((await app.inject({ method: 'GET', url: `/invoices/${inv.id}/xlsx`, headers: H() })).rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet2, /Resource on Contract - /);
});

test('search box: clients, people, contractors with their latest timesheet, requirements and invoices in one search', async () => {
  const r = (await call('GET', '/search?q=globex')).body.results;
  assert.ok(r.some((x: any) => x.kind === 'Client' && x.href.startsWith('/clients/')));
  assert.ok(r.some((x: any) => x.kind === 'Invoice'));
  const m = (await call('GET', '/search?q=mannoj')).body.results;
  assert.ok(m.some((x: any) => x.kind === 'Contractor') && m.some((x: any) => x.kind === 'Timesheet' && x.href.startsWith('/timesheets/')));
  assert.deepEqual((await call('GET', '/search?q=a')).body.results, []);
  // invoices only for roles that see invoices
  assert.ok(!(await call('GET', '/search?q=globex', undefined, recruiterToken)).body.results.some((x: any) => x.kind === 'Invoice'));
});

test('paid leave per contract: accumulates, opening balance, comp-off for weekend work, LOP, manual override, later months follow; DOJ and employee ID on assignment; particulars; extension and SoW', async () => {
  const cl = (await call('POST', '/clients', { name: 'Leave Co', gstin: '29AAACL1234F1Z1', code: 'LVC', invoice_start_seq: 1 })).body;
  const person = (await call('POST', '/persons', { full_name: 'Lata Verma', email: 'lata@lv.test' })).body;
  const k = (await call('POST', '/contracts', { client_id: cl.id, name: 'LV SOW', billing_model: 'monthly', start_date: '2026-10-01', end_date: '2026-12-31', paid_leave_per_month: 1, leave_carry_forward: true,
    contractors: { add: [{ person_id: person.id, role_title: 'Analyst', start_date: '2026-10-01', end_date: '2026-12-31', bill_rate: 220000, pay_rate: 150000, client_employee_ref: 'E77', leave_opening_balance: 2, leave_opening_month: '2026-11' }] } })).body;
  assert.equal(k.paid_leave_per_month, 1);
  const pl = (await db.one('SELECT * FROM placements WHERE person_id = $1', [person.id]))!;
  assert.equal(pl.client_employee_ref, 'E77'); assert.equal(Number(pl.leave_opening_balance), 2);

  const open = async (period: string) => (await call('POST', '/timesheets/add', { placement_id: pl.id, period })).body.id;
  const nov = await open('2026-11'), dec = await open('2026-12');
  const mark = (days: any[], changes: Record<string, any>) => days.map((d) => (changes[d.day] ? { ...d, ...changes[d.day] } : d));
  // November (20 working days): leave 3rd and 4th, comp-off 5th, worked Saturday 7th earning comp-off
  let f = (await call('GET', `/timesheets/${nov}/form`)).body;
  assert.equal(f.leave.month.carry_in, 2); assert.equal(f.leave.month.allowed, 1);
  let r = await call('PUT', `/timesheets/${nov}/form`, { days: mark(f.days, { '2026-11-03': { kind: 'leave' }, '2026-11-04': { kind: 'leave' }, '2026-11-05': { kind: 'compoff' }, '2026-11-07': { kind: 'weekend', hours: 8, comp_earned: 1 } }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let m = r.body.leave.month;
  assert.deepEqual([m.carry_in, m.allowed, m.comp_earned, m.available, m.taken, m.paid, m.lop, m.carry_out], [2, 1, 1, 4, 3, 3, 0, 1]);
  assert.equal(Number(r.body.days_worked), Number(r.body.billable_days)); // paid leave is billed

  // December: 3 leave days, 1 carried in + 1 allowed = 2 paid, 1 LOP
  f = (await call('GET', `/timesheets/${dec}/form`)).body;
  assert.equal(f.leave.month.carry_in, 1);
  r = await call('PUT', `/timesheets/${dec}/form`, { days: mark(f.days, { '2026-12-08': { kind: 'leave' }, '2026-12-09': { kind: 'leave' }, '2026-12-10': { kind: 'leave' } }) });
  m = r.body.leave.month;
  assert.deepEqual([m.carry_in, m.available, m.taken, m.paid, m.lop, m.carry_out], [1, 2, 3, 2, 1, 0]);
  const decWorking = Number(r.body.billable_days);
  assert.equal(Number(r.body.days_worked), decWorking - 1);
  assert.equal(r.body.days.find((d: any) => d.day === '2026-12-10').billed, 0); // the last leave day is LOP

  // one more leave in November: December's balance follows
  f = (await call('GET', `/timesheets/${nov}/form`)).body;
  await call('PUT', `/timesheets/${nov}/form`, { days: mark(f.days, { '2026-11-06': { kind: 'leave' } }) });
  m = (await call('GET', `/timesheets/${dec}/form`)).body.leave.month;
  assert.deepEqual([m.carry_in, m.paid, m.lop], [0, 1, 2]);
  assert.equal(Number((await db.one('SELECT days_worked FROM timesheets WHERE id = $1', [dec]))!.days_worked), decWorking - 2);

  // accumulated balance typed in for December
  f = (await call('GET', `/timesheets/${dec}/form`)).body;
  r = await call('PUT', `/timesheets/${dec}/form`, { days: f.days, header: { leave_manual: { carry_in: true }, leave_carry_in: 5 } });
  m = r.body.leave.month;
  assert.deepEqual([m.carry_in, m.paid, m.lop, m.carry_out, !!m.manual.carry_in], [5, 3, 0, 3, true]);

  // invoice: particulars with employee ID, DOJ, month, paid leave and LOP
  await call('POST', `/timesheets/${dec}/form/approve`, { client_approver: 'PM' });
  const inv = (await call('POST', '/invoices/run', { period_start: '2026-12-01', period_end: '2026-12-31', client_id: cl.id })).body[0];
  const sheet = await (await JSZip.loadAsync((await app.inject({ method: 'GET', url: `/invoices/${inv.id}/xlsx`, headers: H() })).rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, /Resource on Contract - Lata Verma \(EMPID: E77, DOJ: 01-Oct-2026\) - Billing for the month of Dec 2026\. \(3 - Paid Leave\(s\), 0 - LOP\)/);
  // without an employee ID the EMPID part goes
  const ed = (await call('GET', `/invoices/${inv.id}/editor`)).body;
  assert.equal(ed.lines[0].values.emp_id, 'E77');
  await call('PUT', `/invoices/${inv.id}/editor`, { lines: [{ id: ed.lines[0].id, values: { ...ed.lines[0].values, emp_id: '' } }] });
  const sheet2 = await (await JSZip.loadAsync((await app.inject({ method: 'GET', url: `/invoices/${inv.id}/xlsx`, headers: H() })).rawPayload)).file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet2, /Lata Verma \(DOJ: 01-Oct-2026\) - Billing for the month of Dec 2026\./);
  // invoiced months keep their leave figures
  assert.match((await call('PUT', `/timesheets/${dec}/form`, { days: f.days })).body.error, /invoiced/);

  // extend the contract with a new PO; the contractor ending with it is extended; SoW attached to the extension
  assert.match((await call('POST', `/contracts/${k.id}/extend`, { new_end: '2026-11-30' })).body.error, /after the current one/);
  const ext = (await call('POST', `/contracts/${k.id}/extend`, { new_end: '2027-06-30', po_number: 'PO-LV-2', note: 'Renewed for H1' })).body;
  assert.equal(ext.placements_extended, 1); assert.equal(ext.previous_end, '2026-12-31');
  assert.equal((await db.one('SELECT end_date FROM placements WHERE id = $1', [pl.id]))!.end_date, '2027-06-30');
  assert.equal((await db.one('SELECT po_number, end_date FROM contracts WHERE id = $1', [k.id]))!.po_number, 'PO-LV-2');
  const up = multipart({ kind: 'sow', title: 'SoW H1 2027', extension_id: String(ext.id), valid_from: '2027-01-01', valid_to: '2027-06-30' }, [{ name: 'SoW H1.pdf', data: Buffer.from('%PDF-1.4 sow'), type: 'application/pdf' }]);
  const doc = (await app.inject({ method: 'POST', url: `/contracts/${k.id}/documents`, payload: up.payload, headers: { ...H(), ...up.headers } })).json();
  assert.equal(doc.kind, 'sow'); assert.equal(doc.extension_id, ext.id);
  const detail = (await call('GET', `/clients/${cl.id}`)).body.contracts[0];
  assert.equal(detail.extensions.length, 1); assert.equal(detail.documents[0].title, 'SoW H1 2027');
  const dl = await app.inject({ method: 'GET', url: `/contracts/${k.id}/documents/${doc.id}/file`, headers: H() });
  assert.equal(dl.body, '%PDF-1.4 sow');
  assert.equal((await call('DELETE', `/contracts/${k.id}/documents/${doc.id}`)).body.ok, true);
});

test('delete timesheets (admin, not on an issued invoice), requirements on hold or deleted, bill rate bid per candidate', async () => {
  // a client, requirement, candidate with a higher bid than the requirement rate
  const cl = (await call('POST', '/clients', { name: 'Hold Co', gstin: '29AAACH1234F1Z1' })).body;
  const req1 = (await call('POST', '/requirements', { client_id: cl.id, title: 'Data Analyst', jd_text: 'SQL, Python', bill_rate: 150000, rate_unit: 'month', positions: 1 })).body;
  const person = (await call('POST', '/persons', { full_name: 'Bid Person', email: 'bid@hc.test' })).body;
  const sub = (await call('POST', '/submissions', { requirement_id: req1.id, person_id: person.id })).body;
  const s2 = (await call('PATCH', `/submissions/${sub.id}`, { bill_rate: 170000, offered_pay: 119000 })).body;
  assert.equal(Number(s2.bill_rate), 170000); assert.equal(Number(s2.margin_pct), 30);
  assert.equal((await call('PATCH', `/submissions/${sub.id}`, { bill_rate: 150000 })).body.bill_rate, null); // back to the requirement's rate
  await call('PATCH', `/submissions/${sub.id}`, { bill_rate: 160000, stage: 'selected' });
  const pool = (await call('GET', `/clients/${cl.id}`)).body.selected;
  assert.equal(Number(pool[0].bill_rate), 160000); assert.equal(Number(pool[0].requirement_bill_rate), 150000);

  // hold and resume, then delete (pipeline goes with it)
  const h = (await call('POST', `/requirements/${req1.id}/hold`, {})).body;
  assert.equal(h.status, 'on_hold');
  assert.notEqual((await call('POST', `/requirements/${req1.id}/hold`, { on: false })).body.status, 'on_hold');
  const req2 = (await call('POST', '/requirements', { client_id: cl.id, title: 'To delete', jd_text: 'Java', positions: 1 })).body;
  await call('POST', '/submissions', { requirement_id: req2.id, person_id: person.id });
  const del = (await call('DELETE', `/requirements/${req2.id}`)).body;
  assert.equal(del.deleted, 'To delete'); assert.equal(del.submissions, 1);
  assert.equal((await call('GET', `/requirements/${req2.id}`)).status, 404);

  // placed on the requirement through a contract: cannot hold or delete
  const k = (await call('POST', '/contracts', { client_id: cl.id, name: 'HC', billing_model: 'monthly', contractors: { add: [{ submission_id: sub.id, role_title: 'Data Analyst', start_date: '2026-11-01', pay_rate: 112000 }] } })).body;
  assert.ok(k.id, JSON.stringify(k));
  const pl = (await db.one('SELECT * FROM placements WHERE submission_id = $1', [sub.id]))!;
  assert.equal(Number(pl.bill_rate), 160000); // the bid, not the requirement's rate
  assert.match((await call('DELETE', `/requirements/${req1.id}`)).body.error, /placed|contract|filled/);
  assert.match((await call('POST', `/requirements/${req1.id}/hold`, {})).body.error, /cannot be put on hold/);

  // timesheet approved and on a draft invoice: delete removes it from the draft (draft deleted when empty)
  const ts = (await call('POST', '/timesheets/add', { placement_id: pl.id, period: '2026-11' })).body;
  await call('POST', `/timesheets/${ts.id}/form/approve`, { client_approver: 'PM' });
  const inv = (await call('POST', '/invoices/run', { period_start: '2026-11-01', period_end: '2026-11-30', client_id: cl.id })).body[0];
  assert.equal((await call('DELETE', `/timesheets/${ts.id}`, undefined, recruiterToken)).status, 403);
  const d1 = (await call('DELETE', `/timesheets/${ts.id}`)).body;
  assert.deepEqual(d1.invoices_deleted, [inv.number]);
  assert.equal((await db.q('SELECT 1 FROM invoices WHERE id = $1', [inv.id])).length, 0);
  // on an issued invoice: refused
  const ts2 = (await call('POST', '/timesheets/add', { placement_id: pl.id, period: '2026-11' })).body;
  await call('POST', `/timesheets/${ts2.id}/form/approve`, { client_approver: 'PM' });
  const inv2 = (await call('POST', '/invoices/run', { period_start: '2026-11-01', period_end: '2026-11-30', client_id: cl.id })).body[0];
  await call('POST', `/invoices/${inv2.id}/issue`);
  assert.match((await call('DELETE', `/timesheets/${ts2.id}`)).body.error, /issued/);
});

test('e-invoice API: sign-in, generate IRN, duplicate, token refresh, fetch, cancel on the IRP, auto on issue, GSTIN lookup', async () => {
  const { startMockIrp } = await import('./mockIrp.js');
  const { config } = await import('../src/config.js');
  const { resetIrpSession } = await import('../src/lib/irp.js');
  const creds = { clientId: 'AAACD29TXP1ZKZY', clientSecret: 'sekret', username: 'demo_api', password: 'pass@123', gstin: '29AAACD1234E1Z5' };
  const irp = await startMockIrp(creds);
  const saved = { ...config.einvoice };
  try {
    // not set up: portal upload is the method, clear message, no call made
    const c0 = (await call('GET', '/einvoice/connection')).body;
    assert.equal(c0.configured, false); assert.equal(c0.method, 'portal');
    const anyInv = (await db.q(`SELECT id FROM invoices WHERE status <> 'draft' LIMIT 1`))[0];
    assert.match((await call('POST', `/invoices/${anyInv.id}/einvoice/generate`)).body.error, /portal upload/);

    Object.assign(config.einvoice, { mode: 'sandbox', baseUrl: irp.url, clientId: creds.clientId, clientSecret: creds.clientSecret, username: creds.username, password: 'wrong', publicKey: irp.publicKeyPem, gstin: '' });
    resetIrpSession();
    const conn = (await call('GET', '/einvoice/connection')).body;
    assert.equal(conn.configured, true); assert.equal(conn.gstin, creds.gstin); assert.equal(conn.mode, 'sandbox');
    assert.equal(JSON.stringify(conn).includes('sekret'), false); // secrets never leave the server
    const bad = await call('POST', '/einvoice/connection/test');
    assert.equal(bad.status, 400); assert.match(bad.body.error, /Sign-in .* failed: Invalid user name or password \(1005\)/);
    config.einvoice.password = creds.password;
    assert.equal((await call('POST', '/einvoice/connection/test')).body.ok, true); // testing works before switching over
    // portal upload stays the method until it is switched deliberately
    assert.equal((await call('GET', '/einvoice/connection')).body.method, 'portal');
    assert.equal((await call('GET', `/invoices/${anyInv.id}/einvoice`)).body.api, false);
    assert.match((await call('POST', `/invoices/${anyInv.id}/einvoice/generate`)).body.error, /portal upload/);
    assert.equal((await call('PUT', '/settings', { einvoice_method: 'bogus' })).status, 400);
    assert.equal((await call('PUT', '/settings', { einvoice_method: 'api' })).status, 200);

    // two fresh invoices for the client with a complete address
    const drafts = (await db.q(`SELECT id FROM invoices WHERE client_id = $1 AND status = 'draft' ORDER BY id`, [ctx.client.id]));
    let ids: number[] = drafts.map((d: any) => d.id);
    if (ids.length < 2) {
      const made = (await call('POST', '/invoices/run', { period_start: '2027-04-01', period_end: '2027-04-30', client_id: ctx.client.id })).body;
      ids = ids.concat((Array.isArray(made) ? made : []).map((x: any) => x.id));
    }
    const fresh = (await db.q(`SELECT id, number, status FROM invoices WHERE client_id = $1 AND einv_status IS NULL AND status IN ('draft','issued') ORDER BY id`, [ctx.client.id]));
    assert.ok(fresh.length >= 2, `need two invoices, have ${fresh.length}`);
    const [a, b] = fresh;
    for (const x of [a]) if (x.status === 'draft') await call('POST', `/invoices/${x.id}/issue`);

    // a draft can't be registered
    if (b.status === 'draft') assert.match((await call('POST', `/invoices/${b.id}/einvoice/generate`)).body.error, /draft/);

    // generate: IRN, Ack and signed QR saved; the payload sent is the checked INV-01 JSON
    const g = await call('POST', `/invoices/${a.id}/einvoice/generate`);
    assert.equal(g.status, 200, JSON.stringify(g.body));
    assert.match(g.body.irn, /^[0-9a-f]{64}$/); assert.equal(g.body.qr, true);
    assert.equal(irp.state.lastPayload.DocDtls.No, a.number);
    let e = (await call('GET', `/invoices/${a.id}/einvoice`)).body;
    assert.equal(e.einv_status, 'registered'); assert.equal(e.has_qr, true); assert.equal(e.api, true); assert.ok(e.ack_no);
    // and printed on the invoice
    const png = await app.inject({ method: 'GET', url: `/invoices/${a.id}/einvoice/qr.png`, headers: H() });
    assert.equal(png.statusCode, 200);
    // asking again is refused in the app; if the app lost track, the IRP's duplicate answer is turned into the saved IRN
    assert.match((await call('POST', `/invoices/${a.id}/einvoice/generate`)).body.error, /already has an IRN/);
    await db.q(`UPDATE invoices SET einv_status = NULL, irn = NULL, ack_no = NULL WHERE id = $1`, [a.id]);
    const dup = (await call('POST', `/invoices/${a.id}/einvoice/generate`)).body;
    assert.equal(dup.duplicate, true); assert.equal(dup.irn, g.body.irn);
    assert.equal((await call('GET', `/invoices/${a.id}/einvoice`)).body.has_qr, true);
    // fetch by document
    await db.q(`UPDATE invoices SET einv_status = NULL, irn = NULL WHERE id = $1`, [a.id]);
    assert.equal((await call('POST', `/invoices/${a.id}/einvoice/fetch`)).body.irn, g.body.irn);

    // an expired token is renewed without the user noticing
    irp.state.expireNextToken = true;
    const authsBefore = irp.state.calls.filter((c) => c.endsWith('/auth')).length;
    assert.equal((await call('POST', `/invoices/${a.id}/einvoice/fetch`)).status, 200);
    assert.equal(irp.state.calls.filter((c) => c.endsWith('/auth')).length, authsBefore + 1);

    // the IRP's own errors come back word for word and are kept in the history
    if (b.status === 'draft') await call('POST', `/invoices/${b.id}/issue`);
    irp.state.failNext = { code: '2172', message: 'Buyer Pin code is not valid for the state' };
    const rej = await call('POST', `/invoices/${b.id}/einvoice/generate`);
    assert.equal(rej.status, 400); assert.match(rej.body.error, /Buyer Pin code .* \(2172\)/);
    assert.ok((await call('GET', `/invoices/${b.id}/einvoice`)).body.history.some((h: any) => h.event === 'rejected'));
    // bulk: the rest still go through
    const bulk = (await call('POST', '/einvoice/generate', { ids: [b.id, a.id] })).body;
    assert.deepEqual(bulk.done.map((x: any) => x.invoice_id), [b.id]);
    assert.match(bulk.failed[0].error, /already has an IRN/);

    // cancel on the IRP within 24 hours
    assert.equal((await call('POST', `/invoices/${b.id}/einvoice/cancel`, { reason: '2', remark: '' })).status, 400);
    const cn = await call('POST', `/invoices/${b.id}/einvoice/cancel`, { reason: '2', remark: 'Wrong rate' });
    assert.equal(cn.body.ok, true, JSON.stringify(cn.body));
    assert.ok(irp.state.calls.includes('POST /eicore/v1.03/Invoice/Cancel'));
    assert.equal((await call('GET', `/invoices/${b.id}/einvoice`)).body.einv_status, 'cancelled');

    // network trouble is reported as such
    config.einvoice.baseUrl = 'http://127.0.0.1:1'; resetIrpSession();
    const down = await call('POST', '/einvoice/connection/test');
    assert.equal(down.status, 503); assert.match(down.body.error, /Could not reach/);
    config.einvoice.baseUrl = irp.url;

    // GSTIN lookup fills in the client's details
    const gl = (await call('GET', '/gstin/27AAACG2222C1ZC')).body;
    assert.equal(gl.legal_name, 'GLOBEX RETAIL PRIVATE LIMITED'); assert.equal(gl.state_code, '27'); assert.equal(gl.pincode, '400051'); assert.equal(gl.city, 'Mumbai');
    assert.match(gl.address, /C-66, G Block, Bandra Kurla Complex, Mumbai/);
    assert.match((await call('GET', '/gstin/27AAACG2222C1ZX')).body.error, /check digit|valid/i);

    // auto-register when an invoice is issued
    await call('PUT', '/settings', { einvoice_auto_on_issue: 'yes' });
    const run = (await call('POST', '/invoices/run', { period_start: '2027-05-01', period_end: '2027-05-31', client_id: ctx.client.id })).body;
    const nd = (await db.q(`SELECT id FROM invoices WHERE client_id = $1 AND status = 'draft' ORDER BY id DESC LIMIT 1`, [ctx.client.id]))[0] ?? (Array.isArray(run) ? run[0] : null);
    assert.ok(nd, 'a draft to issue');
    {
      const iss = (await call('POST', `/invoices/${nd.id}/issue`)).body;
      assert.equal(iss.status, 'issued');
      assert.equal(iss.einvoice?.ok, true, JSON.stringify(iss.einvoice));
      assert.equal((await call('GET', `/invoices/${nd.id}/einvoice`)).body.einv_status, 'registered');
    }
    await call('PUT', '/settings', { einvoice_auto_on_issue: 'no' });
    // back to the default; without credentials the API method can't be chosen
    await call('PUT', '/settings', { einvoice_method: 'portal' });
    Object.assign(config.einvoice, saved);
    const refused = await call('PUT', '/settings', { einvoice_method: 'api' });
    assert.equal(refused.status, 400); assert.match(refused.body.error, /not set up/);
  } finally {
    Object.assign(config.einvoice, saved); resetIrpSession();
    await irp.stop();
  }
});

test('contractor KYC documents: upload, checks, encryption, onboarding ticks, PAN, access control and log', async () => {
  const pid = ctx.pl.person_id;
  const { verhoeffOk } = await import('../src/lib/kyc.js');
  // build a valid Aadhaar-format test number (Verhoeff check digit)
  let aadhaar = '';
  for (let d = 0; d < 10 && !aadhaar; d++) if (verhoeffOk(`23456789012${d}`)) aadhaar = `23456789012${d}`;
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fe0dd4a2b70000000049454e44ae426082', 'hex');
  const up = (fields: Record<string, string>, name: string, data: Buffer, t = token) => {
    const m = multipart(fields, [{ name, data }]);
    return app.inject({ method: 'POST', url: `/persons/${pid}/kyc`, payload: m.payload, headers: { ...H(t), ...m.headers } });
  };
  await call('PATCH', `/placements/${ctx.pl.id}`, { onboarding: { id_proof: false, pan: false } });
  await db.q('UPDATE persons SET pan = NULL WHERE id = $1', [pid]);

  // recruiters can't see or add identity documents
  assert.equal((await call('GET', `/persons/${pid}/kyc`, undefined, recruiterToken)).status, 403);
  assert.equal((await up({ kind: 'pan' }, 'pan.pdf', pdf, recruiterToken)).statusCode, 403);
  // wrong file type, bad numbers
  assert.match((await up({ kind: 'aadhaar' }, 'aadhaar.exe', Buffer.from('MZ\x90\x00binary'))).json().error, /PDF or a photo/);
  assert.match((await up({ kind: 'aadhaar', number: '1234 5678 9012' }, 'a.pdf', pdf)).json().error, /not a valid Aadhaar/);
  assert.match((await up({ kind: 'pan', number: 'ABC123' }, 'p.pdf', pdf)).json().error, /ABCDE1234F/);
  assert.match((await up({ kind: 'nonsense' }, 'p.pdf', pdf)).json().error, /type of document/);

  // Aadhaar: number kept encrypted, shown masked; ID proof ticked on the placement
  const a = await up({ kind: 'aadhaar', number: aadhaar.replace(/(\d{4})(?=\d)/g, '$1 '), title: 'Aadhaar (front and back)' }, 'My Aadhaar.pdf', pdf);
  assert.equal(a.statusCode, 200, a.body);
  assert.equal(a.json().doc_number_masked, `XXXX XXXX ${aadhaar.slice(-4)}`);
  assert.equal(JSON.stringify(a.json()).includes(aadhaar), false);
  const row = (await db.q('SELECT * FROM person_kyc_documents WHERE id = $1', [a.json().id]))[0];
  assert.equal(row.doc_number_enc.includes(aadhaar), false);
  assert.equal(row.storage_path.includes('Aadhaar'), false); // no personal details in the stored file name
  const fs = await import('node:fs/promises'); const path = await import('node:path');
  const raw = await fs.readFile(path.join(process.env.STORAGE_DIR ?? '/tmp/rax-test-store', row.storage_path)).catch(async () => fs.readFile(path.join((await import('../src/config.js')).config.storageDir, row.storage_path)));
  assert.notEqual(raw.subarray(0, 5).toString(), '%PDF-'); // encrypted at rest
  assert.equal((await call('GET', '/placements?status=active')).body.find((p: any) => p.id === ctx.pl.id)?.onboarding.id_proof, true);

  // PAN: fills the profile PAN used for TDS, ticks PAN
  const p = await up({ kind: 'pan', number: 'abcpk1234q' }, 'pan.png', png);
  assert.equal(p.json().doc_number_masked, 'ABCPK1234Q');
  assert.equal((await db.q('SELECT pan FROM persons WHERE id = $1', [pid]))[0].pan, 'ABCPK1234Q');
  const pl = (await call('GET', '/placements?status=active')).body.find((x: any) => x.id === ctx.pl.id);
  assert.equal(pl.onboarding.pan, true); assert.equal(pl.kyc_docs, 2);
  // a different PAN is flagged, not overwritten
  const p2 = await up({ kind: 'pan', number: 'ZZZPK9999Z' }, 'pan2.pdf', pdf);
  assert.match(p2.json().note, /differs/);
  assert.equal((await db.q('SELECT pan FROM persons WHERE id = $1', [pid]))[0].pan, 'ABCPK1234Q');
  // education certificate, any number of them
  const e = await up({ kind: 'education', title: 'B.Tech degree' }, 'degree.pdf', pdf);
  assert.equal(e.statusCode, 200);

  // list: summary of what's on file; no secrets in the listing
  const list = (await call('GET', `/persons/${pid}/kyc`)).body;
  assert.equal(list.documents.length, 4);
  assert.deepEqual([list.summary.id_proof, list.summary.address_proof, list.summary.pan, list.summary.education], [true, true, true, true]);
  assert.equal(JSON.stringify(list).includes('storage_path'), false); assert.equal(JSON.stringify(list).includes('doc_number_enc'), false);

  // view/download gives back the original file; full number on request; all logged
  const file = await app.inject({ method: 'GET', url: `/persons/${pid}/kyc/${a.json().id}/file?download=1`, headers: H() });
  assert.equal(file.statusCode, 200); assert.equal(file.headers['content-type'], 'application/pdf'); assert.ok(file.rawPayload.equals(pdf));
  assert.match(String(file.headers['content-disposition']), /attachment; filename="My Aadhaar.pdf"/);
  assert.equal((await call('GET', `/persons/${pid}/kyc/${a.json().id}/number`)).body.number, aadhaar);
  // verify, edit, delete
  assert.ok((await call('PATCH', `/persons/${pid}/kyc/${e.json().id}`, { verified: true })).body.verified_at);
  assert.match((await call('PATCH', `/persons/${pid}/kyc/${a.json().id}`, { number: '999' })).body.error, /12 digits/);
  assert.equal((await call('DELETE', `/persons/${pid}/kyc/${p2.json().id}`)).body.ok, true);
  const log = (await call('GET', `/persons/${pid}/kyc-log`)).body.map((x: any) => x.action);
  for (const act of ['upload', 'download', 'reveal_number', 'verify', 'delete']) assert.ok(log.includes(act), act);
  // another person's document can't be reached through this person
  assert.equal((await call('GET', `/persons/${pid + 99999}/kyc/${a.json().id}/file`)).status, 404);
});

test('offer letters: defaults, preview without a number, OFFER/<code>/BLR/<FY>/<n> per client, Word + PDF, revise, bulk, status', async () => {
  // a client with its own code and starting number
  const cl = (await call('POST', '/clients', { name: 'Offerco', code: 'OFC', offer_start_seq: 41, state_code: '29' })).body;
  assert.equal(cl.offer_start_seq, 41, JSON.stringify(cl));
  const nocode = (await call('POST', '/clients', { name: 'No Code Ltd', state_code: '29' })).body;
  assert.equal((await call('PATCH', `/clients/${cl.id}`, { offer_start_seq: 0 })).status, 400);
  const req = (await call('POST', '/requirements', { client_id: cl.id, title: 'Senior DevOps Engineer', jd_text: 'DevOps: AWS, Kubernetes. 6-10 years.', bill_rate: 220000, rate_unit: 'month',
    work_mode: 'hybrid', locations: [{ city: 'Bengaluru' }], start_date: '2027-01-04', duration_months: 9 })).body;
  const mk = async (name: string, email: string, pay: number | null, r = req) => {
    const p = (await call('POST', '/persons', { full_name: name, email })).body;
    const s = (await call('POST', '/submissions', { requirement_id: r.id, person_id: p.id })).body;
    await call('PATCH', `/submissions/${s.id}`, { stage: 'selected', ...(pay ? { offered_pay: pay, pay_unit: 'month' } : {}) });
    return s;
  };
  const s1 = await mk('Kavya Menon', 'kavya.m@test.in', 165000);
  const s2 = await mk('Rohan Das', 'rohan.d@test.in', 160000);
  const s3 = await mk('Low Margin', 'low.m@test.in', 215000);

  // defaults from the candidate, requirement and client; the number shown is only provisional
  const d = (await call('GET', `/submissions/${s1.id}/offer-defaults`)).body;
  assert.equal(d.fields.full_name, 'Kavya Menon'); assert.equal(d.fields.first_name, 'Kavya');
  assert.equal(d.fields.designation, 'Senior DevOps Engineer'); assert.equal(d.fields.client_name, 'Offerco');
  assert.equal(d.fields.work_location, 'Hybrid – Bengaluru'); assert.equal(d.fields.term_months, 9);
  assert.equal(d.fields.joining_date, '2027-01-04'); assert.equal(d.fields.monthly_fee, 165000);
  const fy = (await import('../src/lib/accounting.js')).financialYear(new Date()).slice(2);
  assert.equal(d.next_ref, `OFFER/OFC/BLR/${fy}/41`);
  const fields = { ...d.fields, salutation: 'Ms.' };

  // checks
  assert.match((await call('POST', '/offers', { submission_id: s1.id, fields: { ...fields, salutation: '' } })).body.error, /Mr\., Ms\./);
  assert.match((await call('POST', '/offers', { submission_id: s1.id, fields: { ...fields, monthly_fee: 0 } })).body.error, /monthly consulting fee/);
  // a preview takes no number
  const pv = await app.inject({ method: 'POST', url: '/offers/preview', payload: { submission_id: s1.id, fields, format: 'docx' }, headers: H() });
  assert.equal(pv.statusCode, 200); assert.match(String(pv.headers['content-type']), /wordprocessingml/);
  const JSZip = (await import('jszip')).default;
  const pvText = (await (await JSZip.loadAsync(pv.rawPayload)).file('word/document.xml')!.async('string'));
  assert.match(pvText, new RegExp(`OFFER/OFC/BLR/${fy}/41 \\(draft\\)`));
  // joining date: tentative by default for a candidate; "actual" drops the word Tentative
  assert.equal(d.fields.joining_type, 'tentative');
  const plain = (x: string) => x.replace(/<[^>]+>/g, '');
  assert.match(plain(pvText), /Tentative Joining Date/);
  const pvA = await app.inject({ method: 'POST', url: '/offers/preview', payload: { submission_id: s1.id, fields: { ...fields, joining_type: 'actual' }, format: 'docx' }, headers: H() });
  const aText = plain(await (await JSZip.loadAsync(pvA.rawPayload)).file('word/document.xml')!.async('string'));
  assert.doesNotMatch(aText, /Tentative/); assert.match(aText, /Joining Date/); assert.match(aText, /4 January 2027/);

  // issue: number 41, candidate moves to Offered, letter fully filled in
  const o1 = (await call('POST', '/offers', { submission_id: s1.id, fields })).body;
  assert.equal(o1.ref_no, `OFFER/OFC/BLR/${fy}/41`, JSON.stringify(o1)); assert.deepEqual(o1.unknown_placeholders, []);
  assert.equal((await db.q('SELECT stage FROM submissions WHERE id = $1', [s1.id]))[0].stage, 'offered');
  const docx = await app.inject({ method: 'GET', url: `/offers/${o1.id}/docx`, headers: H() });
  assert.equal(docx.statusCode, 200); assert.match(String(docx.headers['content-disposition']), /Offer Letter OFFER-OFC-BLR-.*-41 Kavya Menon\.docx/);
  const z = await JSZip.loadAsync(docx.rawPayload);
  const text = (await z.file('word/document.xml')!.async('string')).replace(/<[^>]+>/g, '');
  for (const want of ['Ms. Kavya Menon', 'Dear Kavya,', 'Senior DevOps Engineer', 'Offerco (initial deployment)', 'Hybrid – Bengaluru', '9 months, extendable', '4 January 2027', 'INR 1,65,000 per month', 'one (1) month’s notice', `OFFER/OFC/BLR/${fy}/41`])
    assert.ok(text.includes(want), want);
  assert.equal(/\[[^\]]+\]/.test(text), false, 'no placeholders left');
  assert.ok((await z.file('word/footer1.xml')!.async('string')).includes(`OFFER/OFC/BLR/${fy}/41`));
  assert.match(await z.file('[Content_Types].xml')!.async('string'), /wordprocessingml\.document\.main/); // a document, not a template
  const pdf = await app.inject({ method: 'GET', url: `/offers/${o1.id}/pdf`, headers: H() });
  if (pdf.statusCode === 200) assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-'); else assert.equal(pdf.statusCode, 501); // LibreOffice may be missing

  // one live offer per candidate; revise keeps the number
  assert.match((await call('POST', '/offers', { submission_id: s1.id, fields })).body.error, /already has OFFER\/OFC.* for 4 January 2027 to 3 October 2027/);
  const rv = (await call('PUT', `/offers/${o1.id}`, { fields: { ...fields, monthly_fee: 170000 } })).body;
  assert.equal(rv.ref_no, o1.ref_no); assert.ok(rv.revised_at);
  assert.equal(Number((await db.q('SELECT offered_pay FROM submissions WHERE id = $1', [s1.id]))[0].offered_pay), 170000);

  // bulk: the next numbers follow; a margin below the minimum is refused for a recruiter, the rest go through
  const d2 = (await call('GET', `/submissions/${s2.id}/offer-defaults`)).body;
  const d3 = (await call('GET', `/submissions/${s3.id}/offer-defaults`)).body;
  const bulk = (await call('POST', '/offers/bulk', { items: [{ submission_id: s2.id, fields: { ...d2.fields, salutation: 'Mr.' } }, { submission_id: s3.id, fields: { ...d3.fields, salutation: 'Mx.' } }] }, recruiterToken)).body;
  assert.deepEqual(bulk.done.map((x: any) => x.ref_no), [`OFFER/OFC/BLR/${fy}/42`]);
  assert.match(bulk.failed[0].error, /Margin .* below/);
  assert.equal((await db.q('SELECT stage FROM submissions WHERE id = $1', [s3.id]))[0].stage, 'selected'); // nothing changed for the refused one

  // status: declined drops the candidate; reissuing is possible after that
  assert.equal((await call('POST', `/offers/${o1.id}/status`, { status: 'declined', note: 'Took another offer' })).body.status, 'declined');
  assert.equal((await db.q('SELECT stage FROM submissions WHERE id = $1', [s1.id]))[0].stage, 'dropped');
  assert.match((await call('PUT', `/offers/${o1.id}`, { fields })).body.error, /only an issued letter/);
  const list = (await call('GET', `/offers?requirement_id=${req.id}`)).body;
  assert.equal(list.length, 2); assert.equal(Number(list.find((x: any) => x.id === o1.id).monthly_fee), 170000);

  // a client without a code can't number letters
  const req2 = (await call('POST', '/requirements', { client_id: nocode.id, title: 'Analyst', jd_text: 'Analyst', bill_rate: 100000, rate_unit: 'month' })).body;
  const s4 = await mk('No Code Person', 'nc.p@test.in', 70000, req2);
  const d4 = (await call('GET', `/submissions/${s4.id}/offer-defaults`)).body;
  assert.equal(d4.next_ref, null); assert.match(d4.warnings[0], /no client code/);
  assert.match((await call('POST', '/offers', { submission_id: s4.id, fields: { ...d4.fields, salutation: 'Mr.', joining_date: '2027-02-01' } })).body.error, /no client code/);
  assert.equal((await db.q('SELECT stage FROM submissions WHERE id = $1', [s4.id]))[0].stage, 'selected'); // put back
  // finance can't issue
  assert.equal((await call('GET', `/offers`, undefined, await (async () => (await call('POST', '/auth/login', { email: 'finance@rax.local', password: 'x' })).body.token ?? 'bad')())).status >= 400, true);
});

test('interview outcome: record on done, move the candidate, correct the status (undo), reminders come back, history', async () => {
  const p = (await call('POST', '/persons', { full_name: 'Outcome Person', email: 'outcome.p@test.in' })).body;
  const s = (await call('POST', '/submissions', { requirement_id: ctx.req.id, person_id: p.id })).body;
  await call('PATCH', `/submissions/${s.id}`, { stage: 'client_interview' });
  const start = new Date(Date.now() + 3 * 86400e3);
  const iv = (await call('POST', '/interviews', { submission_id: s.id, round: 'Final', start_at: start.toISOString(), duration_minutes: 30 })).body;
  const stage = async () => (await db.q('SELECT stage FROM submissions WHERE id = $1', [s.id]))[0].stage;
  const pendingJobs = async () => (await call('GET', '/jobs')).body.filter((j: any) => j.dedupe_key?.startsWith(`interview:${iv.id}:`) && j.status === 'pending').length;
  assert.ok((await pendingJobs()) > 0);

  // checks
  assert.match((await call('POST', `/interviews/${iv.id}/result`, { status: 'done' })).body.error, /Unknown status/);
  assert.match((await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'great' })).body.error, /pass, fail or hold/);
  assert.match((await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'pass', rating: 9 })).body.error, /1 to 5/);

  // done with a pass: candidate selected, reminders stop, who/when recorded
  const r1 = (await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'pass', rating: 4, feedback: 'Strong on Kubernetes', stage: 'selected' })).body;
  assert.equal(r1.status, 'completed'); assert.equal(r1.outcome, 'pass'); assert.equal(r1.rating, 4); assert.ok(r1.outcome_by);
  assert.equal(await stage(), 'selected'); assert.equal(r1.stage_before, 'client_interview');
  assert.equal(await pendingJobs(), 0);
  const listed = (await call('GET', '/interviews')).body.find((x: any) => x.id === iv.id);
  assert.equal(listed.submission_stage, 'selected'); assert.ok(listed.outcome_by_name);

  // corrected to a fail: candidate dropped, but "before" is still where they started
  const r2 = (await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'fail', rating: 2, feedback: 'Weak on design', stage: 'dropped' })).body;
  assert.equal(await stage(), 'dropped'); assert.equal(r2.stage_before, 'client_interview');

  // marked done by mistake: back to scheduled -> outcome cleared, candidate back where they were, reminders again
  const r3 = (await call('POST', `/interviews/${iv.id}/result`, { status: 'scheduled' })).body;
  assert.equal(r3.status, 'scheduled'); assert.equal(r3.outcome, null); assert.equal(r3.rating, null);
  assert.equal(r3.feedback, 'Weak on design'); // notes are kept
  assert.equal(await stage(), 'client_interview'); assert.match(r3.stage_note, /moved back to client_interview/);
  assert.ok((await pendingJobs()) > 0);

  // no-show, then corrected to done with "on hold" and the stage kept
  await call('POST', `/interviews/${iv.id}/result`, { status: 'no_show' });
  assert.equal(await pendingJobs(), 0);
  const r4 = (await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'hold', stage: 'keep' })).body;
  assert.equal(r4.outcome, 'hold'); assert.equal(await stage(), 'client_interview'); assert.equal(r4.stage_set, null);

  // a candidate moved on since isn't pulled back
  await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'pass', stage: 'selected' });
  await db.q(`UPDATE submissions SET stage = 'shortlisted' WHERE id = $1`, [s.id]);
  const r5 = (await call('POST', `/interviews/${iv.id}/result`, { status: 'cancelled' })).body;
  assert.equal(await stage(), 'shortlisted'); assert.match(r5.stage_note, /changed since/);

  // the old PATCH (pipeline pop-up) still works and is undoable
  await db.q(`UPDATE submissions SET stage = 'client_interview' WHERE id = $1`, [s.id]);
  await call('PATCH', `/interviews/${iv.id}`, { outcome: 'pass' });
  assert.equal(await stage(), 'selected');
  await call('POST', `/interviews/${iv.id}/result`, { status: 'confirmed' });
  assert.equal(await stage(), 'client_interview');

  // an offered candidate isn't moved by an interview result
  await db.q(`UPDATE submissions SET stage = 'offered' WHERE id = $1`, [s.id]);
  assert.match((await call('POST', `/interviews/${iv.id}/result`, { status: 'completed', outcome: 'fail', stage: 'dropped' })).body.error, /already offered/);

  const h = (await call('GET', `/interviews/${iv.id}/history`)).body;
  assert.ok(h.length >= 6); assert.ok(h.every((x: any) => x.user_name));
});

test('contracts: edit rate cards and contractor rates from a month (earlier months keep the old rate); offer letters to contractors; profile shows contracts and offers', async () => {
  const cl = (await call('POST', '/clients', { name: 'Rateco', code: 'RTC', offer_start_seq: 7, state_code: '29', gstin: '29AABCR1234A1Z1', billing_address: 'MG Road', billing_city: 'Bengaluru', billing_pincode: '560001' })).body;
  const person = (await call('POST', '/persons', { full_name: 'Sanjay Kulkarni', email: 'sanjay.k@test.in' })).body;
  const k = (await call('POST', '/contracts', { client_id: cl.id, name: 'Rateco SOW', billing_model: 'monthly', po_number: 'PO-R1', start_date: '2027-03-01', end_date: '2028-02-29',
    contractors: { add: [{ person_id: person.id, role_title: 'Data Engineer', start_date: '2027-03-01', bill_rate: 200000, pay_rate: 150000, rate_unit: 'month' }] } })).body;
  assert.equal(k.contractors.added, 1, JSON.stringify(k)); assert.equal(k.contractors.added_ids.length, 1);
  const plId = k.contractors.added_ids[0];

  // rate cards: edit and delete
  const rc = (await call('POST', '/rate-cards', { contract_id: k.id, role: 'Data Engineer', exp_band: '5-8 yrs', bill_rate: 200000, unit: 'month' })).body;
  assert.equal(Number((await call('PATCH', `/rate-cards/${rc.id}`, { bill_rate: 210000, exp_band: '6-9 yrs' })).body.bill_rate), 210000);
  assert.equal((await call('PATCH', `/rate-cards/${rc.id}`, { bill_rate: 0 })).status, 400);
  assert.equal((await call('DELETE', `/rate-cards/${rc.id}`)).body.ok, true);

  // March and April approved
  for (const m of ['2027-03', '2027-04']) {
    const t = (await call('POST', '/timesheets/add', { placement_id: plId, period: m })).body;
    await call('POST', `/timesheets/${t.id}/admin-approve`, { days_worked: t.billable_days, billable_days: t.billable_days });
  }
  // a recruiter-level margin below the minimum is refused; checks on the values
  assert.match((await call('PATCH', `/contracts/${k.id}`, { contractors: { update: [{ id: plId, pay_rate: 0 }] } })).body.error, /Pay rate must be more than 0/);
  assert.match((await call('PATCH', `/contracts/${k.id}`, { contractors: { update: [{ id: plId, bill_rate: 230000, rates_from: 'April' }] } })).body.error, /month the new rates apply/);
  // new rates from April
  const up = (await call('PATCH', `/contracts/${k.id}`, { contractors: { update: [{ id: plId, bill_rate: 230000, pay_rate: 165000, rates_from: '2027-04', role_title: 'Senior Data Engineer', end_date: '2027-12-31' }] } })).body;
  assert.equal(up.contractors.updated, 1, JSON.stringify(up));
  const pl = (await db.q('SELECT * FROM placements WHERE id = $1', [plId]))[0];
  assert.equal(Number(pl.bill_rate), 230000); assert.equal(pl.role_title, 'Senior Data Engineer');
  // invoices: March at the old rate, April at the new one
  await call('POST', '/invoices/run', { period_start: '2027-03-01', period_end: '2027-04-30', client_id: cl.id });
  const lines = await db.q(`SELECT ts.period_start, l.rate FROM invoice_lines l JOIN timesheets ts ON ts.id = l.timesheet_id WHERE ts.placement_id = $1 AND l.kind = 'base' ORDER BY ts.period_start`, [plId]);
  assert.deepEqual(lines.map((l: any) => Number(l.rate)), [200000, 230000]);
  // and payouts likewise
  await call('POST', '/payouts/run', { period_start: '2027-03-01', period_end: '2027-04-30' });
  const pays = await db.q(`SELECT ts.period_start, po.gross FROM payouts po JOIN timesheets ts ON ts.payout_id = po.id WHERE ts.placement_id = $1 ORDER BY ts.period_start`, [plId]);
  assert.deepEqual(pays.map((p: any) => Number(p.gross)), [150000, 165000]);
  // an earlier change after a later one is refused; a change for drafted months says to re-run them
  assert.match((await call('PATCH', `/contracts/${k.id}`, { contractors: { update: [{ id: plId, bill_rate: 240000, rates_from: '2027-03' }] } })).body.error, /already recorded/);
  const again = (await call('PATCH', `/contracts/${k.id}`, { contractors: { update: [{ id: plId, bill_rate: 235000, rates_from: '2027-04' }] } })).body;
  assert.match(again.rate_notes[0], /draft invoice.*delete and run them again/);
  assert.equal((await db.q('SELECT count(*)::int AS n FROM placement_rate_changes WHERE placement_id = $1', [plId]))[0].n, 1); // same month: updated, not doubled

  // offer letter to the contractor, from the contract
  const d = (await call('GET', `/placements/${plId}/offer-defaults`)).body;
  assert.equal(d.fields.joining_type, 'actual'); // the contractor's joining date is on the contract
  assert.equal(d.kind, 'placement'); assert.equal(d.fields.designation, 'Senior Data Engineer'); assert.equal(d.fields.joining_date, '2027-03-01');
  assert.equal(d.fields.monthly_fee, 165000); assert.equal(d.fields.term_months, 10); assert.equal(d.fields.work_location, 'Onsite – Bengaluru');
  const fy = (await import('../src/lib/accounting.js')).financialYear(new Date()).slice(2);
  assert.equal(d.next_ref, `OFFER/RTC/BLR/${fy}/7`);
  const o = (await call('POST', '/offers', { placement_id: plId, fields: { ...d.fields, salutation: 'Mr.', monthly_fee: 160000 } })).body;
  assert.equal(o.ref_no, `OFFER/RTC/BLR/${fy}/7`, JSON.stringify(o)); assert.equal(o.placement_id, plId);
  assert.match(o.note, /pay rate on the contract is ₹1,65,000/);
  assert.equal(d.fields.term_start, '2027-03-01'); assert.equal(d.fields.term_end, '2027-12-31');
  assert.match((await call('POST', '/offers', { placement_id: plId, fields: { ...d.fields, salutation: 'Mr.' } })).body.error, /already has OFFER\/RTC.* for 1 March 2027 to 31 December 2027\. Renew from 1 January 2028/);
  assert.equal((await call('GET', `/placements/${plId}/offer-defaults`)).body.existing[0].ref_no, o.ref_no);
  // bulk by contractor
  const bulk = (await call('POST', '/offers/bulk', { items: [{ placement_id: plId, fields: { ...d.fields, salutation: 'Mr.' } }] })).body;
  assert.match(bulk.failed[0].error, /already has/);

  // client page: each contractor's offer; profile: contracts with rate history, and offer letters
  const cd = (await call('GET', `/clients/${cl.id}`)).body;
  assert.equal(cd.placements[0].offer.ref_no, o.ref_no); assert.equal(cd.placements[0].rate_changes, 1);
  const prof = (await call('GET', `/persons/${person.id}`)).body;
  assert.equal(prof.placements[0].contract_name, 'Rateco SOW'); assert.equal(prof.placements[0].po_number, 'PO-R1');
  assert.equal(Number(prof.placements[0].rate_changes[0].old_bill_rate), 200000);
  assert.equal(prof.offers[0].ref_no, o.ref_no); assert.equal(prof.offers[0].contract_name, 'Rateco SOW');
  assert.equal(prof.offers[0].term_start, '2027-03-01'); assert.equal(prof.offers[0].term_end, '2027-12-31');

  // renewal: the joining date stays; the new term carries on the day after the last one ends
  const d2 = (await call('GET', `/placements/${plId}/offer-defaults`)).body;
  const rn = d2.renewal;
  assert.equal(rn.renewal, true); assert.equal(rn.renewal_of, o.id); assert.equal(rn.joining_date, '2027-03-01'); assert.equal(rn.salutation, 'Mr.');
  assert.equal(rn.term_start, '2028-01-01'); assert.equal(rn.term_months, 12); assert.equal(rn.term_end, '2028-12-31');
  assert.ok(d2.warnings.some((w: string) => /client contract ends on/.test(w)), JSON.stringify(d2.warnings));
  const JSZip = (await import('jszip')).default;
  const plain = (x: string) => x.replace(/<[^>]+>/g, '');
  const pv = await app.inject({ method: 'POST', url: '/offers/preview', payload: { placement_id: plId, fields: rn, format: 'docx' }, headers: H() });
  const txt = plain(await (await JSZip.loadAsync(pv.rawPayload)).file('word/document.xml')!.async('string'));
  for (const re of [/Renewal of Consulting Engagement/, /Renewed Term/, /12 months \(1 January 2028 to 31 December 2028\)/, /renewed term of 12 months/, /Joining Date1 March 2027/, /continued association/])
    assert.match(txt, re);
  assert.doesNotMatch(txt, /Tentative|Initial Term|position of/);
  // the first letter (actual joining date) gives its dates too
  const pv1 = await app.inject({ method: 'GET', url: `/offers/${o.id}/docx`, headers: H() });
  assert.match(plain(await (await JSZip.loadAsync(pv1.rawPayload)).file('word/document.xml')!.async('string')), /10 months \(1 March 2027 to 31 December 2027\), extendable/);
  assert.match((await call('POST', '/offers', { placement_id: plId, fields: { ...rn, term_start: '2027-11-01' } })).body.error, /already has .*Renew from 1 January 2028/);
  const r = (await call('POST', '/offers', { placement_id: plId, fields: rn })).body;
  assert.equal(r.ref_no, `OFFER/RTC/BLR/${fy}/8`, JSON.stringify(r)); assert.equal(r.renewal_of, o.id);
  assert.equal(String(r.term_start).slice(0, 10) <= '2028-01-01', true);
  const d3 = (await call('GET', `/placements/${plId}/offer-defaults`)).body;
  assert.equal(d3.renewal.term_start, '2029-01-01'); assert.equal(d3.renewal.renewal_of, r.id); // the next renewal follows the latest

  // dashboard: a term and a client contract ending within a month
  await db.q(`UPDATE offer_letters SET term_end = CURRENT_DATE + 10 WHERE id = $1`, [r.id]);
  await db.q(`UPDATE contracts SET end_date = CURRENT_DATE + 20 WHERE id = $1`, [k.id]);
  const dash = (await call('GET', '/dashboard')).body;
  const te = dash.terms_ending.filter((t: any) => t.person_id === person.id);
  assert.equal(te.length, 1); assert.equal(te[0].id, r.id); assert.equal(te[0].joining_date, '2027-03-01'); assert.equal(te[0].term_start, '2028-01-01'); assert.equal(Number(te[0].days_left), 10);
  const ce = dash.contracts_ending.find((x: any) => x.id === k.id);
  assert.ok(ce, JSON.stringify(dash.contracts_ending)); assert.equal(Number(ce.days_left), 20);
  assert.equal(ce.contractors[0].joining_date, '2027-03-01'); assert.ok(ce.contractors[0].term_end);
});
