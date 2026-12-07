import { q, one } from '../db/index.js';
import { canonicalSkill, findMention } from './skills.js';
import { computeMatch } from './match.js';

export interface SearchQuery {
  skills?: string[];
  skillMode?: 'all' | 'any';
  excludeSkills?: string[];
  countries?: string[];
  states?: string[];
  cities?: string[];
  workModes?: string[];         // remote | hybrid | onsite
  expMin?: number;              // years
  expMax?: number;
  statuses?: string[];          // candidate | active | bench | alumni
  availability?: string[];
  practice?: string;
  text?: string;                // free text over name/headline/resume
  requirementId?: number;       // adds match score + sorts by it
  includeDoNotEngage?: boolean;
  limit?: number;
  offset?: number;
}

export interface KeywordHit { term: string; found: boolean; sections: string[]; snippet?: string }

export function tenureLabel(start?: string | null, today = new Date()): string | null {
  if (!start) return null;
  const s = new Date(start + 'T00:00:00Z');
  const m = Math.max(0, (today.getUTCFullYear() - s.getUTCFullYear()) * 12 + today.getUTCMonth() - s.getUTCMonth());
  const y = Math.floor(m / 12), mo = m % 12;
  return [y ? `${y} yr${y > 1 ? 's' : ''}` : '', mo ? `${mo} mo${mo > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ') || '< 1 mo';
}

export async function searchPersons(input: SearchQuery) {
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const where: string[] = [];

  const terms = (input.skills ?? []).map((s) => s.trim()).filter(Boolean);
  const termCond = (t: string) => {
    const canon = canonicalSkill(t);
    return `(EXISTS (SELECT 1 FROM person_skills ps WHERE ps.person_id = p.id AND lower(ps.skill) = lower(${p(canon)}))
             OR p.resume_text ILIKE ${p(`%${t}%`)} OR p.headline ILIKE ${p(`%${t}%`)})`;
  };
  if (terms.length) where.push(`(${terms.map(termCond).join(input.skillMode === 'any' ? ' OR ' : ' AND ')})`);
  for (const t of input.excludeSkills ?? []) if (t.trim()) where.push(`NOT ${termCond(t.trim())}`);

  const inList = (col: string, vals?: string[]) => {
    const v = (vals ?? []).filter(Boolean);
    if (v.length) where.push(`lower(${col}) = ANY(${p(v.map((x) => x.toLowerCase()))})`);
  };
  inList('p.country', input.countries);
  inList('p.state', input.states);
  inList('p.city', input.cities);
  inList('p.work_mode', input.workModes);
  inList('p.status', input.statuses);
  inList('p.availability', input.availability);
  if (input.practice) where.push(`p.practice = ${p(input.practice)}`);
  if (input.expMin != null) where.push(`p.total_exp_months >= ${p(Math.round(input.expMin * 12))}`);
  if (input.expMax != null) where.push(`p.total_exp_months <= ${p(Math.round(input.expMax * 12))}`);
  if (input.text) where.push(`(p.full_name ILIKE ${p(`%${input.text}%`)} OR p.headline ILIKE $${params.length} OR p.resume_text ILIKE $${params.length} OR p.email ILIKE $${params.length})`);
  if (!input.includeDoNotEngage) where.push(`p.status <> 'do_not_engage'`);

  const sql = `SELECT p.*, count(*) OVER() AS total FROM persons p ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY p.updated_at DESC LIMIT ${input.requirementId ? 500 : Math.min(input.limit ?? 50, 200)} OFFSET ${input.requirementId ? 0 : input.offset ?? 0}`;
  const rows = await q(sql, params);
  const total = rows[0]?.total ?? 0;
  if (!rows.length) return { total: 0, results: [] };

  const ids = rows.map((r) => r.id);
  const skills = await q('SELECT person_id, skill, months FROM person_skills WHERE person_id = ANY($1)', [ids]);
  const jobs = await q('SELECT * FROM employment_entries WHERE person_id = ANY($1) ORDER BY start_date DESC NULLS LAST', [ids]);
  const req = input.requirementId ? await one('SELECT * FROM requirements WHERE id = $1', [input.requirementId]) : null;
  const allTerms = [...new Set([...terms, ...(req ? [...req.must_skills, ...req.nice_skills] : [])])];

  let results = rows.map((r) => {
    const mySkills = skills.filter((s) => s.person_id === r.id);
    const myJobs = jobs.filter((j) => j.person_id === r.id);
    const current = myJobs.find((j) => j.end_date === null) ?? myJobs[0];
    const hits = allTerms.map((t) => keywordHits(t, r, mySkills.map((s) => s.skill), myJobs, current));
    const match = req ? computeMatch(req, r, mySkills.map((s) => s.skill)) : undefined;
    return {
      id: r.id,
      name: r.full_name,
      title: r.headline,
      current_organisation: r.current_org,
      current_designation: r.current_designation,
      current_tenure: tenureLabel(r.current_start),
      current_start: r.current_start,
      employment_type: r.employment_type,
      work_mode: r.work_mode,
      work_mode_verified: !!r.work_mode_verified_at,
      location: [r.city, r.state, r.country].filter(Boolean).join(', '),
      total_exp_years: r.total_exp_months != null ? Number((r.total_exp_months / 12).toFixed(1)) : null,
      status: r.status, availability: r.availability, practice: r.practice, primary_stack: r.primary_stack,
      tags: r.tags, needs_review: r.needs_review,
      keyword_hits: hits,
      matched_terms: hits.filter((h) => h.found).length,
      match_score: match?.score, match_reasons: match?.reasons,
    };
  });

  results.sort((a, b) => (b.match_score ?? 0) - (a.match_score ?? 0) || b.matched_terms - a.matched_terms);
  if (input.requirementId) results = results.slice(input.offset ?? 0, (input.offset ?? 0) + Math.min(input.limit ?? 50, 200));
  return { total, results };
}

function keywordHits(term: string, person: any, skillNames: string[], jobs: any[], current: any): KeywordHit {
  const canon = canonicalSkill(term);
  const sections: string[] = [];
  const inText = (s?: string | null) => !!s && !!findMention(s, canon) || (!!s && s.toLowerCase().includes(term.toLowerCase()));
  if (inText(person.headline)) sections.push('headline');
  if (inText(person.summary)) sections.push('summary');
  if (current && inText(`${current.title ?? ''}\n${current.description ?? ''}`)) sections.push('current role');
  if (jobs.some((j) => j !== current && inText(`${j.title ?? ''}\n${j.description ?? ''}`))) sections.push('past roles');
  if (skillNames.some((s) => s.toLowerCase() === canon.toLowerCase())) sections.push('skills');
  if ((person.certifications ?? []).some((c: string) => inText(c))) sections.push('certifications');
  let snippet: string | undefined;
  const text: string = person.resume_text ?? '';
  const m = findMention(text, canon) ?? (text.toLowerCase().includes(term.toLowerCase()) ? { index: text.toLowerCase().indexOf(term.toLowerCase()), length: term.length } : null);
  if (m) {
    const a = Math.max(0, m.index - 60), b = Math.min(text.length, m.index + m.length + 60);
    snippet = `${a > 0 ? '…' : ''}${text.slice(a, m.index)}[[${text.slice(m.index, m.index + m.length)}]]${text.slice(m.index + m.length, b)}${b < text.length ? '…' : ''}`.replace(/\s+/g, ' ');
    if (!sections.length) sections.push('resume');
  }
  return { term, found: sections.length > 0, sections, snippet };
}
