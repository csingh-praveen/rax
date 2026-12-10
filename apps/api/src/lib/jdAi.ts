/**
 * Read a job description with AI (on request, uses credits). The rule-based reading is the base; AI fills in and
 * corrects it, and skills are kept only if they are in the JD text. Both readings are kept for the learned rules.
 */
import { parseJD, type ParsedJD } from './parser.js';
import { llmJson } from './llm.js';
import { canonicalSkill, findSkills } from './skills.js';
import { recordExample } from './learned.js';

export async function aiParseJD(jd: string, requirementId?: number): Promise<ParsedJD & { ai: true; ai_added: string[] }> {
  const base = parseJD(jd);
  const j: any = await llmJson(`Read this job description and return JSON exactly like:
{"title": string|null, "must_skills": [string], "nice_skills": [string], "exp_min": number|null, "exp_max": number|null,
 "work_mode": "remote"|"hybrid"|"onsite"|null, "locations": [{"city": string|null, "state": string|null, "country": string|null}],
 "work_shift": "general"|"uk"|"us"|"night"|"australia"|"middle_east"|null, "work_start": "HH:MM"|null, "work_end": "HH:MM"|null,
 "work_timezone": string|null, "work_days": string|null, "work_timing_notes": string|null}
Skills: specific technologies, tools and certifications only (no "communication"), named as in the JD, most important first; must-have vs nice-to-have as the JD says.
Use only what the JD states; null when absent.
JD:
${String(jd).slice(0, 12000)}`, 1500, { feature: 'jd_parsing', requirement_id: requirementId });
  const lower = jd.toLowerCase();
  const inJd = (s: string) => lower.includes(s.toLowerCase()) || findSkills(jd).includes(canonicalSkill(s));
  const skills = (a: any) => (Array.isArray(a) ? a.map((s) => canonicalSkill(String(s))).filter((s) => s && inJd(s)) : []);
  const must = [...new Set([...skills(j.must_skills), ...base.must_skills])];
  const nice = [...new Set([...skills(j.nice_skills), ...base.nice_skills])].filter((s) => !must.includes(s));
  const num = (v: any, d?: number) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : d);
  const time = (v: any, d?: string) => (/^\d{2}:\d{2}$/.test(String(v ?? '')) ? String(v) : d);
  const out = {
    ...base,
    title: j.title ?? base.title, must_skills: must, nice_skills: nice,
    exp_min: num(j.exp_min, base.exp_min), exp_max: num(j.exp_max, base.exp_max),
    work_mode: ['remote', 'hybrid', 'onsite'].includes(j.work_mode) ? j.work_mode : base.work_mode,
    locations: Array.isArray(j.locations) && j.locations.length ? j.locations : base.locations,
    work_shift: j.work_shift ?? base.work_shift, work_start: time(j.work_start, base.work_start), work_end: time(j.work_end, base.work_end),
    work_timezone: j.work_timezone ?? base.work_timezone, work_days: j.work_days ?? base.work_days, work_timing_notes: j.work_timing_notes ?? base.work_timing_notes,
    ai: true as const, ai_added: [...must, ...nice].filter((s) => !base.must_skills.includes(s) && !base.nice_skills.includes(s)),
  };
  await recordExample('jd_parse', null, 'ai', { rules: { must: base.must_skills, nice: base.nice_skills, exp: [base.exp_min, base.exp_max] }, ai: { must, nice, exp: [out.exp_min, out.exp_max] }, title: out.title });
  return out;
}
