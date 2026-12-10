/**
 * LinkedIn-style profile built from imported data: headline, About, experience grouped by company with
 * durations, top skills. Rules write it for everyone; AI can rewrite headline and About (facts only).
 */
import { q, one } from '../db/index.js';
import { llmEnabled, llmJson } from './llm.js';
import { structureResume, PROFILE_VERSION, type ResumeProfile } from './resumeProfile.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const d = (x: any) => (x ? new Date(x) : null);
export const monthYear = (x: any) => { const t = d(x); return t ? `${MON[t.getUTCMonth()]} ${t.getUTCFullYear()}` : ''; };
export function duration(start: any, end: any, today = new Date()) {
  const s = d(start); if (!s) return '';
  const e = d(end) ?? today;
  const m = Math.max(1, (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth() + 1);
  const y = Math.floor(m / 12), mo = m % 12;
  return [y ? `${y} yr${y > 1 ? 's' : ''}` : '', mo ? `${mo} mo${mo > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ');
}
const years = (m?: number | null) => (m ? (m >= 24 ? `${Math.floor(m / 12)}+ years` : `${Math.round(m / 12 * 10) / 10} years`) : '');
const titleCase = (s: string) => s.replace(/\b([a-z])/g, (c) => c.toUpperCase());

/** Experience grouped by company, LinkedIn style: one company card with its roles. */
export function groupExperience(jobs: any[]) {
  const groups: { company: string; total: string; start: any; end: any; roles: any[] }[] = [];
  for (const j of jobs) {
    const key = String(j.employer ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const last = groups[groups.length - 1];
    const role = { ...j, range: `${monthYear(j.start_date) || '—'} – ${j.end_date ? monthYear(j.end_date) : 'Present'}`, duration: duration(j.start_date, j.end_date) };
    if (last && key && String(last.company).toLowerCase().replace(/[^a-z0-9]/g, '') === key) {
      last.roles.push(role);
      if (j.start_date && (!last.start || new Date(j.start_date) < new Date(last.start))) last.start = j.start_date;
      if (!j.end_date) last.end = null;
    } else groups.push({ company: j.employer ?? 'Company not stated', total: '', start: j.start_date, end: j.end_date, roles: [role] });
  }
  for (const g of groups) g.total = g.roles.length > 1 ? duration(g.start, g.end) : g.roles[0].duration;
  return groups;
}

export async function autoProfile(personId: number) {
  const p = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!p) return null;
  const skills = await q('SELECT skill, months FROM person_skills WHERE person_id = $1 ORDER BY months DESC, confidence DESC, skill LIMIT 12', [personId]);
  const jobs = await q('SELECT employer, title, start_date, end_date FROM employment_entries WHERE person_id = $1 ORDER BY end_date DESC NULLS FIRST, start_date DESC NULLS LAST', [personId]);
  const role = p.current_designation || p.tech_roles?.[0] || jobs[0]?.title || p.headline;
  const top = (p.primary_stack?.length ? p.primary_stack : skills.map((s) => s.skill)).slice(0, 4);
  const exp = years(p.total_exp_months);
  const headline = [role ? titleCase(String(role)) + (p.current_org ? ` at ${p.current_org}` : '') : null, top.length ? top.join(' · ') : null, exp ? `${exp} experience` : null]
    .filter(Boolean).join(' | ').slice(0, 220) || null;
  const employers = [...new Set(jobs.map((j) => j.employer).filter(Boolean))];
  const lines: string[] = [];
  const lead = [p.seniority && p.seniority !== 'Mid' ? p.seniority : null, p.tech_roles?.[0] ?? (role ? titleCase(String(role)) : 'IT professional')].filter(Boolean).join(' ');
  lines.push(`${lead}${exp ? ` with ${exp} of experience` : ''}${employers.length ? ` across ${listJoin(employers.slice(0, 4))}${employers.length > 4 ? ' and others' : ''}` : ''}.`);
  if (p.current_org) lines.push(`Currently ${p.current_designation ? `${p.current_designation} at ` : 'at '}${p.current_org}${p.current_start ? ` since ${monthYear(p.current_start)}` : ''}.`);
  const deep = skills.filter((s) => s.months >= 12).slice(0, 6).map((s) => `${s.skill} (${years(s.months)})`);
  if (deep.length) lines.push(`Hands-on with ${listJoin(deep)}.`);
  else if (skills.length) lines.push(`Skills include ${listJoin(skills.slice(0, 8).map((s) => s.skill))}.`);
  // what the AI writer added, from the resume itself: recent projects and clients, the degree
  const rp = resumeProfileOf(p);
  const projects = (rp?.experience ?? []).flatMap((r) => r.projects.map((x) => ({ ...x, employer: r.employer }))).concat((rp?.projects ?? []) as any[])
    .filter((x: any) => x.name && x.name.length < 70).slice(0, 3);
  const clients = [...new Set(projects.map((x: any) => x.client).filter(Boolean))] as string[];
  if (projects.length) lines.push(`Recent projects include ${listJoin(projects.map((x: any) => x.name))}${clients.length ? ` for ${listJoin(clients)}` : ''}.`);
  if ((p.certifications ?? []).length) lines.push(`Certified: ${listJoin(p.certifications.slice(0, 4))}.`);
  const degree = (rp?.education ?? (p.education ?? []).map((e: any) => e.text))[0];
  if (degree && lines.length < 5) lines.push(`Education: ${String(degree).replace(/\s+/g, ' ').replace(/[.\s]+$/, '')}.`);
  if ((p.work_mode || p.city) && lines.length < 6) lines.push(`Based in ${[p.city, p.state].filter(Boolean).join(', ') || 'India'}${p.work_mode ? `, open to ${p.work_mode} work` : ''}.`);
  return { headline, about: lines.join(' ') };
}
const listJoin = (a: string[]) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

/** Refresh the generated profile unless it was written by AI or edited by a person. */
export async function refreshProfile(personId: number, force = false) {
  const p = await one('SELECT profile_source FROM persons WHERE id = $1', [personId]);
  if (!p || (!force && (p.profile_source === 'ai' || p.profile_source === 'edited'))) return;
  const g = await autoProfile(personId);
  if (g) await q(`UPDATE persons SET profile_headline = $2, profile_about = $3, profile_source = 'auto' WHERE id = $1`, [personId, g.headline, g.about]);
}

export async function aiProfile(personId: number) {
  if (!llmEnabled()) throw new Error('AI is not configured (ANTHROPIC_API_KEY)');
  const p = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!p) throw new Error('Person not found');
  const jobs = await q(`SELECT employer, title, to_char(start_date, 'Mon YYYY') AS s, coalesce(to_char(end_date, 'Mon YYYY'), 'Present') AS e, left(description, 600) AS d
    FROM employment_entries WHERE person_id = $1 ORDER BY start_date DESC NULLS LAST LIMIT 8`, [personId]);
  const skills = await q('SELECT skill, months FROM person_skills WHERE person_id = $1 ORDER BY months DESC LIMIT 20', [personId]);
  const res: any = await llmJson(`Write a LinkedIn-style headline (max 200 characters, "Role | key skills | years" style) and an About section
(3-5 sentences, first person is NOT used: write in third person, no buzzwords, no invented facts, numbers only if given) for this candidate.
Use only the facts below.
Return {"headline":string,"about":string}

${JSON.stringify({ name: p.full_name, current: [p.current_designation, p.current_org].filter(Boolean).join(' at '), years: p.total_exp_months ? +(p.total_exp_months / 12).toFixed(1) : null,
    roles: p.tech_roles, city: p.city, certifications: p.certifications, education: (p.education ?? []).map((e: any) => e.text), jobs, skills: skills.map((s) => `${s.skill}${s.months ? ` (${Math.round(s.months / 12 * 10) / 10}y)` : ''}`),
    resume_summary: String(p.summary ?? '').slice(0, 1200) })}`, 1200, { feature: 'profile_writer', person_id: personId });
  const headline = String(res.headline ?? '').trim().slice(0, 220), about = String(res.about ?? '').trim().slice(0, 2000);
  if (!headline || !about) throw new Error('AI returned an empty profile');
  await q(`UPDATE persons SET profile_headline = $2, profile_about = $3, profile_source = 'ai' WHERE id = $1`, [personId, headline, about]);
  return { headline, about };
}

// ---------------------------------------------------------------- the whole resume as a profile

/** Structured profile for a person row, rebuilt when missing or when the resume text it came from changed. */
export function resumeProfileOf(p: { resume_text?: string | null; resume_profile?: any; full_name?: string | null }): ResumeProfile | null {
  const text = p.resume_text ?? '';
  if (p.resume_profile?.edited) return p.resume_profile;
  if (!text.trim()) return null;
  const cur = p.resume_profile;
  if (cur?.edited) return cur;                     // edited in the app: never rebuilt over
  if (cur && cur.v === PROFILE_VERSION && cur.len === text.length) return cur;
  return { ...structureResume(text, p.full_name), len: text.length } as ResumeProfile;
}
export async function buildResumeProfile(personId: number) {
  const p = await one('SELECT id, full_name, resume_text, resume_profile FROM persons WHERE id = $1', [personId]);
  if (!p) return null;
  const prof = resumeProfileOf(p);
  if (prof !== p.resume_profile) {
    await q('UPDATE persons SET resume_profile = $2 WHERE id = $1', [personId, prof ? JSON.stringify(prof) : null]);
    if (prof) await repairMisreadJobs(personId, prof);
  }
  return prof;
}
/** Backfill: every person whose structured profile is missing or out of date. */
export async function buildAllResumeProfiles(progress?: (p: any) => Promise<void>) {
  const ids = (await q(`SELECT id FROM persons WHERE resume_text IS NOT NULL AND (resume_profile IS NULL OR (resume_profile->>'v')::int IS DISTINCT FROM $1
    OR (resume_profile->>'len')::int IS DISTINCT FROM length(resume_text)) ORDER BY id`, [PROFILE_VERSION])).map((r) => r.id);
  let done = 0;
  for (const id of ids) { await buildResumeProfile(id); if (++done % 200 === 0) await progress?.({ done, total: ids.length }); }
  return { built: done };
}

const mon = (d: any) => (d ? (d instanceof Date ? d.toISOString() : String(d)).slice(0, 7) : '');
const orgKey = (s?: string | null) => String(s ?? '').toLowerCase().replace(/\b(pvt|private|ltd|limited|inc|llp|india)\b/g, '').replace(/[^a-z0-9]/g, '').slice(0, 10);
/**
 * Work history for the profile: the cleaned employment entries, each carrying the full detail of the matching role
 * in the resume (responsibilities, projects, environment). Roles the resume has but the entries miss are added.
 */
export function experienceWithDetails(jobs: any[], resume: ResumeProfile | null) {
  const roles = resume?.experience ?? [];
  const used = new Set<number>();
  const pick = (j: any) => {
    let i = roles.findIndex((r, k) => !used.has(k) && r.start && mon(r.start) === mon(j.start_date) && (!orgKey(j.employer) || !orgKey(r.employer) || orgKey(r.employer) === orgKey(j.employer) || mon(r.end) === mon(j.end_date)));
    if (i < 0) i = roles.findIndex((r, k) => !used.has(k) && orgKey(r.employer) && orgKey(r.employer) === orgKey(j.employer));
    if (i < 0) return null;
    used.add(i);
    return roles[i];
  };
  // work history edited in the app: exactly what was saved, nothing added from the resume
  const curated = jobs.some((j) => j.details);
  const out: any[] = jobs.map((j) => {
    const r = pick(j);
    if (j.details) return { ...j, details: { lines: j.details.lines ?? [], projects: j.details.projects ?? [], technologies: j.details.technologies ?? [] } };
    return r ? { ...j, details: { lines: r.lines, projects: r.projects, technologies: r.technologies } } : { ...j };
  }).filter((j) => curated || j.details || !roles.length); // the resume's own roles win over entries an older import misread
  roles.forEach((r, k) => {
    if (curated || used.has(k) || (!r.title && !r.employer)) return;
    out.push({ id: `r${k}`, employer: r.employer, title: r.title ?? r.header, start_date: r.start, end_date: r.end, location: r.location,
      details: { lines: r.lines, projects: r.projects, technologies: r.technologies } });
  });
  const t = (x: any) => (x ? new Date(x).getTime() : 0);
  return out.sort((a, b) => (a.end_date === null || a.end_date === undefined ? 1 : 0) === (b.end_date == null ? 1 : 0)
    ? t(b.start_date) - t(a.start_date) : (b.end_date == null ? 1 : 0) - (a.end_date == null ? 1 : 0));
}

/** Older imports read project blocks ("Project #2: …", "Duration: …") as jobs: rebuild those people's work history from the resume's roles. */
async function repairMisreadJobs(personId: number, prof: ResumeProfile) {
  const jobs = await q('SELECT title, employer FROM employment_entries WHERE person_id = $1', [personId]);
  const bad = jobs.some((j) => /^(project\b|duration|period|client|role\b|team size|environment)/i.test(String(j.title ?? '')) || /^(duration|period|client|environment|project\b)/i.test(String(j.employer ?? '')));
  const roles = prof.experience.filter((r) => r.start && (r.title || r.employer));
  if (!bad || !roles.length) return;
  await q('DELETE FROM employment_entries WHERE person_id = $1', [personId]);
  for (const r of roles) await q(`INSERT INTO employment_entries (person_id, employer, title, start_date, end_date, location, description) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [personId, r.employer ?? null, r.title ?? null, r.start, r.end ?? null, r.location ?? null, r.lines.join('\n')]);
  const cur = roles.find((r) => !r.end) ?? roles[0];
  await q(`UPDATE persons SET current_org = $2, current_designation = $3, current_start = $4 WHERE id = $1`, [personId, cur.employer ?? null, cur.title ?? null, cur.start]);
  await refreshProfile(personId);
}
