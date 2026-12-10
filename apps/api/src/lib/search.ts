import { q, one } from '../db/index.js';
import { canonicalSkill, findMention } from './skills.js';
import { computeMatch } from './match.js';
import { locateTerm, type KeywordPlace } from './resumeProfile.js';
import { resumeProfileOf } from './profile.js';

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
  practices?: string[];
  seniorities?: string[];
  roleFamilies?: string[];
  techRoles?: string[];          // technical-role navigator (any of)
  unplaced?: boolean;            // no technical role yet
  includeArchived?: boolean;     // junk archived in the clean-up stays out of search by default
  archivedOnly?: boolean;
  tags?: string[];              // e.g. folder:Oracle, client:Acme (all must match)
  text?: string;                // free text over name/headline/resume
  name?: string;                // name only: every word must appear in the name (or email)
  sort?: 'relevance' | 'experience' | 'recent' | 'name';
  facets?: boolean;             // include counts per practice, role, seniority, city, work mode, availability
  requirementId?: number;       // adds match score + sorts by it
  includeDoNotEngage?: boolean;
  limit?: number;
  offset?: number;
}

export interface KeywordHit { term: string; found: boolean; sections: string[]; snippet?: string; places: KeywordPlace[]; words: string[] }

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
  if (input.practices?.length) where.push(`p.practice = ANY(${p(input.practices)})`);
  if (input.seniorities?.length) where.push(`p.seniority = ANY(${p(input.seniorities)})`);
  if (input.roleFamilies?.length) where.push(`p.role_family = ANY(${p(input.roleFamilies)})`);
  if (input.techRoles?.length) where.push(`p.tech_roles && ${p(input.techRoles)}::text[]`);
  if (input.unplaced) where.push(`p.tech_roles = '{}'`);
  if (input.tags?.length) where.push(`p.tags @> ${p(input.tags)}::text[]`);
  if (input.expMin != null) where.push(`p.total_exp_months >= ${p(Math.round(input.expMin * 12))}`);
  if (input.expMax != null) where.push(`p.total_exp_months <= ${p(Math.round(input.expMax * 12))}`);
  if (input.text) where.push(`(p.full_name ILIKE ${p(`%${input.text}%`)} OR p.headline ILIKE $${params.length} OR p.resume_text ILIKE $${params.length} OR p.email ILIKE $${params.length})`);
  const nameWords = String(input.name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  for (const w of nameWords) where.push(`(p.full_name ILIKE ${p(`%${w}%`)} OR p.email ILIKE $${params.length})`);
  if (!input.includeDoNotEngage) where.push(`p.status <> 'do_not_engage'`);
  if (input.archivedOnly) where.push('p.archived_at IS NOT NULL');
  else if (!input.includeArchived) where.push('p.archived_at IS NULL');

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const nameFirst = nameWords.length ? `(lower(p.full_name) LIKE lower(${p(`${nameWords[0]}%`)})) DESC, lower(p.full_name), p.id` : null;
  const order = nameFirst && (!input.sort || input.sort === 'relevance' || input.sort === 'name') ? nameFirst
    : input.sort === 'experience' ? 'p.total_exp_months DESC NULLS LAST, p.id'
    : input.sort === 'name' ? 'lower(p.full_name), p.id'
    : 'coalesce(p.resume_date, p.updated_at) DESC, p.id DESC';
  const sql = `SELECT p.*, count(*) OVER() AS total FROM persons p ${whereSql}
               ORDER BY ${order} LIMIT ${input.requirementId ? 500 : Math.min(input.limit ?? 50, 200)} OFFSET ${input.requirementId ? 0 : input.offset ?? 0}`;
  const rows = await q(sql, params);
  const total = rows[0]?.total ?? 0;
  const facets = input.facets ? await facetCounts(whereSql, params) : undefined;
  if (!rows.length) return { total: 0, results: [], facets };

  const ids = rows.map((r) => r.id);
  const skills = await q('SELECT person_id, skill, months FROM person_skills WHERE person_id = ANY($1)', [ids]);
  const jobs = await q('SELECT * FROM employment_entries WHERE person_id = ANY($1) ORDER BY start_date DESC NULLS LAST', [ids]);
  const req = input.requirementId ? await one('SELECT * FROM requirements WHERE id = $1', [input.requirementId]) : null;
  // a free-text keyword (not a name or an email) is located in the profile like a skill
  const textTerm = input.text && input.text.trim().length > 1 && !input.text.includes('@') ? input.text.trim() : null;
  const allTerms = [...new Set([...terms, ...(req ? [...req.must_skills, ...req.nice_skills] : []), ...(textTerm ? [textTerm] : [])])];

  let results = rows.map((r) => {
    const mySkills = skills.filter((s) => s.person_id === r.id);
    const myJobs = jobs.filter((j) => j.person_id === r.id);
    const current = myJobs.find((j) => j.end_date === null) ?? myJobs[0];
    const prof = resumeProfileOf(r);
    const hits = allTerms
      .filter((t) => !(t === textTerm && String(r.full_name ?? '').toLowerCase().includes(t.toLowerCase())))  // matched the name: nothing to locate
      .map((t) => keywordHits(t, r, mySkills.map((s) => s.skill), myJobs, current, prof));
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
      role_family: r.role_family, seniority: r.seniority,
      tech_roles: r.tech_roles, profile_headline: r.profile_headline, linkedin_url: r.linkedin_url, quality: r.quality, archived: !!r.archived_at,
      top_skills: mySkills.sort((x, y) => y.months - x.months).slice(0, 6).map((x) => x.skill),
      tags: r.tags, needs_review: r.needs_review,
      keyword_hits: hits,
      highlight: [...new Set(hits.flatMap((h) => h.words))],
      matched_terms: hits.filter((h) => h.found).length,
      match_score: match?.score, match_reasons: match?.reasons,
    };
  });

  if (input.requirementId || (!input.sort || input.sort === 'relevance')) {
    const junk = (r: any) => (r.quality === 'junk' ? 2 : r.quality === 'suspect' ? 1 : 0); // likely junk sinks to the bottom
    results.sort((a, b) => junk(a) - junk(b) || (b.match_score ?? 0) - (a.match_score ?? 0) || b.matched_terms - a.matched_terms);
  }
  if (input.requirementId) results = results.slice(input.offset ?? 0, (input.offset ?? 0) + Math.min(input.limit ?? 50, 200));
  return { total, results, facets };
}

function keywordHits(term: string, person: any, skillNames: string[], jobs: any[], current: any, prof: any): KeywordHit {
  const canon = canonicalSkill(term);
  const { places, words } = locateTerm(term, prof, person, 4);
  const sections = [...new Set(places.map((p) => p.section))];
  // a skill confirmed on the profile (or from the role history) counts even if the wording differs
  if (!sections.includes('skills') && skillNames.some((s) => s.toLowerCase() === canon.toLowerCase())) sections.push('skills');
  if (!prof) {
    const inText = (s?: string | null) => !!s && (!!findMention(s, canon) || s.toLowerCase().includes(term.toLowerCase()));
    if (current && inText(`${current.title ?? ''}\n${current.description ?? ''}`) && !sections.includes('current role')) sections.push('current role');
    if (jobs.some((j) => j !== current && inText(`${j.title ?? ''}\n${j.description ?? ''}`)) && !sections.includes('past roles')) sections.push('past roles');
  }
  if (!words.includes(term) && sections.length) words.push(term);
  return { term, found: sections.length > 0, sections, snippet: places[0]?.snippet, places, words };
}

const FACET_COLS: Record<string, string> = {
  practice: 'p.practice', role_family: 'p.role_family', seniority: 'p.seniority', city: 'p.city',
  work_mode: 'p.work_mode', availability: 'p.availability', status: 'p.status',
};
/** Counts of matching people per value of each facet (top 12), for the filter sidebar. */
async function facetCounts(whereSql: string, params: unknown[]) {
  // one pass over the matching rows, then cheap aggregations
  const cols = Object.entries(FACET_COLS);
  const parts = cols.map(([k, col]) => `(SELECT '${k}' AS facet, ${col.replace('p.', '')}::text AS value, count(*)::int AS n FROM f GROUP BY 2 ORDER BY 3 DESC LIMIT 12)`);
  const folderPart = `(SELECT 'folder' AS facet, t AS value, count(*)::int AS n FROM f, unnest(f.tags) t WHERE t LIKE 'folder:%' GROUP BY t ORDER BY n DESC LIMIT 15)`;
  const rows = await q(`WITH f AS MATERIALIZED (SELECT ${cols.map(([, c]) => c).join(', ')}, p.tags FROM persons p ${whereSql})
    ${parts.join(' UNION ALL ')} UNION ALL ${folderPart}`, params);
  const out: Record<string, { value: string; n: number }[]> = {};
  for (const r of rows) if (r.value !== null) (out[r.facet] ??= []).push({ value: r.value, n: r.n });
  return out;
}
