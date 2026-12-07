/**
 * LinkedIn-style profile built from imported data: headline, About, experience grouped by company with
 * durations, top skills. Rules write it for everyone; AI can rewrite headline and About (facts only).
 */
import { q, one } from '../db/index.js';
import { llmEnabled, llmJson } from './llm.js';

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
  if ((p.certifications ?? []).length) lines.push(`Certified: ${listJoin(p.certifications.slice(0, 4))}.`);
  if (p.work_mode || p.city) lines.push(`Based in ${[p.city, p.state].filter(Boolean).join(', ') || 'India'}${p.work_mode ? `, open to ${p.work_mode} work` : ''}.`);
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
    resume_summary: String(p.summary ?? '').slice(0, 1200) })}`, 1200);
  const headline = String(res.headline ?? '').trim().slice(0, 220), about = String(res.about ?? '').trim().slice(0, 2000);
  if (!headline || !about) throw new Error('AI returned an empty profile');
  await q(`UPDATE persons SET profile_headline = $2, profile_about = $3, profile_source = 'ai' WHERE id = $1`, [personId, headline, about]);
  return { headline, about };
}
