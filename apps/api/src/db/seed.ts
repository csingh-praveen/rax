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
  await saveSettings({ company_name: 'Demo Staffing Pvt Ltd', company_gstin: '29AAACD1234E1Z5', company_state_code: '29', company_address: 'Indiranagar, Bengaluru 560038' });

  if (await one('SELECT 1 FROM clients LIMIT 1')) return console.log('demo data already present');
  const acme = await insert('clients', { name: 'Acme Manufacturing', legal_name: 'Acme Manufacturing Ltd', gstin: '29AAACA1111B1Z2', state_code: '29', billing_address: 'Whitefield, Bengaluru', payment_terms_days: 45, account_manager_id: users.account_manager, stage: 'active' });
  const globex = await insert('clients', { name: 'Globex Retail', legal_name: 'Globex Retail Pvt Ltd', gstin: '27AAACG2222C1Z9', state_code: '27', billing_address: 'BKC, Mumbai', payment_terms_days: 30, account_manager_id: users.account_manager, stage: 'active' });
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
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('resume_'))) {
    const r = await ingestFile(fs.readFileSync(path.join(dir, f)), f, { source: 'upload', sourceLabel: 'demo', ownerId: users.recruiter, sendConsent: false });
    console.log(`ingested ${f}: ${r.status}`);
  }
  console.log('demo data loaded. Logins: admin@rax.local / admin123; am@, recruiter@, hr@, finance@rax.local / demo123');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  seed(process.argv.includes('--demo')).then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
}
