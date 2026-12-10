/**
 * Seed: creates the admin user and company settings. With --demo also loads sample
 * clients, contracts, a requirement and the sample resumes in test/fixtures.
 *   npm run seed            -> admin only
 *   npm run seed -- --demo  -> admin + demo data
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, one, insert } from './index.js';
import { migrate } from './migrate.js';
import { hashPassword } from '../lib/auth.js';
import { saveSettings } from '../lib/settings.js';
import { ingestFile } from '../lib/ingest.js';
import { parseJD } from '../lib/parser.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function seed(demo = false) {
  await migrate();
  const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@rax.local';
  if (!(await one('SELECT 1 FROM users WHERE email = $1', [adminEmail]))) {
    await insert('users', { email: adminEmail, name: 'Admin', role: 'admin', password_hash: await hashPassword(process.env.ADMIN_PASSWORD ?? 'admin123') });
    console.log(`admin user: ${adminEmail}`);
  }
  if (!demo) return;

  const users: Record<string, number> = {};
  for (const [email, name, role] of [['am@rax.local', 'Kavya (Account Manager)', 'account_manager'], ['recruiter@rax.local', 'Sanjay (Recruiter)', 'recruiter'], ['hr@rax.local', 'Deepa (HR Ops)', 'hr_ops'], ['finance@rax.local', 'Vikram (Finance)', 'finance']]) {
    const u = (await one('SELECT id FROM users WHERE email = $1', [email])) ?? (await insert('users', { email, name, role, password_hash: await hashPassword('demo123') }));
    users[role] = u.id;
  }
  await saveSettings({ company_name: 'Demo Staffing Pvt Ltd', company_gstin: '29AAACD1234E1Z5', company_state_code: '29', company_address: '100 Feet Road, Indiranagar, Bengaluru 560038', company_legal_name: 'Demo Staffing Private Limited', company_city: 'Bengaluru', company_pincode: '560038' });

  if (await one('SELECT 1 FROM clients LIMIT 1')) return console.log('demo data already present');
  const acme = await insert('clients', { name: 'Acme Manufacturing', legal_name: 'Acme Manufacturing Ltd', gstin: '29AAACA1111B1ZM', state_code: '29', billing_address: 'ITPL Main Road, Whitefield, Bengaluru 560066', billing_city: 'Bengaluru', billing_pincode: '560066', payment_terms_days: 45, account_manager_id: users.account_manager, stage: 'active' });
  const globex = await insert('clients', { name: 'Globex Retail', legal_name: 'Globex Retail Pvt Ltd', gstin: '27AAACG2222C1ZC', state_code: '27', billing_address: 'G Block, Bandra Kurla Complex, Mumbai 400051', billing_city: 'Mumbai', billing_pincode: '400051', payment_terms_days: 30, account_manager_id: users.account_manager, stage: 'active' });
  const acmeHm = await insert('contacts', { client_id: acme.id, name: 'Ravi Kulkarni', email: 'ravi.k@acme.example', phone: '+919811111111', role: 'hiring' });
  await insert('contacts', { client_id: acme.id, name: 'Acme Accounts Payable', email: 'ap@acme.example', role: 'finance' });
  const globexHm = await insert('contacts', { client_id: globex.id, name: 'Neha Shah', email: 'neha.s@globex.example', phone: '+919822222222', role: 'hiring' });
  await insert('contacts', { client_id: globex.id, name: 'Neha Shah (approver)', email: 'neha.s@globex.example', role: 'approver' });
  const acmeContract = await insert('contracts', { client_id: acme.id, name: 'Acme MSA 2026 – monthly', billing_model: 'monthly', po_number: 'PO-ACME-7781', start_date: '2026-01-01', end_date: '2027-12-31', payout_policy: 'fixed_date' });
  const globexContract = await insert('contracts', { client_id: globex.id, name: 'Globex SOW – hourly', billing_model: 'hourly', po_number: 'GLX-2026-14', start_date: '2026-04-01', payout_policy: 'pay_when_paid' });
  await insert('rate_cards', { contract_id: acmeContract.id, role: 'Oracle Fusion SCM Consultant', exp_band: '7-12 yrs', bill_rate: 300000, unit: 'month' });
  await insert('rate_cards', { contract_id: globexContract.id, role: 'AEP Architect', exp_band: '10+ yrs', bill_rate: 2600, unit: 'hour' });

  const jd1 = `Oracle Fusion SCM Lead Consultant\nMust have: Oracle Fusion SCM (Inventory, Order Management), Oracle Integration Cloud (OIC), BI Publisher, FBDI. 7-12 years of experience.\nHybrid from Bengaluru or Hyderabad.\nNice to have: OTBI, PL/SQL, Agile.`;
  const p1 = parseJD(jd1);
  await insert('requirements', { client_id: acme.id, contact_id: acmeHm.id, contract_id: acmeContract.id, title: 'Oracle Fusion SCM Lead Consultant', jd_text: jd1, positions: 2, ...p1, bill_rate: 300000, rate_unit: 'month', priority: 'high', status: 'open', recruiter_id: users.recruiter, start_date: '2027-01-04', duration_months: 12 });
  const jd2 = `AEP / AJO Architect\nMust have: Adobe Experience Platform, Adobe Journey Optimizer, Real-Time CDP, XDM. 10-15 years. Remote, India.\nGood to have: Adobe Analytics, Adobe Target.`;
  const p2 = parseJD(jd2);
  await insert('requirements', { client_id: globex.id, contact_id: globexHm.id, contract_id: globexContract.id, title: 'AEP / AJO Architect', jd_text: jd2, positions: 1, ...p2, work_mode: 'remote', bill_rate: 2600, rate_unit: 'hour', priority: 'critical', status: 'open', recruiter_id: users.recruiter });

  const dir = path.resolve(here, '../../test/fixtures');
  const people: Record<string, number> = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('resume_'))) {
    const r = await ingestFile(fs.readFileSync(path.join(dir, f)), f, { source: 'upload', sourceLabel: 'demo', ownerId: users.recruiter, sendConsent: false });
    people[f.replace(/^resume_|\.txt$/g, '')] = r.personId!;
    console.log(`ingested ${f}: ${r.status}`);
  }

  // A realistic slice of activity: pipelines, an interview, and one contractor billed for two months
  const { addToRequirement } = await import('../lib/ingest.js');
  const { createInterview } = await import('../lib/interviews.js');
  const { createPlacement, ensureTimesheet, submitTimesheet, decideTimesheet } = await import('../lib/hr.js');
  const { runInvoices, recordPayment, runPayouts } = await import('../lib/accounting.js');
  const { q } = await import('./index.js');
  const reqs = await q('SELECT id, title FROM requirements ORDER BY id');
  for (const p of Object.values(people)) await addToRequirement(reqs[0].id, p, users.recruiter);
  await addToRequirement(reqs[1].id, people.rahul, users.recruiter);
  await q(`UPDATE submissions SET stage = 'shortlisted', offered_pay = 240000, pay_unit = 'month', margin_pct = 20 WHERE requirement_id = $1 AND person_id = $2`, [reqs[0].id, people.ananya]);
  const rahulSub = (await q(`UPDATE submissions SET stage = 'submitted', submitted_at = now(), offered_pay = 2100, pay_unit = 'hour', margin_pct = 19.2 WHERE requirement_id = $1 AND person_id = $2 RETURNING id`, [reqs[1].id, people.rahul]))[0];
  await q(`UPDATE persons SET whatsapp_opt_in = true, consent_status = 'given', consent_at = now()`);
  const tomorrow = new Date(Date.now() + 864e5); tomorrow.setUTCHours(5, 30, 0, 0);
  await createInterview({ submission_id: rahulSub.id, round: 'L1 – Globex architecture panel', start_at: tomorrow, end_at: new Date(tomorrow.getTime() + 3600e3), mode: 'video', link: 'https://meet.example.com/globex-aep', panel: 'Neha Shah, CTO office' });

  const secJd = 'Cloud Security Engineer\nMust have: Cloud Security, IAM, SIEM, Splunk. 5-10 years. Work from office, Bengaluru.';
  const secReq = await insert('requirements', { client_id: acme.id, contact_id: acmeHm.id, contract_id: acmeContract.id, title: 'Cloud Security Engineer', jd_text: secJd, positions: 1, ...parseJD(secJd), work_mode: 'onsite', bill_rate: 210000, rate_unit: 'month', priority: 'medium', status: 'open', recruiter_id: users.recruiter });
  await addToRequirement(secReq.id, people.arjun, users.recruiter);
  const sub = (await q(`UPDATE submissions SET stage = 'selected', offered_pay = 165000, pay_unit = 'month', margin_pct = 21.4 WHERE requirement_id = $1 AND person_id = $2 RETURNING id`, [secReq.id, people.arjun]))[0];
  const approver = await insert('contacts', { client_id: acme.id, name: 'Suresh Rao (approver)', email: 'suresh.r@acme.example', role: 'approver' });
  const pl = await createPlacement({ submission_id: sub.id, start_date: '2026-10-01', end_date: '2027-03-31', approver_contact_id: approver.id, pay_rate: 165000, bill_rate: 210000, rate_unit: 'month', tds_pct: 10 });
  for (const [month, days] of [['2026-10-15', 21], ['2026-11-15', 19]] as const) {
    const ts = await ensureTimesheet(pl.id, new Date(month + 'T00:00:00Z'));
    await submitTimesheet(ts.id, { days_worked: days });
    await decideTimesheet(ts.id, true, 'Suresh Rao (approver)');
  }
  const [oct] = await runInvoices('2026-10-01', '2026-10-31', acme.id, new Date('2026-11-03T00:00:00Z'));
  await q(`UPDATE invoices SET status = 'issued' WHERE id = $1`, [oct.id]);
  await recordPayment(oct.id, Number(oct.total) - Math.round(Number(oct.subtotal) * 0.02), Math.round(Number(oct.subtotal) * 0.02), '2026-11-28', 'UTR 2611281234');
  const [nov] = await runInvoices('2026-11-01', '2026-11-30', acme.id, new Date('2026-12-02T00:00:00Z'));
  await q(`UPDATE invoices SET status = 'issued' WHERE id = $1`, [nov.id]);
  await runPayouts('2026-10-01', '2026-11-30');
  await q(`UPDATE payouts SET status = 'paid', paid_on = '2026-11-07', reference = 'UTR 2611070001' WHERE id = (SELECT min(id) FROM payouts)`);
  await q(`UPDATE jobs SET status = 'done' WHERE type = 'consent_request'`);
  console.log('demo data loaded. Logins: admin@rax.local / admin123; am@, recruiter@, hr@, finance@rax.local / demo123');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  seed(process.argv.includes('--demo')).then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
}
