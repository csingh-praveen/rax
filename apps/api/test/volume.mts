/**
 * Volume check (not part of `npm test`): generates N synthetic resumes with realistic duplication
 * (exact copies, the same resume as DOCX, older versions of the same person), imports them through the
 * bulk-upload endpoints and times parsing and search.   Usage:  npx tsx test/volume.mts 3000
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { Document, Packer, Paragraph } from 'docx';

const N = Number(process.argv[2] ?? 2000);
const DB = 'rax_volume';
process.env.DATABASE_URL = `postgres://rax:rax@localhost:5432/${DB}`;
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rax-vol-'));
process.env.NODE_ENV = 'test';
process.env.WORKER_ENABLED = 'false';

const FIRST = ['Aarav', 'Vivaan', 'Aditya', 'Vihaan', 'Arjun', 'Sai', 'Reyansh', 'Krishna', 'Ishaan', 'Rohan', 'Ananya', 'Diya', 'Priya', 'Kavya', 'Meera', 'Sneha', 'Pooja', 'Nisha', 'Divya', 'Lakshmi', 'Rahul', 'Karthik', 'Vikram', 'Suresh', 'Deepa', 'Harini', 'Naveen', 'Manoj', 'Sanjay', 'Asha'];
const LAST = ['Sharma', 'Iyer', 'Rao', 'Nair', 'Menon', 'Reddy', 'Gupta', 'Patel', 'Kumar', 'Singh', 'Das', 'Joshi', 'Pillai', 'Kulkarni', 'Shetty', 'Bhat', 'Chandra', 'Verma', 'Mishra', 'Agarwal'];
const CITIES = ['Bengaluru, Karnataka', 'Hyderabad, Telangana', 'Pune, Maharashtra', 'Chennai, Tamil Nadu', 'Mumbai, Maharashtra', 'Gurugram, Haryana', 'Noida', 'Kochi, Kerala'];
const ORGS = ['Infosys Limited', 'Wipro Technologies', 'TCS', 'Accenture', 'Deloitte', 'Cognizant', 'HCLTech', 'Tech Mahindra', 'Capgemini', 'IBM', 'LTIMindtree', 'Mphasis'];
const PRACTICES: [string, string, string[]][] = [
  ['Oracle Fusion', 'Oracle Fusion SCM Consultant', ['Oracle Fusion SCM', 'Oracle Integration Cloud', 'BI Publisher', 'OTBI', 'FBDI', 'PL/SQL']],
  ['Oracle Fusion', 'Oracle Fusion HCM Consultant', ['Oracle Fusion HCM', 'HDL', 'OTBI', 'BI Publisher', 'Oracle Integration Cloud']],
  ['AEP', 'Adobe Experience Platform Developer', ['Adobe Experience Platform', 'Adobe Journey Optimizer', 'Adobe Real-Time CDP', 'XDM', 'JavaScript']],
  ['Security', 'Cloud Security Engineer', ['Cloud Security', 'IAM', 'Splunk', 'SIEM', 'AWS', 'Okta']],
  ['Data', 'Data Engineer', ['Apache Spark', 'Databricks', 'Snowflake', 'Apache Airflow', 'Python', 'SQL', 'Kafka']],
  ['AI', 'Machine Learning Engineer', ['Python', 'PyTorch', 'LangChain', 'RAG', 'NLP', 'MLOps', 'Docker']],
  ['Java', 'Java Developer', ['Java', 'Spring Boot', 'Microservices', 'Kubernetes', 'AWS', 'PostgreSQL']],
  ['QA', 'QA Automation Engineer', ['Selenium', 'Test Automation', 'Java', 'Jira', 'Agile', 'Playwright']],
];
const MODES = ['Remote', 'Hybrid', 'Work from office'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
let seed = 42; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

function resume(i: number, variant: 'current' | 'older') {
  const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}${i >= FIRST.length * LAST.length ? ' ' + String.fromCharCode(65 + (i % 26)) + '.' : ''}`;
  seed = i * 7919 + 1;
  const [folder, title, skills] = pick(PRACTICES);
  const city = pick(CITIES); const years = 3 + Math.floor(rnd() * 14);
  const orgs = [pick(ORGS), pick(ORGS), pick(ORGS)];
  const now = variant === 'current' ? 2026 : 2023;
  const start1 = now - Math.max(1, Math.floor(years / 3));
  const lines = [name, `Senior ${title}`, `${name.toLowerCase().replace(/[^a-z]+/g, '.')}${i}@example.com | +91 9${String(800000000 + i).slice(0, 9)} | ${city}`, '',
    'PROFESSIONAL SUMMARY', `${title} with ${years} years of experience in ${skills.slice(0, 3).join(', ')}.`, '', 'EXPERIENCE',
    `Senior ${title} | ${orgs[0]} | ${city.split(',')[0]} (${pick(MODES)})`, `${pick(MON)} ${start1} - Present`,
    `- Delivered projects using ${skills.slice(0, 4).join(', ')}`, `- Worked with ${skills.slice(3).join(', ')}`,
    `${title} | ${orgs[1]}`, `${pick(MON)} ${start1 - 3} - ${pick(MON)} ${start1}`, `- ${skills.slice(1, 5).join(', ')} implementation`,
    `Associate | ${orgs[2]}`, `${pick(MON)} ${now - years} - ${pick(MON)} ${start1 - 3}`, `- ${skills.slice(2).join(', ')}`, '',
    'SKILLS', skills.join(', '), '', 'EDUCATION', 'B.Tech, Computer Science'];
  return { name, folder, text: lines.join('\n') };
}
const docx = async (t: string) => Packer.toBuffer(new Document({ sections: [{ children: t.split('\n').map((l) => new Paragraph(l)) }] }));

const admin = new pg.Client({ connectionString: 'postgres://rax:rax@localhost:5432/postgres' });
await admin.connect(); await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
const db = await import('../src/db/index.js');
await (await import('../src/db/seed.js')).seed(false);
const app = await (await import('../src/app.js')).buildApp();
const token = (await app.inject({ method: 'POST', url: '/auth/login', payload: { email: 'admin@rax.local', password: 'admin123' } })).json().token;
const H = { authorization: `Bearer ${token}` };

// Build the archive: N people; 8% exact copies, 7% same resume as DOCX, 10% an older version
type F = { path: string; data: Buffer; lm: number };
const files: F[] = [];
const people = Math.round(N / 1.25);
for (let i = 0; i < people; i++) {
  const r = resume(i, 'current');
  const base = `Archive/${r.folder}/${r.name}.txt`;
  files.push({ path: base, data: Buffer.from(r.text), lm: Date.parse('2026-06-01') });
  const roll = rnd();
  if (roll < 0.08) files.push({ path: `Archive/${r.folder}/copies/${r.name} (1).txt`, data: Buffer.from(r.text), lm: Date.parse('2026-06-02') });
  else if (roll < 0.15) files.push({ path: `Archive/${r.folder}/${r.name}.docx`, data: await docx(r.text), lm: Date.parse('2026-06-01') });
  else if (roll < 0.25) { const o = resume(i, 'older'); files.push({ path: `Archive/Old/${o.name} 2023.txt`, data: Buffer.from(o.text), lm: Date.parse('2023-03-01') }); }
}
for (let i = files.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [files[i], files[j]] = [files[j], files[i]]; } // random order
console.log(`archive: ${files.length} files for ${people} people`);

const t0 = Date.now();
const job = (await app.inject({ method: 'POST', url: '/imports/upload-session', headers: H, payload: { folder_name: 'Archive', total_files: files.length } })).json();
for (let k = 0; k < files.length; k += 20) {
  const chunk = files.slice(k, k + 20);
  const boundary = '----vol' + k;
  const parts: Buffer[] = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n${JSON.stringify(chunk.map((c) => ({ path: c.path, lastModified: c.lm })))}\r\n`)];
  for (const c of chunk) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${path.basename(c.path)}"\r\nContent-Type: application/octet-stream\r\n\r\n`), c.data, Buffer.from('\r\n'));
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  await app.inject({ method: 'POST', url: `/imports/${job.id}/files`, headers: { ...H, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(parts) });
}
const tUpload = Date.now() - t0;
await app.inject({ method: 'POST', url: `/imports/${job.id}/complete`, headers: H, payload: {} });
let j: any;
for (;;) { j = (await app.inject({ method: 'GET', url: `/imports/${job.id}`, headers: H })).json(); if (j.status === 'done') break; await new Promise((r) => setTimeout(r, 500)); }
const tAll = Date.now() - t0;
const persons = (await db.q('SELECT count(*)::int n FROM persons'))[0].n;
console.log(`upload ${(tUpload / 1000).toFixed(1)}s, total ${(tAll / 1000).toFixed(1)}s (${(files.length / (tAll / 1000)).toFixed(1)} files/s)`);
console.log('counts', j.counts, `persons in DB: ${persons} (expected ${people})`);
const dupPairs = (await app.inject({ method: 'GET', url: '/persons/duplicates', headers: H })).json().length;
console.log(`duplicate-people pairs flagged: ${dupPairs}`);

const time = async (label: string, body: any) => {
  const s = Date.now(); const r = (await app.inject({ method: 'POST', url: '/search', headers: H, payload: body })).json();
  console.log(`${label}: ${r.total} results in ${Date.now() - s} ms`);
};
await time('ALL Oracle Fusion SCM + OIC, 7-15 yrs, Bengaluru, facets', { skills: ['Oracle Fusion SCM', 'Oracle Integration Cloud'], skillMode: 'all', expMin: 7, expMax: 15, cities: ['Bengaluru'], facets: true });
await time('ANY Snowflake/Databricks, hybrid', { skills: ['Snowflake', 'Databricks'], skillMode: 'any', workModes: ['hybrid'], facets: true });
await time('keyword "Splunk" free text', { text: 'Splunk', facets: true });
await time('folder tag + role family', { tags: ['folder:AEP'], facets: true });
await app.close(); await db.pool.end();
