/**
 * Technical-role navigator, duplicate detection + merge, LinkedIn-style profiles.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const DB = 'rax_test_talent';
process.env.DATABASE_URL = `postgres://rax:rax@localhost:5432/${DB}`;
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rax-talent-'));
process.env.NODE_ENV = 'test';
process.env.WORKER_ENABLED = 'false';
delete process.env.ANTHROPIC_API_KEY;

let app: any; let token = ''; let db: typeof import('../src/db/index.js');
const H = () => ({ authorization: `Bearer ${token}` });
const call = async (method: string, url: string, payload?: any) => { const r = await app.inject({ method, url, payload, headers: H() }); return { status: r.statusCode, body: r.json() }; };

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

/** Insert a person with jobs [employer, title, start, end|null] and skills [name, months]. */
async function person(p: any, jobs: [string, string, string, string | null][], skills: [string, number][]) {
  const row = await db.insert('persons', { status: 'candidate', ...p });
  for (const [employer, title, s, e] of jobs) await db.insert('employment_entries', { person_id: row.id, employer, title, start_date: s, end_date: e });
  for (const [skill, months] of skills) await db.q('INSERT INTO person_skills (person_id, skill, months) VALUES ($1,$2,$3)', [row.id, skill, months]);
  const { refreshTags } = await import('../src/lib/ingest.js');
  await refreshTags(row.id);
  return (await db.one('SELECT * FROM persons WHERE id = $1', [row.id]))!;
}
const ctx: Record<string, any> = {};

test('roles: profiles land under the technical roles recruiters search by', async () => {
  const java = await person({ full_name: 'Kiran Rao', current_designation: 'Senior Software Engineer', current_org: 'Infosys', total_exp_months: 96 },
    [['Infosys', 'Senior Software Engineer', '2019-01-01', null], ['TCS', 'Software Engineer', '2016-06-01', '2018-12-31']], [['Java', 96], ['Spring Boot', 60], ['Microservices', 48], ['Python', 0]]);
  assert.deepEqual(java.tech_roles, ['Java Developer']);
  const azure = await person({ full_name: 'Meera Iyer', current_designation: 'Data Engineer', total_exp_months: 70 },
    [['Fractal', 'Data Engineer', '2021-01-01', null]], [['Azure Data Factory', 40], ['Databricks', 40], ['PySpark', 40], ['SQL', 70]]);
  assert.equal(azure.tech_roles[0], 'Azure Data Engineer');
  const aws = await person({ full_name: 'Arjun Das', current_designation: 'AWS DevOps Engineer', total_exp_months: 80 },
    [['Wipro', 'AWS DevOps Engineer', '2020-01-01', null]], [['AWS', 70], ['Terraform', 50], ['Kubernetes', 40], ['Jenkins', 40]]);
  assert.equal(aws.tech_roles[0], 'AWS DevOps Engineer');
  const ai = await person({ full_name: 'Sunita Menon', current_designation: 'Principal AI Architect', total_exp_months: 180 },
    [['Accenture', 'Principal AI Architect', '2022-01-01', null]], [['Generative AI', 30], ['Large Language Models', 30], ['Python', 150], ['Azure', 60]]);
  assert.equal(ai.tech_roles[0], 'AI Architect');
  const fico = await person({ full_name: 'Vikas Gupta', current_designation: 'SAP FICO Technical Consultant', total_exp_months: 110 },
    [['Deloitte', 'SAP FICO Technical Consultant', '2018-01-01', null]], [['SAP FICO', 100], ['SAP ABAP', 100]]);
  assert.equal(fico.tech_roles[0], 'SAP FICO Technical Consultant');
  assert.ok(!fico.tech_roles.includes('SAP FICO Functional Consultant'), 'ABAP keeps the functional role out');

  const tree = (await call('GET', '/roles/tree')).body;
  const role = (n: string) => tree.categories.flatMap((c: any) => c.roles).find((r: any) => r.name === n);
  assert.equal(role('Java Developer').count, 1);
  assert.equal(role('SAP FICO Technical Consultant').count, 1);
  const people = (await call('POST', '/roles/people', { role: 'Azure Data Engineer' })).body;
  assert.equal(people.total, 1);
  assert.equal(people.results[0].name, 'Meera Iyer');
  assert.ok(people.results[0].profile_headline);

  // a custom role, then a manual override
  await call('PUT', '/roles/custom', { roles: [{ name: 'Kafka Streaming Engineer', category: 'Data Engineering', title_keywords: ['kafka'], skills: [['Apache Kafka']] }] });
  const { reclassifyAll } = await import('../src/lib/roles.js');
  await reclassifyAll();
  assert.ok((await call('GET', '/roles/tree')).body.categories.find((c: any) => c.category === 'Data Engineering').roles.some((r: any) => r.name === 'Kafka Streaming Engineer'));
  const set = (await call('PUT', `/persons/${java.id}/roles`, { roles: ['Java Full Stack Developer'] })).body;
  assert.deepEqual(set.tech_roles, ['Java Full Stack Developer']);
  await reclassifyAll();
  assert.deepEqual((await db.one('SELECT tech_roles FROM persons WHERE id = $1', [java.id]))!.tech_roles, ['Java Full Stack Developer'], 'manual choice survives reclassify');
  ctx.java = java;
});

test('duplicates: three copies of one person cluster, a namesake does not; merge keeps everything', async () => {
  const jobs = (infy: string): [string, string, string, string | null][] => [['Tata Consultancy Services', 'Lead Engineer', '2021-04-01', null], [infy, 'Senior Engineer', '2017-07-01', '2021-03-31']];
  const skills: [string, number][] = [['Java', 100], ['Spring Boot', 70], ['AWS', 30]];
  const r1 = await person({ full_name: 'Rahul Kumar Sharma', email: 'rahul.sharma@gmail.com', phone: '+91 98450 11111', city: 'Pune', resume_date: '2023-01-01', current_org: 'Tata Consultancy Services' }, jobs('Infosys Limited'), skills);
  const r2 = await person({ full_name: 'Rahul K. Sharma', email: 'rahulsharma.work@yahoo.com', phone: '9845011111', city: 'Pune', resume_date: '2025-05-01', summary: 'Java lead with nine years in banking platforms and cloud migration.' }, jobs('Infosys Ltd'), [...skills, ['Kubernetes', 20]]);
  const r3 = await person({ full_name: 'RAHUL SHARMA', email: 'rahulsharma@gmail.com', city: 'Pune', resume_date: '2020-01-01' }, [['Infosys', 'Senior Engineer', '2017-07-01', null]], [['Java', 30]]);
  const namesake = await person({ full_name: 'Rahul Sharma', email: 'rsharma@hcl.com', phone: '9000000000', city: 'Noida', resume_date: '2024-01-01' },
    [['HCL Technologies', 'QA Analyst', '2019-01-01', null], ['Wipro', 'Test Engineer', '2015-01-01', '2018-12-31']], [['Selenium', 60], ['Manual Testing', 90]]);

  const scan = (await call('POST', '/tasks/dedupe_scan?wait=1', {})).body;
  assert.equal(scan.status, 'done');
  const list = (await call('GET', '/duplicates')).body;
  const cluster = list.clusters.find((c: any) => c.members.some((m: any) => m.id === r1.id));
  assert.ok(cluster, JSON.stringify(list));
  assert.deepEqual(cluster.members.map((m: any) => m.id).sort(), [r1.id, r2.id, r3.id].sort());
  assert.ok(!list.clusters.some((c: any) => c.members.some((m: any) => m.id === namesake.id)), 'namesake with a different career is not a duplicate');
  assert.equal(cluster.primary, r2.id, 'newest resume is the suggested keeper');

  const plan = (await call('POST', '/duplicates/plan', { primary: r2.id, ids: [r1.id, r3.id] })).body;
  assert.equal(plan.employment.length, 2, 'Infosys Limited / Infosys Ltd / Infosys collapse into one job');
  assert.ok(plan.alt_emails.includes('rahul.sharma@gmail.com'));
  const merged = (await call('POST', '/duplicates/merge', { primary: r2.id, ids: [r1.id, r3.id], choices: { full_name: r1.id } })).body;
  assert.equal(merged.ok, true, JSON.stringify(merged));
  const p = (await call('GET', `/persons/${r2.id}`)).body;
  assert.equal(p.person.full_name, 'Rahul Kumar Sharma', 'field choice applied');
  assert.equal(p.person.email, 'rahulsharma.work@yahoo.com');
  assert.ok(p.person.alt_emails.includes('rahulsharma@gmail.com'));
  assert.equal(p.employment.length, 2);
  assert.ok(p.skills.some((s: any) => s.skill === 'Kubernetes'));
  assert.equal(p.skills.find((s: any) => s.skill === 'Java').months, 100);
  assert.deepEqual(p.person.merged_from.sort(), [r1.id, r3.id].sort());
  assert.equal((await call('GET', `/persons/${r1.id}`)).status, 404);
  assert.equal((await call('GET', '/duplicates')).body.clusters.filter((c: any) => c.members.some((m: any) => m.id === r2.id)).length, 0);

  // dismiss: a flagged pair marked "not the same person" stays away after a rescan
  const twin = await person({ full_name: 'R. Sharma', email: 'rsharma@hcl.com', city: 'Delhi' }, [], []);
  await call('POST', '/tasks/dedupe_scan?wait=1', {});
  const c2 = (await call('GET', '/duplicates?min=0')).body.clusters.find((c: any) => c.members.some((m: any) => m.id === twin.id));
  assert.ok(c2, 'same email is flagged');
  await call('POST', '/duplicates/dismiss', { ids: [twin.id, namesake.id] });
  await call('POST', '/tasks/dedupe_scan?wait=1', {});
  assert.ok(!(await call('GET', '/duplicates?min=0')).body.clusters.some((c: any) => c.members.some((m: any) => m.id === twin.id)));
  // old endpoint still merges through the new engine
  assert.equal((await call('POST', `/persons/${twin.id}/merge-into/${namesake.id}`)).body.ok, true);
});

test('merge all safe and AI endpoints without a key', async () => {
  const a = await person({ full_name: 'Deepa Nair', email: 'deepa.nair@gmail.com', phone: '9123456789', pan: 'ABCDE1234F' }, [['Cognizant', 'Analyst', '2018-01-01', null]], [['SQL', 50]]);
  const b = await person({ full_name: 'Deepa Nair', email: 'd.e.e.p.a.nair@gmail.com', phone: '+91-9123456789', pan: 'abcde1234f' }, [['Cognizant', 'Analyst', '2018-01-01', null]], [['SQL', 50], ['Power BI', 20]]);
  await call('POST', '/tasks/dedupe_scan?wait=1', {});
  const list = (await call('GET', '/duplicates?filter=safe')).body;
  assert.ok(list.clusters.some((c: any) => c.members.some((m: any) => m.id === a.id)), 'gmail dots, +91 and PAN case are normalised');
  const r = (await call('POST', '/tasks/dedupe_merge_safe?wait=1', {})).body;
  assert.ok(r.result.records_removed >= 1);
  assert.equal(await db.one('SELECT 1 FROM persons WHERE id = ANY($1)', [[a.id, b.id]]).then((x) => !!x), true);
  assert.equal((await db.q('SELECT id FROM persons WHERE id = ANY($1)', [[a.id, b.id]])).length, 1);
  assert.equal((await call('POST', '/tasks/dedupe_ai', {})).status, 400);
  assert.equal((await call('POST', `/persons/${a.id}/profile/ai`, {})).status, 400);
});

test('LinkedIn-style profile: generated headline and About, experience grouped by company, edits stick', async () => {
  const id = ctx.java.id;
  await db.insert('employment_entries', { person_id: id, employer: 'Infosys', title: 'Software Engineer', start_date: '2018-01-01', end_date: '2018-12-31' });
  // put roles back to rules so the profile reflects them
  await call('PUT', `/persons/${id}/roles`, { auto: true });
  const prof = (await call('GET', `/persons/${id}/profile`)).body;
  assert.match(prof.profile_headline, /Senior Software Engineer at Infosys/);
  assert.match(prof.profile_headline, /Java/);
  assert.match(prof.profile_about, /8\+ years/);
  assert.equal(prof.experience[0].company, 'Infosys');
  assert.equal(prof.experience[0].roles.length, 2, 'two roles at Infosys under one company');
  assert.match(prof.experience[0].roles[0].range, /Jan 2019 – Present/);
  const edited = (await call('PATCH', `/persons/${id}/profile`, { headline: 'Java Lead | Spring', about: 'Edited.' })).body;
  assert.equal(edited.profile_source, 'edited');
  const { refreshTags } = await import('../src/lib/ingest.js');
  await refreshTags(id);
  assert.equal((await db.one('SELECT profile_headline FROM persons WHERE id = $1', [id]))!.profile_headline, 'Java Lead | Spring');
  const reset = (await call('PATCH', `/persons/${id}/profile`, { reset: true })).body;
  assert.equal(reset.profile_source, 'auto');
});

test('AI paths (stubbed model): pair verdicts, job grouping, role picks, profile text', async () => {
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  config.llm.anthropicKey = 'test-key';
  const reply = (obj: any) => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(obj) }] }), { status: 200 });
  globalThis.fetch = (async (_url: any, init: any) => {
    const prompt: string = JSON.parse(init.body).messages[0].content;
    if (prompt.includes('de-duplicate a recruitment database')) {
      const n = JSON.parse(prompt.slice(prompt.lastIndexOf('\n[') + 1)).length;
      return reply({ results: Array.from({ length: n }, (_, k) => ({ pair: k, verdict: 'different', confidence: 0.9, reason: 'Different careers' })) });
    }
    if (prompt.includes('Group entries that are the same job')) return reply({ groups: [[0, 1], [2]] });
    if (prompt.includes('technical roles from this exact list')) {
      const ids = [...prompt.matchAll(/"id":(\d+)/g)].map((m) => Number(m[1]));
      return reply({ results: ids.map((id) => ({ id, roles: ['Data Analyst', 'Not A Role'], confidence: 0.8 })) });
    }
    if (prompt.includes('LinkedIn-style headline')) return reply({ headline: 'Data Analyst | SQL · Power BI', about: 'Analyst with SQL and Power BI experience.' });
    throw new Error('unexpected prompt');
  }) as any;
  try {
    const x = await person({ full_name: 'Anil Kumar', city: 'Chennai', email: 'anil.k@x.com' }, [['Zoho', 'Developer', '2020-01-01', null]], [['SQL', 10]]);
    const y = await person({ full_name: 'Anil Kumar', city: 'Chennai' }, [['Zoho Corp', 'Developer', '2020-02-01', null]], [['SQL', 10]]);
    await call('POST', '/tasks/dedupe_scan?wait=1', { ai: false });
    const before = (await call('GET', '/duplicates?min=0')).body.clusters.find((c: any) => c.members.some((m: any) => m.id === x.id));
    assert.ok(before, 'same name and city flagged by rules');
    const ai = (await call('POST', '/tasks/dedupe_ai?wait=1', {})).body;
    assert.ok(ai.result.reviewed >= 1);
    const after = (await call('GET', '/duplicates')).body;
    assert.ok(!after.clusters.some((c: any) => c.members.some((m: any) => m.id === x.id)), 'AI "different" hides the pair');
    assert.ok((await call('GET', '/duplicates?filter=ai_different')).body.clusters.some((c: any) => c.members.some((m: any) => m.id === x.id)));

    const p1 = await person({ full_name: 'Job Group', resume_date: '2025-01-01' }, [['TCS', 'Engineer', '2019-01-01', null], ['Tata Consultancy Services', 'Senior Engineer', '2019-02-01', null], ['Wipro', 'Engineer', '2015-01-01', '2018-12-31']], []);
    const p2 = await person({ full_name: 'Job Group' }, [], []);
    const plan = (await call('POST', '/duplicates/plan', { primary: p1.id, ids: [p2.id], ai: true })).body;
    assert.equal(plan.ai_used, true);
    assert.equal(plan.employment.length, 2, 'TCS and Tata Consultancy Services are one job');

    const z = await person({ full_name: 'Unplaced Person', current_designation: 'Analyst' }, [], [['SQL', 0]]);
    assert.deepEqual(z.tech_roles, []);
    const roles = (await call('POST', '/tasks/roles_ai?wait=1', {})).body;
    assert.ok(roles.result.classified >= 1);
    const after2 = (await db.one('SELECT tech_roles, roles_source FROM persons WHERE id = $1', [z.id]))!;
    assert.deepEqual(after2.tech_roles, ['Data Analyst'], 'only names from the list are kept');
    assert.equal(after2.roles_source, 'ai');
    const prof = (await call('POST', `/persons/${z.id}/profile/ai`, {})).body;
    assert.equal(prof.headline, 'Data Analyst | SQL · Power BI');
    assert.equal((await db.one('SELECT profile_source FROM persons WHERE id = $1', [z.id]))!.profile_source, 'ai');
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = ''; }
});

test('quality: job descriptions, templates and blank scans flagged as junk; archive hides them; restore and AI review', async () => {
  const jdText = `Job Description - Senior Java Developer
We are looking for a Senior Java Developer. Key Responsibilities: design services. Requirements: 5+ years Java, Spring Boot.
Qualifications: B.Tech. Interested candidates apply now. Job Location: Pune. CTC offered as per industry. We offer great culture. Equal opportunity employer.`;
  const jd = await person({ full_name: 'Job Description Java', resume_text: jdText }, [], [['Java', 0], ['Spring Boot', 0]]);
  const tpl = await person({ full_name: 'Resume Template', resume_text: 'Name\nEmail\nPhone\nObjective' }, [], []);
  const real = await person({ full_name: 'Neha Kulkarni', email: 'neha.k@gmail.com', phone: '9822012345', resume_text: 'Professional summary. Experience: Infosys 2018-2024 Java developer. Education: B.E. Skills: Java, SQL. '.repeat(5) },
    [['Infosys', 'Developer', '2018-01-01', '2024-01-01'], ['Wipro', 'Engineer', '2016-01-01', '2017-12-31']], [['Java', 70], ['SQL', 60]]);
  const q = async (id: number) => (await db.one('SELECT quality, quality_score, quality_reasons, quality_type FROM persons WHERE id = $1', [id]))!;
  assert.equal((await q(jd.id)).quality, 'junk', JSON.stringify(await q(jd.id)));
  assert.equal((await q(jd.id)).quality_type, 'job_description');
  assert.equal((await q(tpl.id)).quality, 'junk', JSON.stringify(await q(tpl.id)));
  assert.equal((await q(real.id)).quality, 'real', JSON.stringify(await q(real.id)));

  const list = (await call('GET', '/quality?filter=junk')).body;
  assert.ok(list.items.some((x: any) => x.id === jd.id));
  assert.ok(list.stats.junk >= 2);
  // archive all junk -> out of search, roles and the database list
  const done = (await call('POST', '/tasks/quality_archive_junk?wait=1', {})).body;
  assert.ok(done.result.archived >= 2);
  assert.ok(!(await call('POST', '/search', { text: 'Job Description' })).body.results.some((x: any) => x.id === jd.id));
  assert.ok(!(await call('GET', '/persons?limit=200')).body.results.some((x: any) => x.id === jd.id));
  assert.ok((await call('GET', '/persons?archived=true&limit=200')).body.results.some((x: any) => x.id === jd.id));
  // restore = a person vouched for, never re-flagged by rules
  await call('POST', '/quality/restore', { ids: [tpl.id] });
  const { checkQuality } = await import('../src/lib/quality.js');
  await checkQuality();
  assert.equal((await q(tpl.id)).quality, 'verified');
  // permanent erase only for archived records
  assert.equal((await call('POST', '/quality/erase', { ids: [jd.id, real.id] })).body.erased, 1);
  assert.equal((await call('GET', `/persons/${real.id}`)).status, 200);

  // AI review with a stubbed model
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  config.llm.anthropicKey = 'test-key';
  const odd = await person({ full_name: 'Sanjay', resume_text: 'Sanjay Kumar\nSkills: SQL' }, [], [['SQL', 0]]);
  assert.equal((await q(odd.id)).quality, 'suspect', JSON.stringify(await q(odd.id)));
  globalThis.fetch = (async (_u: any, init: any) => {
    const prompt: string = JSON.parse(init.body).messages[0].content;
    const ids = [...prompt.matchAll(/"id":(\d+)/g)].map((m) => Number(m[1]));
    return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ results: ids.map((id) => ({ id, verdict: 'real', type: 'resume', confidence: 0.9, reason: 'A short but genuine CV' })) }) }] }));
  }) as any;
  try {
    const r = (await call('POST', '/tasks/quality_ai?wait=1', {})).body;
    assert.ok(r.result.reviewed >= 1);
    assert.equal((await q(odd.id)).quality, 'real');
    assert.match(JSON.stringify((await q(odd.id)).quality_reasons), /AI: A short but genuine CV/);
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = ''; }
});

test('dedupe re-run on existing profiles can reconsider pairs marked "not the same"', async () => {
  const a = await person({ full_name: 'Farah Khan', email: 'farah.k@gmail.com', city: 'Mumbai' }, [['Accenture', 'Analyst', '2019-01-01', null]], [['SQL', 40]]);
  const b = await person({ full_name: 'Farah Khan', email: 'farah.k@gmail.com', city: 'Mumbai' }, [['Accenture', 'Analyst', '2019-01-01', null]], [['SQL', 40]]);
  await call('POST', '/tasks/dedupe_scan?wait=1', {});
  await call('POST', '/duplicates/dismiss', { ids: [a.id, b.id] });
  await call('POST', '/tasks/dedupe_scan?wait=1', {});
  const has = async () => (await call('GET', '/duplicates?min=0')).body.clusters.some((c: any) => c.members.some((m: any) => m.id === a.id));
  assert.equal(await has(), false);
  await call('POST', '/tasks/dedupe_scan?wait=1', { reconsiderDismissed: true });
  assert.equal(await has(), true);
});

test('LinkedIn: from resume, found by AI web search (only URLs the search returned), suggestions, decisions, credit stop', async () => {
  const { parseResumeHeuristic } = await import('../src/lib/parser.js');
  const pdfExport = 'Contact\nwww.linkedin.com/in/kavya-menon-\n4a1b2c3d (LinkedIn)\nKavya Menon\nData Engineer at Fractal\nExperience\nFractal\nData Engineer\nJan 2021 - Present';
  assert.match(String(parseResumeHeuristic(pdfExport).linkedin_url), /kavya-menon-4a1b2c3d/, 'wrapped URL in a LinkedIn PDF export is joined');

  const withUrl = await person({ full_name: 'Has Link', linkedin_url: 'https://www.linkedin.com/in/has-link', email: 'has@x.com' }, [['Acme', 'Dev', '2020-01-01', null]], [['Java', 30]]);
  assert.equal((await db.one('SELECT linkedin_status FROM persons WHERE id = $1', [withUrl.id]))!.linkedin_status, 'from_resume');

  const mk = async (name: string) => person({ full_name: name, email: `${name.replace(/\W/g, '').toLowerCase()}@x.com`, phone: String(9000000000 + Math.floor(Math.random() * 99999999)), current_org: 'Fractal', current_designation: 'Data Engineer', city: 'Bengaluru' },
    [['Fractal', 'Data Engineer', '2021-01-01', null]], [['Python', 40], ['SQL', 40]]);
  const good = await mk('Good Match'), made = await mk('Invented Link'), mid = await mk('Maybe Match'), broke = await mk('No Credit');
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  config.llm.anthropicKey = 'test-key';
  let calls = 0;
  globalThis.fetch = (async (_u: any, init: any) => {
    calls++;
    const body = JSON.parse(init.body);
    assert.equal(body.tools[0].type, 'web_search_20250305');
    assert.deepEqual(body.tools[0].allowed_domains, ['linkedin.com']);
    const prompt: string = body.messages[0].content;
    const results = [{ type: 'web_search_result', url: 'https://in.linkedin.com/in/good-match-123?trk=x', title: 'Good Match - Data Engineer - Fractal | LinkedIn' }, { type: 'web_search_result', url: 'https://www.linkedin.com/in/maybe-match', title: 'Maybe Match - Analyst' }];
    const say = (o: any) => new Response(JSON.stringify({ content: [{ type: 'server_tool_use', name: 'web_search', input: { query: 'x' } }, { type: 'web_search_tool_result', content: results }, { type: 'text', text: JSON.stringify(o) }] }));
    if (prompt.includes('No Credit')) return new Response(JSON.stringify({ error: { message: 'Your credit balance is too low to access the Anthropic API.' } }), { status: 400 });
    if (prompt.includes('Good Match')) return say({ url: 'https://www.linkedin.com/in/good-match-123', confidence: 0.93, evidence: 'Data Engineer at Fractal, Bengaluru' });
    if (prompt.includes('Invented Link')) return say({ url: 'https://www.linkedin.com/in/invented-link', confidence: 0.99, evidence: 'made up' });
    return say({ url: 'https://www.linkedin.com/in/maybe-match', confidence: 0.6, evidence: 'name matches, title differs' });
  }) as any;
  try {
    const { findLinkedIn, linkedinPass } = await import('../src/lib/linkedin.js');
    assert.equal((await findLinkedIn(withUrl.id)).status, 'from_resume');
    assert.equal(calls, 0, 'no search when the resume already has the link');
    const g = await findLinkedIn(good.id);
    assert.equal(g.status, 'found');
    assert.equal((await db.one('SELECT linkedin_url FROM persons WHERE id = $1', [good.id]))!.linkedin_url, 'https://www.linkedin.com/in/good-match-123');
    assert.equal((await findLinkedIn(made.id)).status, 'not_found', 'a URL that was not in the search results is ignored');
    assert.equal((await findLinkedIn(mid.id)).status, 'suggested');
    assert.equal((await db.one('SELECT linkedin_url FROM persons WHERE id = $1', [mid.id]))!.linkedin_url, null, 'suggestions are not saved until confirmed');
    const list = (await call('GET', '/linkedin?filter=suggested')).body;
    assert.ok(list.items.some((x: any) => x.id === mid.id && x.linkedin_candidates.length === 2));
    await call('POST', `/persons/${mid.id}/linkedin`, { url: 'https://www.linkedin.com/in/maybe-match' });
    assert.equal((await db.one('SELECT linkedin_status, linkedin_url FROM persons WHERE id = $1', [mid.id]))!.linkedin_status, 'confirmed');
    const pass = await linkedinPass({ ids: [broke.id] });
    assert.match(String(pass.stopped), /credit/i, 'runs out of credit -> stops with a clear message');
    assert.equal((await db.one('SELECT linkedin_status FROM persons WHERE id = $1', [broke.id]))!.linkedin_status, null, 'left unchecked so the next pass picks it up');
    const sum = (await call('GET', '/linkedin')).body.summary;
    assert.ok(sum.found >= 1 && sum.confirmed >= 1 && sum.from_resume >= 1);
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = ''; }
});

test('LinkedIn links hidden in existing resume files are found for free; lookups skip anyone who has one', async () => {
  const { Document, Packer, Paragraph, ExternalHyperlink, TextRun } = await import('docx');
  const docx = await Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ children: [new TextRun('Sana Qureshi | '), new ExternalHyperlink({ link: 'https://www.linkedin.com/in/sana-qureshi-7b2/', children: [new TextRun('LinkedIn')] })] }),
    new Paragraph('Experience: Infosys, Data Engineer 2019-2024'),
  ] }] }));
  const { findLinkedInInFile } = await import('../src/lib/extract.js');
  assert.equal(await findLinkedInInFile(docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'cv.docx'), 'https://www.linkedin.com/in/sana-qureshi-7b2');
  // an existing person imported before this change: the link only exists behind the clickable word in the stored file
  const { saveFile } = await import('../src/lib/storage.js');
  const p = await person({ full_name: 'Sana Qureshi', email: 'sana.q@x.com', resume_text: 'Sana Qureshi | LinkedIn\nExperience: Infosys' }, [['Infosys', 'Data Engineer', '2019-01-01', null]], [['SQL', 50]]);
  await db.insert('documents', { person_id: p.id, filename: 'cv.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', storage_path: await saveFile('documents', 'cv.docx', docx), sha256: 'sana', source: 'upload', status: 'processed', doc_class: 'resume' });
  const t = (await call('POST', '/tasks/linkedin_scan_files?wait=1', {})).body;
  assert.ok(t.result.from_files >= 1, JSON.stringify(t));
  const row = (await db.one('SELECT linkedin_url, linkedin_status FROM persons WHERE id = $1', [p.id]))!;
  assert.equal(row.linkedin_url, 'https://www.linkedin.com/in/sana-qureshi-7b2');
  assert.equal(row.linkedin_status, 'from_resume');

  // lists after an import / for the database: with and without a link
  const has = (await call('GET', '/linkedin?filter=has')).body.items.map((x: any) => x.id);
  const missing = (await call('GET', '/linkedin?filter=missing')).body.items.map((x: any) => x.id);
  assert.ok(has.includes(p.id) && !missing.includes(p.id));
  // manual entry
  const m = missing[0];
  assert.equal((await call('POST', `/persons/${m}/linkedin`, { url: 'linkedin.com/in/manual-entry/' })).body.url, 'https://www.linkedin.com/in/manual-entry');
  assert.equal((await call('POST', `/persons/${m}/linkedin`, { url: 'https://example.com/me' })).status, 400);

  // a lookup for selected people never searches (or spends credit) for someone who already has a link
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch;
  let calls = 0;
  config.llm.anthropicKey = 'test-key';
  globalThis.fetch = (async () => { calls++; return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"url":null,"confidence":0}' }] })); }) as any;
  try {
    const r = (await call('POST', '/tasks/linkedin_find?wait=1', { ids: [p.id, m] })).body;
    assert.equal(calls, 0, JSON.stringify(r));
    assert.equal(r.result.total, 0);
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = ''; }
});

test('requirement: LinkedIn / Recruiter / Google X-ray search strings from the JD, editable and AI-improvable', async () => {
  const c = (await call('POST', '/clients', { name: 'Strings Co' })).body;
  const r = (await call('POST', '/requirements', { client_id: c.id, title: 'Senior Azure Data Engineer - Contract', jd_text: 'Azure Data Engineer, 6-10 years. Must: Azure Data Factory, Databricks, PySpark, SQL. Location: Bengaluru. Nice to have: Azure Synapse.' })).body;
  const s = (await call('GET', `/requirements/${r.id}/search-strings`)).body;
  assert.deepEqual(s.inputs.titles.slice(0, 2), ['Azure Data Engineer', 'Data Engineer']);
  const best = s.strings.find((x: any) => x.id === 'precise');
  assert.match(best.text, /^\("Azure Data Engineer" OR "Data Engineer" OR "Big Data Engineer"[^)]*\) AND \("Azure Data Factory" OR ADF\) AND \(Databricks/);
  assert.match(best.text, /"data entry"/); // built-in exclusion for this kind of role
  assert.match(best.text, /NOT \(recruiter OR "talent acquisition"/);
  assert.match(best.url, /^https:\/\/www\.linkedin\.com\/search\/results\/people\/\?keywords=/);
  const g = s.strings.find((x: any) => x.where === 'google');
  assert.match(g.text, /^site:linkedin\.com\/in /);
  assert.doesNotMatch(g.text, / AND /);
  assert.ok(s.strings.some((x: any) => x.where === 'recruiter' && x.field === 'Job titles'));
  // edited inputs
  const e = (await call('POST', `/requirements/${r.id}/search-strings`, { inputs: { titles: ['Big Data Engineer'], skills: [['Databricks']], exclude: [] } })).body;
  assert.equal(e.strings.find((x: any) => x.id === 'precise').text, '"Big Data Engineer" AND Databricks');
  assert.equal((await call('POST', `/requirements/${r.id}/search-strings`, { ai: true })).status, 400, 'AI needs the key');
});

test('names: headings, sentences and archive file names never become candidate names; existing ones are repaired', async () => {
  const { bestName, nameFromFilename, isPlausibleName } = await import('../src/lib/names.js');
  const files: Record<string, string> = {
    '00 JAVA J2EE SolutionsArchitect Kiran Pailkar Mumbai 16yrs.docx': 'Kiran Pailkar', 'Resume2022 Ash V.pdf': 'Ash V',
    '025 Sr Java Developer Dhamodharan J.docx': 'Dhamodharan J', '019 Java Developer Bhumi Gangani.pdf': 'Bhumi Gangani',
    '014 Java Developer Rahul Jain.doc': 'Rahul Jain', 'Naukri_RahulSharma[5y_0m].pdf': 'Rahul Sharma', 'Kiran_Pailkar_CV_updated.docx': 'Kiran Pailkar',
  };
  for (const [f, n] of Object.entries(files)) assert.equal(nameFromFilename(f), n, f);
  for (const junk of ['Career Objective', 'Objectives', 'Years Of Experience', 'Professional Synopsis', 'To The It Industry', 'Model And Agile Methodology.', 'Development.', 'Java Developer', 'Sap Fico Consultant'])
    assert.equal(isPlausibleName(junk), false, junk);
  for (const ok of ['Kiran Pailkar', 'Dhamodharan J', 'R. K. Sharma', 'Mohammed Irfan Khan']) assert.equal(isPlausibleName(ok), true, ok);
  assert.equal(bestName({ text: 'CAREER OBJECTIVE\nTo work in a challenging environment.\nKIRAN PAILKAR\nkiran.pailkar@gmail.com | 9820012345' })!.name, 'Kiran Pailkar');
  assert.equal(bestName({ text: 'PROFESSIONAL SYNOPSIS\n12 years of experience in Java', filename: '025 Sr Java Developer Dhamodharan J.docx' })!.name, 'Dhamodharan J');
  assert.equal(bestName({ text: 'Objectives\nSeeking a role', email: 'bhumi.gangani@gmail.com' })!.name, 'Bhumi Gangani');

  // already-imported people with bad names get repaired from their resume text, file name or email
  const bad = [
    { full_name: 'Career Objective', email: 'kiran.pailkar@gmail.com', resume_text: 'Career Objective\nKiran Pailkar\nkiran.pailkar@gmail.com' },
    { full_name: '025 Sr Java Developer Dhamodharan J', resume_text: 'Professional Synopsis\n12 years of Java' },
    { full_name: 'Years Of Experience', resume_text: 'Years Of Experience: 8\nSkills: Java' },
  ];
  const ids: number[] = [];
  for (const b of bad) ids.push((await db.insert('persons', { ...b, status: 'candidate' })).id);
  await db.insert('documents', { person_id: ids[2], filename: '019 Java Developer Bhumi Gangani.pdf', storage_path: '', sha256: 'bg', source: 'upload', status: 'processed', doc_class: 'resume' });
  const r = (await call('POST', '/tasks/names_fix?wait=1', {})).body.result;
  assert.ok(r.renamed >= 3, JSON.stringify(r));
  const names = (await db.q('SELECT full_name FROM persons WHERE id = ANY($1) ORDER BY id', [ids])).map((x) => x.full_name);
  assert.deepEqual(names, ['Kiran Pailkar', 'Dhamodharan J', 'Bhumi Gangani']);
});

test('requirement work timings from the JD; suggested candidates ranked by match; shortlist from the list', async () => {
  const c = (await call('POST', '/clients', { name: 'Timings Co' })).body;
  const r = (await call('POST', '/requirements', { client_id: c.id, title: 'Java Developer',
    jd_text: 'Java Developer, 5-9 years. Must: Java, Spring Boot, Microservices. Shift timings: 2 PM to 11 PM IST, Monday to Friday. 4 hours overlap with EST team.' })).body;
  assert.equal(r.work_shift, 'uk'); assert.equal(r.work_start, '14:00'); assert.equal(r.work_end, '23:00');
  assert.equal(r.work_timezone, 'IST'); assert.equal(r.work_days, 'Mon-Fri'); assert.match(r.work_timing_notes, /overlap with EST/);
  const e = (await call('PATCH', `/requirements/${r.id}`, { work_shift: 'us', work_start: '18:30', work_end: '03:30', work_timing_notes: '' })).body;
  assert.equal(e.work_shift, 'us'); assert.equal(e.work_timing_notes, null);

  const strong = await person({ full_name: 'Strong Fit', email: 'strong.fit@x.com', phone: '9811111111', total_exp_months: 84, current_designation: 'Java Developer' },
    [['Infosys', 'Java Developer', '2019-01-01', null]], [['Java', 84], ['Spring Boot', 60], ['Microservices', 48]]);
  const partial = await person({ full_name: 'Partial Fit', email: 'partial.fit@x.com', phone: '9822222222', total_exp_months: 30 }, [['TCS', 'Developer', '2023-01-01', null]], [['Java', 30]]);
  await person({ full_name: 'No Fit', email: 'no.fit@x.com', phone: '9833333333', total_exp_months: 60 }, [['Wipro', 'Tester', '2020-01-01', null]], [['Selenium', 60]]);
  const s = (await call('GET', `/requirements/${r.id}/suggestions?min_score=0`)).body;
  const ids = s.results.map((x: any) => x.id);
  assert.ok(ids.indexOf(strong.id) >= 0 && ids.indexOf(strong.id) < ids.indexOf(partial.id), 'best fit first');
  assert.ok(!s.results.some((x: any) => x.name === 'No Fit'), 'people without any of the skills are not suggested');
  assert.ok(s.results[0].match_score >= s.results[s.results.length - 1].match_score);
  await call('POST', '/submissions', { requirement_id: r.id, person_id: strong.id, stage: 'shortlisted' });
  const after = (await call('GET', `/requirements/${r.id}/suggestions?min_score=0`)).body;
  assert.ok(!after.results.some((x: any) => x.id === strong.id), 'shortlisted people leave the suggestions');
  const withPipe = (await call('GET', `/requirements/${r.id}/suggestions?min_score=0&include_pipeline=true`)).body;
  assert.equal(withPipe.results.find((x: any) => x.id === strong.id).pipeline_stage, 'shortlisted');
});

test('the whole resume becomes a profile: roles with responsibilities and projects, projects, skills by category; search shows where keywords are', async () => {
  const { ingestFile } = await import('../src/lib/ingest.js');
  const txt = fs.readFileSync(new URL('./fixtures/resume_kiran_projects.txt', import.meta.url));
  const res = await ingestFile(txt, 'Kiran_Pailkar_Resume.txt', { source: 'upload' } as any, 'text/plain');
  assert.equal(res.status, 'processed', JSON.stringify(res));
  const id = res.personId!;
  const prof = (await call('GET', `/persons/${id}/profile`)).body;
  const rp = prof.resume;
  assert.equal(rp.experience.length, 3);
  assert.equal(rp.skills.find((g: any) => g.category === 'Messaging').items.join(','), 'Kafka,RabbitMQ');
  assert.deepEqual(rp.certifications.length, 2);
  assert.ok(rp.sections.some((s: any) => s.title === 'Achievements'));
  assert.ok(!JSON.stringify(rp).includes('hereby declare'), 'declaration dropped');
  // the current role carries its bullets and both projects with client, environment and responsibilities
  const cap = prof.experience.flatMap((g: any) => g.roles).find((r: any) => /Capgemini/.test(r.employer ?? g(r)));
  function g(r: any) { return r.employer; }
  assert.ok(cap?.details, 'role details attached');
  assert.equal(cap.details.projects.length, 2);
  const hub = cap.details.projects.find((p: any) => p.name === 'Payments Hub');
  assert.equal(hub.client, 'Barclays');
  assert.ok(hub.technologies.includes('Redis'));
  assert.ok(hub.responsibilities.some((l: string) => /Resilience4j/.test(l)));
  assert.ok(cap.details.lines.some((l: string) => /target architecture/.test(l)));
  // existing people without a structured profile are filled in by the backfill
  const old = await db.insert('persons', { full_name: 'Sneha Iyer', status: 'candidate', resume_text: fs.readFileSync(new URL('./fixtures/resume_sneha_projsection.txt', import.meta.url), 'utf8') });
  const b = (await call('POST', '/tasks/resume_profiles?wait=1', {})).body.result;
  assert.ok(b.built >= 1);
  const sp = (await db.one('SELECT resume_profile FROM persons WHERE id = $1', [old.id])).resume_profile;
  assert.deepEqual(sp.projects.map((p: any) => p.name), ['Retail Sales Lakehouse', 'Customer 360']);

  // search: each keyword says where it was found, with a highlighted snippet
  const s = (await call('POST', '/search', { skills: ['Kafka', 'Resilience4j'], skillMode: 'any' })).body;
  const hit = s.results.find((r: any) => r.id === id);
  const kafka = hit.keyword_hits.find((h: any) => h.term === 'Kafka');
  assert.ok(kafka.places.some((p: any) => p.where === 'Skills · Messaging' && /\[\[Kafka\]\]/.test(p.snippet)));
  assert.ok(kafka.places.some((p: any) => /^Project · Core Banking Modernisation/.test(p.where)));
  const r4j = hit.keyword_hits.find((h: any) => h.term === 'Resilience4j');
  assert.match(r4j.places[0].where, /Project · Payments Hub/);
  assert.ok(hit.highlight.includes('Kafka'));
  // the Contractor database keyword box locates the word too
  const t = (await call('GET', '/persons?text=Barclays')).body;
  assert.match(t.results.find((r: any) => r.id === id).keyword_hits[0].places[0].where, /Payments Hub/);
});

test('resume structure: "Project #1" blocks inside a role, labels inside projects, mixed headings', async () => {
  const { structureResume } = await import('../src/lib/resumeProfile.js');
  const p = structureResume(fs.readFileSync(new URL('./fixtures/resume_ravi_mixed.txt', import.meta.url), 'utf8'), 'Ravi Kumar');
  assert.equal(p.experience.length, 2);
  const [del, acc] = p.experience;
  assert.equal(del.employer, 'Deloitte Consulting India Pvt Ltd'); assert.equal(del.title, 'Senior Consultant'); assert.equal(del.end, null);
  assert.deepEqual(del.projects.map((x) => [x.name, x.client]), [['S/4HANA Greenfield Implementation', 'Tata Steel'], ['Rollout Support', 'Unilever']]);
  assert.deepEqual(del.projects[0].technologies, ['SAP S/4HANA 1909', 'ABAP', 'Fiori']);
  assert.deepEqual(del.projects[0].other, [{ label: 'Achievements', value: 'Go-live with zero P1 defects.' }]);
  assert.deepEqual(acc.lines, ['SAP FICO support for 3 European clients.']); assert.equal(acc.projects.length, 0);
  assert.equal(p.education.length, 2);
  assert.deepEqual(p.skills.map((g) => g.category), ['SAP Modules', 'Technical']);
  assert.deepEqual(p.sections.map((s) => s.title), ['Achievements']);
});

test('client resume: real projects kept under their employer, generic project only where the source has none', async () => {
  const { ingestFile } = await import('../src/lib/ingest.js');
  const { buildResumeContent } = await import('../src/lib/resumegen.js');
  const r = await ingestFile(fs.readFileSync(new URL('./fixtures/resume_kiran_projects.txt', import.meta.url)), 'Kiran_P.txt', { source: 'upload' } as any, 'text/plain');
  const client = await db.insert('clients', { name: 'Gen Bank' });
  const reqRow = await db.insert('requirements', { client_id: client.id, title: 'Java Microservices Lead', must_skills: ['Java', 'Kafka', 'Spring Boot'], nice_skills: ['Azure'], jd_text: 'Java Kafka Spring Boot lead' });
  const { content, changes } = await buildResumeContent(r.personId!, reqRow.id, { contact: { phone: false, email: true, linkedin: false } });
  assert.equal(content.header.title, 'Java Microservices Lead');
  assert.equal(content.header.phone, undefined); assert.ok(content.header.email);
  const cap = content.experience.find((e) => /Capgemini/.test(e.employer ?? ''))!;
  assert.deepEqual(cap.projects.map((p) => [p.name, p.client, !!p.generic]), [['Core Banking Modernisation', 'HDFC Bank', false], ['Payments Hub', 'Barclays', false]]);
  const infy = content.experience.find((e) => /Infosys/.test(e.employer ?? ''))!;
  assert.equal(infy.projects.length, 1); assert.ok(infy.projects[0].generic);
  assert.ok(changes.some((c) => c.section === 'generic project' && /Infosys/.test(c.change)));
  assert.deepEqual(content.key_skills.slice(0, 3), ['Java', 'Kafka', 'Spring Boot']);
  assert.ok(content.summary[1].includes('Java') && content.summary[1].includes('Kafka'));
  assert.equal(content.experience.length, 3);
  assert.ok(content.education.length && content.certifications.length === 2);
});

test('built-in rules do what the AI did: pair verdicts, company aliases, junk kinds and names, role second pass, wording; no AI on import by default', async () => {
  const { ruleVerdict, loadProfiles, sameCompany, normOrg, collapseJobs } = await import('../src/lib/dedupe.js');
  const { ruleCheck } = await import('../src/lib/quality.js');
  const { polishLine } = await import('../src/lib/polish.js');
  const { scoreRoles } = await import('../src/lib/roles.js');
  // duplicates
  const a = await person({ full_name: 'Meera Nair', email: 'meera.nair@x.com' }, [['TCS', 'Developer', '2016-03-01', '2019-05-01'], ['Infosys', 'Senior Developer', '2019-06-01', null]], [['Java', 60]]);
  const b = await person({ full_name: 'Meera Nair' }, [['Tata Consultancy Services Ltd', 'Software Engineer', '2016-04-01', '2019-05-01'], ['Infosys Limited', 'Sr Developer', '2019-06-01', null]], [['Java', 60]]);
  const c = await person({ full_name: 'Meera Nair' }, [['Wipro', 'Tester', '2015-01-01', '2020-12-01'], ['HCL', 'QA Lead', '2021-01-01', null]], [['Selenium', 40]]);
  const d = await person({ full_name: 'Meera Nair', email: 'MEERA.NAIR@x.com' }, [], []);
  const P = await loadProfiles([a.id, b.id, c.id, d.id]);
  assert.equal(ruleVerdict(P.get(a.id)!, P.get(b.id)!).verdict, 'same');            // same employers (TCS = Tata Consultancy Services) and dates
  assert.equal(ruleVerdict(P.get(a.id)!, P.get(c.id)!).verdict, 'different');       // namesake: careers that cannot both be true
  assert.equal(ruleVerdict(P.get(a.id)!, P.get(d.id)!).verdict, 'same');            // same email
  assert.ok(sameCompany(normOrg('TCS'), normOrg('Tata Consultancy Services')) && !sameCompany(normOrg('Tata Motors'), normOrg('Tata Consultancy Services')));
  assert.equal(collapseJobs([{ employer: 'TCS', title: 'Developer', start_date: '2016-03-01', end_date: '2019-05-01' }, { employer: 'Tata Consultancy Services', title: 'Software Developer', start_date: '2016-04-01', end_date: '2019-05-01' }]).length, 1);
  const scan = (await call('POST', '/tasks/dedupe_scan?wait=1', {})).body.result;
  assert.ok(scan.rules_review.reviewed >= 1, 'every pair is judged by the rules after a scan');
  const cl = (await call('GET', '/duplicates?min=0')).body;
  assert.ok(cl.clusters.some((g: any) => g.ai.some((x: any) => x.by === 'rules')));

  // junk kinds the AI recognised
  const inv = ruleCheck({ full_name: 'Tax Invoice', resume_text: 'TAX INVOICE\nInvoice No: 23\nBill To: Acme\nGSTIN 29ABCDE\nCGST 9% SGST 9%\nTotal Amount 1,18,000\nAmount Due\nPayment terms 30 days ' + 'x'.repeat(300) }, { jobs: 0, skills: 0, docClasses: [], filenames: ['inv.pdf'] });
  assert.equal(inv.verdict, 'junk'); assert.equal(inv.type, 'invoice');
  const offer = ruleCheck({ full_name: 'Rahul Verma', resume_text: 'Offer Letter\nDear Rahul, we are pleased to offer you the position. Your annual CTC will be 12 LPA. Date of joining: 1 Jan. Probation period of 6 months. ' + 'y'.repeat(300) }, { jobs: 0, skills: 0, docClasses: [], filenames: ['offer.pdf'] });
  assert.equal(offer.type, 'offer_letter');
  // a heading stored as the name of a real resume is replaced by the person's name from the text
  const h = await db.insert('persons', { full_name: 'Career Objective', status: 'candidate', email: 'sunil.rao@x.com', resume_text: 'Sunil Rao\nsunil.rao@x.com | 9876501234\nCareer Objective\nJava developer with 5 years of experience.\nExperience\nInfosys 2019 - Present\nSkills: Java, Spring' });
  await call('POST', '/tasks/quality_scan?wait=1', {});
  assert.equal((await db.one('SELECT full_name FROM persons WHERE id = $1', [h.id])).full_name, 'Sunil Rao');

  // roles: nobody fits the strict bar, the second pass still places them by skills
  assert.equal(scoreRoles({ titles: ['Consultant'], skills: [{ skill: 'Azure Data Factory', months: 30 }, { skill: 'Databricks', months: 24 }, { skill: 'PySpark', months: 24 }] }).length, 0);
  assert.ok(scoreRoles({ titles: ['Consultant'], skills: [{ skill: 'Azure Data Factory', months: 30 }, { skill: 'Databricks', months: 24 }, { skill: 'PySpark', months: 24 }] }, undefined, 40).length > 0);

  // wording
  assert.equal(polishLine('responsible for developing REST APIs using Spring Boot'), 'Developed REST APIs using Spring Boot.');
  assert.equal(polishLine('I have worked on Kafka integration'), 'Worked on Kafka integration.');

  // AI is off during imports unless switched on, even with a key
  const { config } = await import('../src/config.js');
  const { clearAiCache, aiOnImport } = await import('../src/lib/llm.js');
  const key = config.llm.anthropicKey; config.llm.anthropicKey = 'test-key'; clearAiCache();
  const realFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error('no AI expected'); }) as any;
  try {
    assert.equal(await aiOnImport(), false);
    const { parseResume } = await import('../src/lib/parser.js');
    await parseResume(fs.readFileSync(new URL('./fixtures/resume_priya.txt', import.meta.url), 'utf8'));
    assert.equal(calls, 0, 'no AI call while reading a resume');
    assert.equal((await call('GET', '/settings/ai')).body.on_import, false);
    assert.equal((await call('PUT', '/settings/ai', { on_import: true })).body.on_import, true);
    assert.equal(await aiOnImport(), true);
    await call('PUT', '/settings/ai', { on_import: false });
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = key; clearAiCache(); }
});

test('AI usage: every call logged with feature, tokens and cost; report by feature and day; budget stop; CSV', async () => {
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch; const key = config.llm.anthropicKey;
  config.llm.anthropicKey = 'test-key';
  globalThis.fetch = (async () => new Response(JSON.stringify({ model: 'claude-sonnet-5-5', usage: { input_tokens: 10000, output_tokens: 2000 },
    content: [{ type: 'text', text: JSON.stringify({ headline: 'Data Engineer | Spark', about: 'Builds pipelines.' }) }] }), { status: 200 })) as any;
  try {
    await db.q('DELETE FROM ai_usage');
    const p = await person({ full_name: 'Usage Person' }, [['Zeta', 'Data Engineer', '2021-01-01', null]], [['Apache Spark', 30]]);
    await call('POST', `/persons/${p.id}/profile/ai`, {});
    const r = (await call('GET', '/ai-usage')).body;
    assert.equal(r.totals.calls, 1);
    const f = r.by_feature[0];
    assert.equal(f.feature, 'profile_writer'); assert.equal(f.label, 'Headline & About');
    // 10k in x $2/M + 2k out x $10/M = $0.04
    assert.ok(Math.abs(r.totals.cost - 0.04) < 1e-9, String(r.totals.cost));
    assert.equal(r.recent[0].person_id, p.id); assert.equal(r.recent[0].source, 'manual'); assert.ok(r.recent[0].user_name);
    assert.equal(r.by_day.length, 1);
    const csv = await app.inject({ method: 'GET', url: '/ai-usage.csv', headers: H() });
    assert.match(csv.body, /Headline & About,claude-sonnet-5-5,manual/);
    // budget with a hard stop blocks further calls
    await call('PUT', '/ai-usage/budget', { monthly_usd: 0.01, hard_stop: true });
    const blocked = await call('POST', `/persons/${p.id}/profile/ai`, {});
    assert.equal(blocked.status, 400); assert.match(blocked.body.error, /budget/i);
    assert.equal((await call('GET', '/ai-usage')).body.totals.calls, 1, 'blocked call never reached Anthropic');
    await call('PUT', '/ai-usage/budget', { monthly_usd: null, hard_stop: false });
    // prices are editable; recruiters cannot see the page
    const pr = (await call('PUT', '/ai-usage/prices', { models: { 'claude-sonnet-5-5': { input: 3, output: 15 } } })).body;
    assert.equal(pr.models['claude-sonnet-5-5'].input, 3);
    await call('PUT', '/ai-usage/prices', { reset: true });
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = key; }
});

test('rules learn from AI and human decisions: duplicates, company names, junk, roles, employers; per-item AI options', async () => {
  const { learnAll } = await import('../src/lib/learn.js');
  const { refreshLearned, knownEmployer } = await import('../src/lib/learned.js');
  const { loadProfiles, ruleVerdict, sameCompany, normOrg } = await import('../src/lib/dedupe.js');
  const { ruleCheck } = await import('../src/lib/quality.js');
  const { allRoles } = await import('../src/lib/roles.js');
  await db.q(`DELETE FROM training_examples`);
  // duplicates: earlier decisions where the same name + same education + many shared skills meant the same person
  const same = [1, 0, 0, 0, 0, 0, 0, 0.25, 0, 0, 0, 0.7, 1, 1, 0.05], diff = [1, 0, 0, 0, 0, 0, 0, 0.25, 0, 0, 0, 0.05, 0, 0, 0.5];
  for (let i = 0; i < 25; i++) {
    await db.q(`INSERT INTO training_examples (kind, label, source, data) VALUES ('dedupe_pair','same','ai',$1), ('dedupe_pair','different','human',$2)`,
      [JSON.stringify({ x: same.map((v) => v + (i % 3) * 0.01), a: 9000 + i, b: 9100 + i, confidence: 0.9 }), JSON.stringify({ x: diff.map((v) => v + (i % 3) * 0.01), a: 9200 + i, b: 9300 + i })]);
  }
  // company names AI grouped as one company
  await db.q(`INSERT INTO training_examples (kind, source, data) VALUES ('company_alias','ai',$1)`, [JSON.stringify({ a: normOrg('Quantra Analytics'), b: normOrg('QA Data Labs') })]);
  // junk: documents AI judged junk vs real
  for (let i = 0; i < 16; i++) await db.insert('persons', { full_name: `Vendor Doc ${i}`, status: 'candidate', quality: 'junk', quality_source: 'ai', resume_text: `Purchase quotation for vendor ${i}. Delivery schedule, unit rate, quotation validity, freight charges, warranty terms, vendor code ${i}. Quotation reference.` });
  for (let i = 0; i < 30; i++) await db.insert('persons', { full_name: `Real Person ${i}`, status: 'candidate', quality: 'real', quality_source: 'ai', resume_text: `Professional experience as developer. Skills: Java, SQL. Education: B.Tech. Projects: billing system ${i}. Responsibilities included coding and testing.` });
  // roles: people placed under one role by hand share unusual skills and a title word
  const role = (await allRoles())[0].name;
  for (let i = 0; i < 10; i++) {
    const p = await db.insert('persons', { full_name: `Widget Person ${i}`, status: 'candidate', current_designation: 'Widget Engineer', roles_source: 'manual', tech_roles: [role] });
    for (const sk of ['Foo Tool', 'Bar Kit', 'Baz Lang']) await db.q('INSERT INTO person_skills (person_id, skill, months) VALUES ($1,$2,30)', [p.id, sk]);
  }
  // employers that appear in many histories
  for (let i = 0; i < 3; i++) await person({ full_name: `Zyx Person ${i}` }, [['Zyxcorp Labs', 'Analyst', '2020-01-01', null]], []);

  const report = await learnAll();
  assert.equal(report.dedupe.status, 'trained'); assert.ok(report.dedupe.accuracy >= 0.9, JSON.stringify(report.dedupe));
  assert.equal(report.junk.status, 'trained');
  assert.ok(report.roles.roles_learned >= 1, JSON.stringify(report.roles));
  await refreshLearned(true);

  // a pair the hand-written rules are unsure about is now decided by what was learned
  const a = await person({ full_name: 'Learn Kumar', city: 'Pune', education: JSON.stringify([{ text: 'B.E. Computer Science, Pune University' }]) }, [['Acme', 'Developer', '2018-01-01', '2020-01-01']], [['Java', 20], ['SQL', 20], ['Spring Boot', 20], ['Kafka', 10]]);
  const b = await person({ full_name: 'Learn Kumar', city: 'Pune', education: JSON.stringify([{ text: 'B.E. Computer Science, Pune University' }]) }, [['Acme', 'Software Developer', '2018-09-01', '2020-01-01']], [['Java', 20], ['SQL', 20], ['Spring Boot', 20], ['Kafka', 10]]);
  const P = await loadProfiles([a.id, b.id]);
  assert.equal(ruleVerdict(P.get(a.id)!, P.get(b.id)!, false).verdict, 'unsure');
  const v = ruleVerdict(P.get(a.id)!, P.get(b.id)!);
  assert.equal(v.verdict, 'same'); assert.ok(v.learned);
  // learned company names, junk words, roles, employers
  assert.ok(sameCompany(normOrg('Quantra Analytics'), normOrg('QA Data Labs')));
  const j = ruleCheck({ full_name: 'Anita Desai', email: 'anita@x.com', resume_text: 'Purchase quotation for vendor 99. Delivery schedule, unit rate, quotation validity, freight charges, warranty terms.' }, { jobs: 0, skills: 0, docClasses: [], filenames: ['q.pdf'] });
  assert.ok(j.reasons.some((r) => /learned/.test(r)), JSON.stringify(j));
  const w = await person({ full_name: 'New Widget', current_designation: 'Widget Engineer' }, [], [['Foo Tool', 24], ['Bar Kit', 24]]);
  assert.ok(w.tech_roles.includes(role), JSON.stringify(w.tech_roles));
  assert.ok(knownEmployer('Zyxcorp Labs'));
  // the page
  const L = (await call('GET', '/learning')).body;
  assert.ok(L.trained_at && L.report.dedupe.examples >= 50);
  assert.ok(L.examples.some((e: any) => e.kind === 'dedupe_pair'));
  // switched off: the rules go back to hand-written only
  await call('PUT', '/learning', { enabled: false }); await refreshLearned(true);
  assert.equal(ruleVerdict(P.get(a.id)!, P.get(b.id)!).verdict, 'unsure');
  await call('PUT', '/learning', { enabled: true }); await refreshLearned(true);

  // per-item AI, on request (stand-in model)
  const { config } = await import('../src/config.js');
  const realFetch = globalThis.fetch; const key = config.llm.anthropicKey; config.llm.anthropicKey = 'test-key';
  const reply = (obj: any) => new Response(JSON.stringify({ model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 200 }, content: [{ type: 'text', text: JSON.stringify(obj) }] }), { status: 200 });
  try {
    globalThis.fetch = (async () => reply({ title: 'Data Engineer', must_skills: ['Databricks', 'Snowflake', 'Teleportation'], nice_skills: [], exp_min: 5, exp_max: 8, work_mode: 'hybrid', locations: [{ city: 'Pune' }], work_shift: 'uk', work_start: '13:30', work_end: '22:30' })) as any;
    const jd = (await call('POST', '/ai/parse-jd', { jd_text: 'Data Engineer, 5-8 years, Pune hybrid. Must: Databricks, PySpark. Snowflake a must. UK shift 1:30 PM to 10:30 PM IST.' })).body;
    assert.ok(jd.must_skills.includes('Snowflake') && !jd.must_skills.includes('Teleportation'), JSON.stringify(jd.must_skills)); // nothing that is not in the JD
    assert.equal(jd.work_start, '13:30');
    globalThis.fetch = (async () => reply({ full_name: 'Learn Kumar', employment: [{ employer: 'Acme Corp', title: 'Senior Developer', start: '2018-01-01', end: null, skills_used: ['Java'] }], skills: ['Java'] })) as any;
    await db.q(`UPDATE persons SET resume_text = 'Learn Kumar\nlearn.kumar@example.com\nSenior Developer, Acme Corp, Jan 2018 - Present\nBuilt Java services and SQL reports for the billing platform.\nSkills: Java, SQL' WHERE id = $1`, [a.id]);
    const rr = (await call('POST', `/ai/reread/${a.id}`, {})).body;
    assert.equal(rr.after[0].employer, 'Acme Corp');
    assert.equal((await db.one('SELECT parse_source FROM persons WHERE id = $1', [a.id])).parse_source, 'ai');
    const feats = (await call('GET', '/ai-usage')).body.by_feature.map((f: any) => f.feature);
    assert.ok(feats.includes('jd_parsing') && feats.includes('resume_reread'), JSON.stringify(feats));
    assert.ok((await db.one(`SELECT count(*)::int AS n FROM training_examples WHERE kind = 'resume_parse'`)).n >= 1);
  } finally { globalThis.fetch = realFetch; config.llm.anthropicKey = key; }
  const apply = (await call('POST', '/tasks/learn_and_apply?wait=1', {})).body.result;
  assert.ok(apply.learned && apply.duplicates);
});

test('delete profiles: record, history and files gone; people with assignments kept; blocked files not imported again', async () => {
  const { ingestFile } = await import('../src/lib/ingest.js');
  const { config } = await import('../src/config.js');
  const path = await import('node:path');
  const txt = Buffer.from('Deepa Menon\ndeepa.menon@example.com | 9876512345\nData Engineer, Acme Analytics, Jan 2020 - Present\nBuilt Spark pipelines on Azure Databricks.\nSkills: Spark, Databricks, Azure');
  const r = await ingestFile(txt, 'Deepa_Menon.txt', { source: 'upload' } as any, 'text/plain');
  const id = r.personId!;
  const doc = await db.one('SELECT storage_path FROM documents WHERE person_id = $1', [id]);
  assert.ok(fs.existsSync(path.join(config.storageDir, doc.storage_path)));
  const pv = (await call('POST', '/persons/delete-preview', { ids: [id] })).body;
  assert.equal(pv[0].documents, 1); assert.equal(pv[0].blocked, null);
  // someone on an assignment is kept
  const client = await db.insert('clients', { name: 'Keep Co' });
  const kept = await db.insert('persons', { full_name: 'On Assignment', status: 'active' });
  await db.insert('placements', { person_id: kept.id, client_id: client.id, role_title: 'Dev', bill_rate: 10, pay_rate: 8, rate_unit: 'hour', start_date: '2026-01-01' });
  const out = (await call('POST', '/persons/delete', { ids: [id, kept.id], reason: 'Candidate asked to be removed', block_files: true })).body;
  assert.equal(out.deleted, 1); assert.equal(out.kept[0].id, kept.id); assert.equal(out.files_removed, 1);
  assert.ok(!(await db.one('SELECT id FROM persons WHERE id = $1', [id])));
  assert.equal((await db.one('SELECT count(*)::int AS n FROM employment_entries WHERE person_id = $1', [id])).n, 0);
  assert.ok(!fs.existsSync(path.join(config.storageDir, doc.storage_path)), 'file removed from storage');
  const audit = await db.one(`SELECT diff FROM audit_log WHERE entity = 'person' AND entity_id = $1 AND action = 'delete'`, [id]);
  assert.equal(audit.diff.name, 'Deepa Menon'); assert.equal(audit.diff.reason, 'Candidate asked to be removed');
  // the same file is not imported again
  const again = await ingestFile(txt, 'Deepa_Menon.txt', { source: 'upload' } as any, 'text/plain');
  assert.equal(again.status, 'duplicate'); assert.equal(again.personId, undefined);
  assert.equal((await db.one(`SELECT count(*)::int AS n FROM persons WHERE email = 'deepa.menon@example.com'`)).n, 0);
  assert.equal(again.blocked, true);

  // override: the admin sees the block (no name kept: the candidate asked to be removed) and can lift it
  let list = (await call('GET', '/blocked-files')).body;
  const entry = list.find((b: any) => b.reason === 'Candidate asked to be removed');
  assert.ok(entry); assert.equal(entry.filename, null); assert.equal(entry.person_name, null); assert.equal(entry.times_skipped, 1);
  // an import with "import blocked files too" brings it in and clears the block for good
  const forced = await ingestFile(txt, 'Deepa_Menon.txt', { source: 'upload', allowBlocked: true } as any, 'text/plain');
  assert.notEqual(forced.status, 'duplicate'); assert.ok(forced.personId);
  assert.equal((await call('GET', '/blocked-files')).body.some((b: any) => b.sha256 === entry.sha256), false);
  // block it again (other reason: file and person names are kept), then allow it from the list
  await call('POST', '/persons/delete', { ids: [forced.personId], reason: 'Outdated profile', block_files: true });
  list = (await call('GET', '/blocked-files')).body;
  assert.equal(list[0].filename, 'Deepa_Menon.txt'); assert.equal(list[0].person_name, 'Deepa Menon');
  const skipped = await ingestFile(txt, 'Deepa_Menon.txt', { source: 'upload' } as any, 'text/plain');
  assert.equal(skipped.blocked, true);
  assert.equal((await call('POST', `/documents/${skipped.documentId}/unblock`, {})).body.unblocked, 1);
  assert.match((await db.one('SELECT error FROM documents WHERE id = $1', [skipped.documentId])).error, /Allowed again/);
  const normal = await ingestFile(txt, 'Deepa_Menon.txt', { source: 'upload' } as any, 'text/plain');
  assert.ok(normal.personId && !normal.blocked, 'imported normally once allowed');
  // an import job flagged by an admin carries the override to every file in it
  await call('POST', '/persons/delete', { ids: [normal.personId], reason: 'Outdated profile', block_files: true });
  const job = await db.insert('import_jobs', { kind: 'upload', status: 'running', options: { allowBlocked: true } });
  assert.ok((await ingestFile(txt, 'Deepa_Menon.txt', { source: 'upload', importJobId: job.id } as any, 'text/plain')).personId);
  assert.equal((await call('POST', '/blocked-files/unblock', { all: true })).status, 200);
  assert.equal((await call('POST', '/blocked-files/unblock', { sha256: ['nope'] })).status, 400);
});

test('edit the whole profile: details, LinkedIn, skills, work history with projects, resume sections; kept on rebuild; LinkedIn search and sort', async () => {
  const { ingestFile } = await import('../src/lib/ingest.js');
  const r = await ingestFile(fs.readFileSync(new URL('./fixtures/resume_ravi_mixed.txt', import.meta.url)), 'Ravi_Edit.txt', { source: 'upload' } as any, 'text/plain');
  const id = r.personId!;
  const ed = (await call('GET', `/persons/${id}/edit`)).body;
  assert.ok(ed.jobs.length >= 2 && ed.jobs[0].projects.length >= 1, 'projects come from the resume');
  // details + LinkedIn + headline
  let res = await call('PUT', `/persons/${id}/basics`, { ...ed.person, full_name: 'Ravi K. Kumar', linkedin_url: 'linkedin.com/in/ravi-kumar-sap', alt_emails: ['ravi.alt@example.com'],
    profile_headline: 'SAP FICO Lead', profile_about: 'Leads S/4HANA finance rollouts.', total_exp_years: '9.5', custom_tags: ['strong communicator'] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  let p = await db.one('SELECT * FROM persons WHERE id = $1', [id]);
  assert.equal(p.full_name, 'Ravi K. Kumar'); assert.equal(p.linkedin_url, 'https://www.linkedin.com/in/ravi-kumar-sap'); assert.equal(p.linkedin_status, 'confirmed');
  assert.equal(p.profile_source, 'edited'); assert.equal(p.total_exp_months, 114); assert.ok(p.tags.includes('custom:strong communicator'));
  assert.equal((await call('PUT', `/persons/${id}/basics`, { ...ed.person, linkedin_url: 'not a link' })).status, 400);
  // skills: exactly this list
  await call('PUT', `/persons/${id}/skills`, { skills: [{ skill: 'SAP FICO', years: 9 }, { skill: 'ABAP', years: 4 }] });
  assert.deepEqual((await db.q('SELECT skill FROM person_skills WHERE person_id = $1 ORDER BY skill', [id])).map((x: any) => x.skill).sort(), ['SAP ABAP', 'SAP FICO'].sort());
  // work history with an edited project and a new role
  const jobs = ed.jobs.map((j: any) => ({ ...j, current: !j.end_date }));
  jobs[0].projects[0].client = 'Tata Steel Ltd'; jobs[0].projects.push({ name: 'Treasury Automation', client: 'Unilever', responsibilities: ['Automated bank statement loads'], technologies: ['SAP TRM'] });
  jobs.push({ employer: 'Wipro', title: 'Associate', start_date: '2013-07', end_date: '2016-05', lines: ['SAP support'], projects: [] });
  res = await call('PUT', `/persons/${id}/employment`, { jobs });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  p = await db.one('SELECT * FROM persons WHERE id = $1', [id]);
  assert.match(p.current_org, /Deloitte/); assert.ok(p.total_exp_months >= 150, String(p.total_exp_months));
  const prof = (await call('GET', `/persons/${id}/profile`)).body;
  const roles = prof.experience.flatMap((g: any) => g.roles);
  assert.ok(roles.some((x: any) => x.employer === 'Wipro'));
  assert.ok(roles.some((x: any) => (x.details?.projects ?? []).some((pp: any) => pp.name === 'Treasury Automation')));
  // resume sections, kept when the profile is rebuilt
  await call('PUT', `/persons/${id}/resume-sections`, { summary: ['Finance transformation lead.'], skills: [{ category: 'SAP', items: 'FI, CO, TRM' }], education: ['MBA Finance – Symbiosis, 2016'], certifications: ['SAP Certified FI'], sections: [{ title: 'Languages', lines: ['English', 'Telugu'] }] });
  const { buildResumeProfile } = await import('../src/lib/profile.js');
  await db.q(`UPDATE persons SET resume_text = resume_text || ' ' WHERE id = $1`, [id]);   // resume text changes
  await buildResumeProfile(id);
  const rp = (await db.one('SELECT resume_profile, certifications FROM persons WHERE id = $1', [id]));
  assert.deepEqual(rp.resume_profile.summary, ['Finance transformation lead.']); assert.deepEqual(rp.certifications, ['SAP Certified FI']);
  // the Word export uses the edits
  const { buildResumeContent } = await import('../src/lib/resumegen.js');
  const { content } = await buildResumeContent(id, null, {});
  assert.ok(content.experience.some((e) => e.projects.some((pp) => pp.name === 'Treasury Automation')));
  assert.ok(content.certifications.includes('SAP Certified FI'));
  // LinkedIn page: search and sort
  const li = (await call('GET', '/linkedin?filter=all&q=ravi-kumar-sap')).body.items;
  assert.equal(li.length, 1); assert.equal(li[0].id, id);
  const byName = (await call('GET', '/linkedin?filter=all&sort=name_desc')).body.items.map((x: any) => x.full_name.toLowerCase());
  assert.deepEqual(byName, [...byName].sort().reverse());
  await call('POST', `/persons/${id}/linkedin`, { remove: true });
  assert.equal((await db.one('SELECT linkedin_url FROM persons WHERE id = $1', [id])).linkedin_url, null);
});

test('duplicates on import: says which profile has it (even archived), import anyway as new or merge, failed earlier copies do not count', async () => {
  const { ingestFile } = await import('../src/lib/ingest.js');
  const { sha256 } = await import('../src/lib/storage.js');
  const txt = Buffer.from('Harish Venkatesan\nharish.v@example.com | 9811122233\nSAP Basis Consultant, Infosys, Mar 2018 - Present\nS/4HANA upgrades and HANA DB administration.\nSkills: SAP Basis, HANA, Solution Manager');
  const first = await ingestFile(txt, 'Harish_V.txt', { source: 'upload' } as any, 'text/plain');
  const pid = first.personId!;
  await db.q(`UPDATE persons SET archived_at = now(), archived_reason = 'test archive' WHERE id = $1`, [pid]);
  // same file again: skipped, and the explanation points at the archived profile
  const again = await ingestFile(txt, 'Harish_V_copy.txt', { source: 'upload' } as any, 'text/plain');
  assert.equal(again.status, 'duplicate');
  const list = (await call('GET', '/documents?status=duplicate')).body;
  const row = list.find((d: any) => d.id === again.documentId);
  assert.equal(row.duplicate.person_id, pid); assert.equal(row.duplicate.archived, true); assert.equal(row.duplicate.kind, 'same_file');
  assert.match(row.duplicate.explanation, /archived in Junk clean-up/);
  // import anyway as a separate profile
  const asNew = (await call('POST', `/documents/${again.documentId}/import-anyway`, { mode: 'new' })).body;
  assert.ok(asNew.personId && asNew.personId !== pid && asNew.created, JSON.stringify(asNew));
  assert.ok((await db.one('SELECT storage_path FROM documents WHERE id = $1', [again.documentId])).storage_path, 'has its own stored copy');
  // same text in another file: merge into the archived profile restores it
  const variant = Buffer.concat([txt, Buffer.from('\n')]);
  const third = await ingestFile(variant, 'Harish_V.doc.txt', { source: 'upload' } as any, 'text/plain');
  assert.equal(third.status, 'duplicate');
  const merged = (await call('POST', `/documents/${third.documentId}/import-anyway`, { mode: 'merge', person_id: pid })).body;
  assert.equal(merged.personId, pid);
  assert.equal((await db.one('SELECT archived_at FROM persons WHERE id = $1', [pid])).archived_at, null, 'restored');
  assert.equal((await call('POST', `/documents/${third.documentId}/import-anyway`, { mode: 'new' })).status, 400, 'only skipped duplicates');
  assert.equal((await call('POST', `/documents/${first.documentId}/import-anyway`, { mode: 'oops' })).status, 400);
  // an earlier copy that failed to read is not an original
  const buf2 = Buffer.from('Lata Mangeshkar Rao\nlata.rao@example.com | 9822233344\nQA Lead, Wipro, 2016 - Present\nSelenium, API testing.\nSkills: Selenium, Postman, Java');
  await db.insert('documents', { filename: 'Lata.txt', mime: 'text/plain', storage_path: '', sha256: sha256(buf2), source: 'upload', status: 'failed', error: 'could not read' });
  const lata = await ingestFile(buf2, 'Lata.txt', { source: 'upload' } as any, 'text/plain');
  assert.notEqual(lata.status, 'duplicate'); assert.ok(lata.personId);
  // upload results carry the explanation too
  const boundary = '----raxdup' + Date.now();
  const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="Lata again.txt"\r\nContent-Type: text/plain\r\n\r\n`), buf2, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const up = await app.inject({ method: 'POST', url: '/uploads/resumes', headers: { ...H(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  const r0 = up.json().results[0];
  assert.equal(r0.status, 'duplicate'); assert.equal(r0.duplicate.person_id, lata.personId); assert.match(r0.duplicate.explanation, /Already in the database as/);
});
