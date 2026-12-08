/**
 * Bulk folder import: chunked upload session, background processing, file- and text-level dedupe,
 * newest-resume-wins merging, OCR of scans, folder tags, duplicate finder, merge, facets.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { Document, Packer, Paragraph } from 'docx';

const DB = 'rax_test_bulk';
process.env.DATABASE_URL = `postgres://rax:rax@localhost:5432/${DB}`;
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rax-bulk-'));
process.env.NODE_ENV = 'test';
process.env.WORKER_ENABLED = 'false';

const fixtures = path.join(import.meta.dirname, 'fixtures');
const fx = (n: string) => fs.readFileSync(path.join(fixtures, n));
let app: any; let token = ''; let db: typeof import('../src/db/index.js');
const H = () => ({ authorization: `Bearer ${token}` });
const call = async (method: string, url: string, payload?: any) => { const r = await app.inject({ method, url, payload, headers: H() }); return { status: r.statusCode, body: r.json() }; };

function multipart(meta: any[], files: { name: string; data: Buffer }[]) {
  const boundary = '----bulk' + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(meta)}\r\n`)];
  for (const f of files) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), f.data, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, ...H() } };
}
const docx = async (text: string) => Packer.toBuffer(new Document({ sections: [{ children: text.split('\n').map((l) => new Paragraph(l)) }] }));
async function waitDone(id: number) {
  for (let i = 0; i < 300; i++) {
    const j = (await call('GET', `/imports/${id}`)).body;
    if (j.status === 'done') return j;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('import did not finish');
}

before(async () => {
  const admin = new pg.Client({ connectionString: 'postgres://rax:rax@localhost:5432/postgres' });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  db = await import('../src/db/index.js');
  await (await import('../src/db/seed.js')).seed(false);
  app = await (await import('../src/app.js')).buildApp();
  token = (await call('POST', '/auth/login', { email: 'admin@rax.local', password: 'admin123' })).body.token;
});
after(async () => { await app?.close(); await db?.pool.end(); });

const ctx: Record<string, any> = {};

test('folder upload: chunks, background parse, duplicate files and same-text duplicates, newest resume wins', async () => {
  const ananyaOld = fx('resume_ananya.txt').toString();
  const ananyaNew = ananyaOld.replace('Senior Consultant | Infosys Limited | Bengaluru (Hybrid)\nMar 2021 - Present', 'Lead Consultant | Oracle Corporation | Bengaluru (Remote)\nApr 2025 - Present\n- Leads Oracle Fusion SCM delivery\nSenior Consultant | Infosys Limited | Bengaluru (Hybrid)\nMar 2021 - Mar 2025');
  const priya = fx('resume_priya.txt').toString();
  const session = (await call('POST', '/imports/upload-session', { folder_name: 'Archive', total_files: 7 })).body;
  assert.equal(session.status, 'uploading');

  // chunk 1: newer Ananya first, then Priya as TXT
  const c1 = multipart(
    [{ path: 'Archive/Oracle/2025/Ananya Rao CV.txt', lastModified: Date.parse('2025-06-01') }, { path: 'Archive/Data/priya.txt', lastModified: Date.parse('2024-01-01') }],
    [{ name: 'Ananya Rao CV.txt', data: Buffer.from(ananyaNew) }, { name: 'priya.txt', data: Buffer.from(priya) }]);
  assert.equal((await app.inject({ method: 'POST', url: `/imports/${session.id}/files`, ...c1 })).json().staged, 2);
  // chunk 2: older Ananya, Priya again as DOCX (same words), a scanned PDF and an exact copy of it
  const scan = fs.readFileSync(path.join(fixtures, 'binary', 'arjun_scanned.pdf'));
  const c2 = multipart(
    [{ path: 'Archive/Oracle/2023/ananya_old.txt', lastModified: Date.parse('2023-02-01') }, { path: 'Archive/Data/priya.docx', lastModified: Date.parse('2024-01-02') },
      { path: 'Archive/Security/arjun scan.pdf', lastModified: Date.parse('2024-05-01') }, { path: 'Archive/Security/copy of arjun scan.pdf', lastModified: Date.parse('2024-05-02') }],
    [{ name: 'ananya_old.txt', data: Buffer.from(ananyaOld) }, { name: 'priya.docx', data: await docx(priya) }, { name: 'arjun scan.pdf', data: scan }, { name: 'copy of arjun scan.pdf', data: scan }]);
  const r2 = (await app.inject({ method: 'POST', url: `/imports/${session.id}/files`, ...c2 })).json();
  assert.deepEqual([r2.staged, r2.duplicates], [3, 1]);
  const c3 = multipart([{ path: 'Archive/AEP/rahul.txt', lastModified: Date.parse('2024-03-01') }], [{ name: 'rahul.txt', data: fx('resume_rahul.txt') }]);
  await app.inject({ method: 'POST', url: `/imports/${session.id}/files`, ...c3 });
  await call('POST', `/imports/${session.id}/complete`, {});
  const done = await waitDone(session.id);
  const c = done.counts;
  assert.equal(c.found, 7);
  assert.equal(c.duplicate, 2, JSON.stringify(c));      // exact copy of the scan + Priya DOCX (same text as TXT)
  assert.equal(c.created, 4, JSON.stringify(c));        // Ananya, Priya, Arjun, Rahul
  assert.equal(c.merged, 1, JSON.stringify(c));         // Ananya's older resume merged into her profile
  assert.equal(c.failed, 0);

  const people = (await call('POST', '/search', { text: 'Ananya' })).body.results;
  assert.equal(people.length, 1);
  const ananya = (await call('GET', `/persons/${people[0].id}`)).body;
  assert.equal(ananya.person.current_org, 'Oracle Corporation', 'the newer resume wins even though the older one was processed later');
  assert.equal(ananya.person.role_family, 'Lead');
  assert.ok(ananya.person.tags.includes('folder:Oracle') && ananya.person.tags.includes('folder:2025'));
  assert.equal(ananya.documents.length, 2);
  assert.equal(ananya.person.consent_status, 'given');
  const arjun = (await call('POST', '/search', { skills: ['Splunk'] })).body.results[0];
  assert.equal(arjun.name, 'Arjun Nair', 'scanned PDF was read with OCR');
  ctx.rahul = (await call('POST', '/search', { text: 'Rahul' })).body.results[0].id;
});

test('duplicate finder and merge', async () => {
  const dupe = (await call('POST', '/persons', { full_name: 'Rahul Menon', city: 'Hyderabad', email: 'rahul.m.personal@example.com', headline: 'AEP consultant' })).body;
  const pairs = (await call('GET', '/persons/duplicates')).body;
  const pair = pairs.find((p: any) => [p.a.id, p.b.id].includes(dupe.id));
  assert.ok(pair, 'same name + same city flagged');
  assert.match(pair.reasons, /same name and city/);
  const m = (await call('POST', `/persons/${dupe.id}/merge-into/${ctx.rahul}`, {})).body;
  assert.equal(m.ok, true);
  const after = (await call('GET', `/persons/${ctx.rahul}`)).body.person;
  assert.equal(after.email, 'rahul.menon@example.com', 'the profile with the resume keeps its contact details');
  assert.equal((await call('GET', '/persons/duplicates')).body.filter((p: any) => [p.a.id, p.b.id].includes(ctx.rahul)).length, 0);
});

test('facets, folder-tag filter, role family filter, sort by experience', async () => {
  const r = (await call('POST', '/search', { facets: true })).body;
  assert.equal(r.total, 4);
  assert.ok(r.facets.practice.some((f: any) => f.value === 'Oracle Fusion' && f.n === 1));
  assert.ok(r.facets.folder.some((f: any) => f.value === 'folder:Security'));
  const sec = (await call('POST', '/search', { tags: ['folder:Security'] })).body.results;
  assert.deepEqual(sec.map((x: any) => x.name), ['Arjun Nair']);
  const exp = (await call('POST', '/search', { sort: 'experience' })).body.results.map((x: any) => x.name);
  assert.equal(exp[0], 'Rahul Menon');
  const leads = (await call('POST', '/search', { roleFamilies: ['Lead'] })).body.results.map((x: any) => x.name);
  assert.deepEqual(leads, ['Ananya Rao']);
});

test('retry failed and cancel', async () => {
  const s = (await call('POST', '/imports/upload-session', { folder_name: 'Broken' })).body;
  const bad = multipart([{ path: 'Broken/notes.xyz' }], [{ name: 'notes.xyz', data: Buffer.from('zz') }]);
  await app.inject({ method: 'POST', url: `/imports/${s.id}/files`, ...bad });
  await call('POST', `/imports/${s.id}/complete`, {});
  const done = await waitDone(s.id);
  assert.equal(done.counts.review, 1, 'unsupported file goes to review, not failed');
  const c = (await call('POST', '/imports/upload-session', { folder_name: 'Cancelled' })).body;
  assert.equal((await call('POST', `/imports/${c.id}/cancel`, {})).body.status, 'cancelled');
  const rej = multipart([{ path: 'x.txt' }], [{ name: 'x.txt', data: Buffer.from('hello') }]);
  assert.equal((await app.inject({ method: 'POST', url: `/imports/${c.id}/files`, ...rej })).statusCode, 400);
});

test('role-folder archive: repurposed copies join the original in Others; the original builds the profile', async () => {
  const priya = fx('resume_priya.txt').toString().replace('priya.sharma@example.com | 9876501234 | Pune', 'priya.sharma@example.com | 9876501234 | Pune | linkedin.com/in/priya-sharma-de');
  // rewritten for the client JD: no contact details, retitled, an extra JD keyword, the agency's phone in the footer
  const repurpose = (title: string, extra: string) => priya.replace(/^PRIYA SHARMA\nData Engineer\n.*\n/, `Priya Sharma\n${title}\nSUMMARY\nProfile prepared for the client. ${extra}\n`)
    .replace('Senior Data Engineer – Fractal Analytics', `${title} – Fractal Analytics`) + '\nSubmitted by Vermis Technology Labs | hr@vermislabs.com | 080 4000 1234\n';
  const rahulOrig = fx('resume_rahul.txt').toString();
  const rahulRep = rahulOrig.replace(/rahul\.menon@example\.com.*\n/, 'Hyderabad\n').replace('Adobe Experience Platform Architect', 'AEP Solution Architect') + '\nSubmitted by Vermis Technology Labs | hr@vermislabs.com | 080 4000 1234\n';
  const session = (await call('POST', '/imports/upload-session', { folder_name: 'Candidates', total_files: 6 })).body;
  // the repurposed copies arrive first (worst case for ordering)
  const c1 = multipart([
    { path: 'Candidates/01 Azure Data Engineer - Acme/Priya Sharma - Azure DE.txt' }, { path: 'Candidates/02 Data Architect - Beta/Priya S - Data Architect.txt' },
    { path: 'Candidates/01 Azure Data Engineer - Acme/Rahul Menon - AEP.txt' }],
    [{ name: 'Priya Sharma - Azure DE.txt', data: Buffer.from(repurpose('Azure Data Engineer', 'Azure Synapse and Azure Data Factory delivery.')) },
      { name: 'Priya S - Data Architect.txt', data: Buffer.from(repurpose('Data Architect', 'Designs lakehouse data models.')) },
      { name: 'Rahul Menon - AEP.txt', data: Buffer.from(rahulRep) }]);
  await app.inject({ method: 'POST', url: `/imports/${session.id}/files`, ...c1 });
  const c2 = multipart([
    { path: 'Candidates/01 Azure Data Engineer - Acme/Others/priya_cv_2024.txt' }, { path: 'Candidates/02 Data Architect - Beta/Others/priya_cv_2024.txt' },
    { path: 'Candidates/01 Azure Data Engineer - Acme/Others/Rahul_Menon_resume.txt' }],
    [{ name: 'priya_cv_2024.txt', data: Buffer.from(priya) }, { name: 'priya_cv_2024.txt', data: Buffer.from(priya) }, { name: 'Rahul_Menon_resume.txt', data: Buffer.from(rahulOrig) }]);
  await app.inject({ method: 'POST', url: `/imports/${session.id}/files`, ...c2 });
  await call('POST', `/imports/${session.id}/complete`, {});
  await waitDone(session.id);
  await call('POST', '/tasks/dedupe_scan?wait=1', { importJobId: session.id });

  const docs = await db.q(`SELECT filename, variant, role_name, person_id FROM documents WHERE import_job_id = $1 ORDER BY id`, [session.id]);
  assert.deepEqual(docs.map((d) => d.variant), ['repurposed', 'repurposed', 'repurposed', 'original', 'original', 'original']);
  assert.equal(docs[0].role_name, 'Azure Data Engineer - Acme');
  const priyaIds = new Set(docs.filter((d) => /priya/i.test(d.filename)).map((d) => d.person_id));
  assert.equal(priyaIds.size, 1, `all four Priya files on one profile: ${JSON.stringify(docs)}`);
  const rahulIds = new Set(docs.filter((d) => /rahul/i.test(d.filename)).map((d) => d.person_id));
  assert.equal(rahulIds.size, 1);
  assert.ok(![...rahulIds].some((id) => priyaIds.has(id)), 'the agency phone/email on repurposed copies does not glue different candidates together');

  const p = (await call('GET', `/persons/${[...priyaIds][0]}`)).body;
  assert.equal(p.person.email, 'priya.sharma@example.com', 'contact details come from the original in Others');
  assert.match(p.person.linkedin_url, /priya-sharma-de/);
  assert.equal(p.person.current_designation, 'Senior Data Engineer', 'job titles come from the original, not the retitled copy');
  assert.equal(p.person.profile_basis, 'original');
  assert.ok(!p.person.alt_emails.includes('hr@vermislabs.com'));
  assert.ok(p.person.tags.includes('selected-for:Azure Data Engineer - Acme') && p.person.tags.includes('selected-for:Data Architect - Beta'));
  const synapse = p.skills.find((s: any) => s.skill === 'Azure Synapse');
  assert.ok(synapse && synapse.source === 'repurposed' && synapse.months === 0, 'JD keywords from a repurposed copy are kept but claim no experience');
  assert.equal(p.employment.find((e: any) => /Fractal/.test(e.employer)).title, 'Senior Data Engineer');
  const prof = (await call('GET', `/persons/${p.person.id}/profile`)).body;
  assert.equal(prof.submitted_roles.length, 2);
  assert.ok(prof.submitted_roles.every((r: any) => r.documents.every((d: any) => d.id)), 'every file links to a stored copy');
  assert.ok(prof.tech_roles.includes('Azure Data Engineer') || prof.tech_roles.length > 0);
  const r = (await call('GET', `/persons/${[...rahulIds][0]}`)).body.person;
  assert.equal(r.email, 'rahul.menon@example.com');
  assert.equal(r.headline, 'Adobe Experience Platform Architect', 'headline from the original, not the retitled copy');
  assert.notEqual((await db.one('SELECT quality FROM persons WHERE id = $1', [r.id]))!.quality, 'junk');
});

test('role folders: profiles imported before this change are linked by the one-time relink', async () => {
  const a = await db.insert('persons', { full_name: 'Kavitha Raman', email: 'kavitha.r@example.com', phone: '9845098450', status: 'candidate', current_designation: 'Java Developer' });
  const b = await db.insert('persons', { full_name: 'Kavitha Raman', status: 'candidate', current_designation: 'Senior Java Engineer' });
  for (const [pid, sp, fn] of [[a.id, 'Old/03 Java Developer - Gamma/Others/', 'Kavitha_CV.docx'], [b.id, 'Old/03 Java Developer - Gamma/', 'Kavitha Raman - Java.docx']] as const) {
    await db.insert('documents', { person_id: pid, filename: fn, storage_path: '', sha256: `k${pid}`, source: 'upload', source_path: sp, status: 'processed', doc_class: 'resume' });
  }
  for (const id of [a.id, b.id]) await db.insert('employment_entries', { person_id: id, employer: 'Mphasis', title: id === a.id ? 'Java Developer' : 'Senior Java Engineer', start_date: '2019-04-01' });
  const r = (await call('POST', '/tasks/folders_relink?wait=1', {})).body.result;
  assert.ok(r.documents >= 2 && r.linked >= 1, JSON.stringify(r));
  assert.equal((await db.q('SELECT id FROM persons WHERE id = ANY($1)', [[a.id, b.id]])).length, 1);
  const kept = (await call('GET', `/persons/${a.id}`)).body.person;
  assert.equal(kept.current_designation, 'Java Developer', 'the original wins');
  assert.ok(kept.tags.includes('selected-for:Java Developer - Gamma'));
});
