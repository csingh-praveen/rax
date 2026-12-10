/**
 * Duplicate detection and merging for the candidate database.
 *
 * 1. Blocking: cheap SQL finds candidate pairs that share an email, phone, LinkedIn, PAN or a similar name.
 * 2. Scoring: each pair is compared on identifiers, name, employers (with dates), titles, skills, education
 *    and location; conflicting identifiers (different PAN / LinkedIn) pull the score down hard.
 * 3. Review: built-in rules read both careers and say same / different / unsure for every pair (free);
 *    AI can give a second opinion on request.
 * 4. Clusters: pairs join into groups so three copies of one person merge in one step.
 * 5. Merge: a field-by-field plan (newest resume wins, nothing is thrown away: extra emails and phones are
 *    kept, jobs are de-duplicated, skills keep the longest experience) that can be previewed and adjusted.
 */
import { q, one, pool } from '../db/index.js';
import { llmEnabled, llmJson } from './llm.js';
import { learnedPairVerdict, learnedAlias, refreshLearned, recordExample } from './learned.js';
import { refreshTags } from './ingest.js';

// ---------------------------------------------------------------- normalisers
const HONORIFIC = /^(mr|mrs|ms|miss|dr|er|prof|shri|smt|sri)\.?$/;
export function nameTokens(name: string | null | undefined): string[] {
  return String(name ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z\s]/g, ' ')
    .split(/\s+/).filter((t) => t && !HONORIFIC.test(t));
}
/** 0..1: tokens match exactly or as initials ("R. K. Sharma" ~ "Rahul Kumar Sharma"), order-free. */
export function nameSimilarity(a: string, b: string): number {
  const A = nameTokens(a), B = nameTokens(b);
  if (!A.length || !B.length) return 0;
  const [short, long] = A.length <= B.length ? [A, B] : [B, A];
  const used = new Set<number>();
  let score = 0;
  for (const t of short) {
    let best = -1, bestScore = 0;
    long.forEach((u, i) => {
      if (used.has(i)) return;
      const s = t === u ? 1 : (t.length === 1 || u.length === 1) && t[0] === u[0] ? 0.7 : lev(t, u) <= (Math.min(t.length, u.length) > 5 ? 2 : 1) ? 0.85 : 0;
      if (s > bestScore) { bestScore = s; best = i; }
    });
    if (best >= 0) { used.add(best); score += bestScore; }
  }
  // unmatched extra tokens (middle names) cost a little
  return score / short.length - Math.max(0, long.length - short.length) * 0.05;
}
function lev(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export const phone10 = (p?: string | null) => { const d = String(p ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : null; };
export const normEmail = (e?: string | null) => {
  const m = String(e ?? '').trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
  if (!m) return null;
  let [, user, domain] = m;
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') user = user.replace(/\./g, '').replace(/\+.*$/, '');
  return `${user}@${domain}`;
};
export const linkedinSlug = (u?: string | null) => String(u ?? '').toLowerCase().match(/linkedin\.com\/in\/([^/?#\s]+)/)?.[1]?.replace(/-[0-9a-f]{6,}$/, '') ?? null;
const ORG_NOISE = /\b(private|pvt|ltd|limited|llp|llc|inc|corp|corporation|company|co|technologies|technology|tech|solutions|services|systems|software|consulting|consultancy|india|global|group|the|it)\b/g;
export const normOrg = (o?: string | null) => String(o ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(ORG_NOISE, ' ').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- profile loading
interface Profile {
  id: number; full_name: string; emails: string[]; phones: string[]; linkedin: string | null; pan: string | null;
  city: string | null; current_org: string | null; current_designation: string | null; total_exp_months: number | null;
  resume_date: string | null; updated_at: string; status: string; docs: number; placements: number;
  jobs: { employer: string; org: string; title: string | null; start: number | null; end: number | null }[];
  skills: Set<string>; education: string[]; certifications: string[]; folders: Set<string>; basis: string | null;
}
const monthIndex = (d: any) => (d ? new Date(d).getUTCFullYear() * 12 + new Date(d).getUTCMonth() : null);

export async function loadProfiles(ids: number[]): Promise<Map<number, Profile>> {
  if (!ids.length) return new Map();
  const [persons, jobs, skills, docs, pls] = await Promise.all([
    q(`SELECT id, full_name, email, phone, alt_emails, alt_phones, linkedin_url, pan, city, current_org, current_designation, total_exp_months,
         resume_date, updated_at, status, education, certifications, profile_basis FROM persons WHERE id = ANY($1)`, [ids]),
    q('SELECT person_id, employer, title, start_date, end_date FROM employment_entries WHERE person_id = ANY($1)', [ids]),
    q('SELECT person_id, lower(skill) AS skill FROM person_skills WHERE person_id = ANY($1)', [ids]),
    q('SELECT person_id, count(*)::int AS n, array_remove(array_agg(DISTINCT role_folder), NULL) AS folders FROM documents WHERE person_id = ANY($1) GROUP BY person_id', [ids]),
    q(`SELECT person_id, count(*)::int AS n FROM placements WHERE person_id = ANY($1) AND status <> 'ended' GROUP BY person_id`, [ids]),
  ]);
  const out = new Map<number, Profile>();
  for (const p of persons) {
    out.set(p.id, {
      id: p.id, full_name: p.full_name,
      emails: [...new Set([p.email, ...(p.alt_emails ?? [])].map(normEmail).filter(Boolean) as string[])],
      phones: [...new Set([p.phone, ...(p.alt_phones ?? [])].map(phone10).filter(Boolean) as string[])],
      linkedin: linkedinSlug(p.linkedin_url), pan: p.pan ? String(p.pan).toUpperCase() : null,
      city: p.city, current_org: p.current_org, current_designation: p.current_designation, total_exp_months: p.total_exp_months,
      resume_date: p.resume_date, updated_at: p.updated_at, status: p.status, docs: 0, placements: 0, jobs: [], skills: new Set(),
      education: (p.education ?? []).map((e: any) => String(e.text ?? e.institution ?? '').toLowerCase()).filter(Boolean),
      certifications: p.certifications ?? [], folders: new Set(), basis: p.profile_basis ?? null,
    });
  }
  for (const j of jobs) out.get(j.person_id)?.jobs.push({ employer: j.employer ?? '', org: normOrg(j.employer), title: j.title, start: monthIndex(j.start_date), end: monthIndex(j.end_date) ?? monthIndex(new Date()) });
  for (const s of skills) out.get(s.person_id)?.skills.add(s.skill);
  for (const d of docs) { const p = out.get(d.person_id); if (p) { p.docs = d.n; p.folders = new Set(d.folders ?? []); } }
  for (const d of pls) { const p = out.get(d.person_id); if (p) p.placements = d.n; }
  return out;
}

// ---------------------------------------------------------------- pair scoring
export interface PairScore { score: number; reasons: string[]; conflicts: string[] }

export function scorePair(a: Profile, b: Profile): PairScore {
  const reasons: string[] = [], conflicts: string[] = [];
  let s = 0;
  const shared = (x: string[], y: string[]) => x.some((v) => y.includes(v));
  if (a.pan && b.pan) { if (a.pan === b.pan) { s += 60; reasons.push('same PAN'); } else { s -= 70; conflicts.push('different PAN'); } }
  if (a.linkedin && b.linkedin) { if (a.linkedin === b.linkedin) { s += 50; reasons.push('same LinkedIn'); } else { s -= 35; conflicts.push('different LinkedIn profiles'); } }
  const sameEmail = shared(a.emails, b.emails), samePhone = shared(a.phones, b.phones);
  if (sameEmail) { s += 45; reasons.push('same email'); }
  if (samePhone) { s += 40; reasons.push('same phone'); }
  if (!sameEmail && !samePhone && a.emails.length && b.emails.length && a.phones.length && b.phones.length) { s -= 12; conflicts.push('different email and phone'); }
  // the same role folder: a repurposed copy and its original, or one candidate filed twice for the same JD
  if ([...a.folders].some((f) => b.folders.has(f))) { s += 10; reasons.push('same role folder'); }
  // a repurposed copy has no contact details of its own: missing ones are not a conflict


  const ns = nameSimilarity(a.full_name, b.full_name);
  if (ns >= 0.98) { s += 25; reasons.push('same name'); }
  else if (ns >= 0.8) { s += 17; reasons.push('very similar name'); }
  else if (ns >= 0.65) { s += 8; reasons.push('similar name'); }
  else if (ns < 0.5) { s -= 25; conflicts.push('different names'); }

  // employers, with overlapping dates when known
  const orgsA = new Set(a.jobs.map((j) => j.org).filter(Boolean)), orgsB = new Set(b.jobs.map((j) => j.org).filter(Boolean));
  if (a.current_org) orgsA.add(normOrg(a.current_org));
  if (b.current_org) orgsB.add(normOrg(b.current_org));
  const commonOrgs = [...orgsA].filter((o) => o && (orgsB.has(o) || [...orgsB].some((p) => sameCompany(o, p))));
  if (commonOrgs.length >= 3) { s += 30; reasons.push(`${commonOrgs.length} same employers`); }
  else if (commonOrgs.length === 2) { s += 24; reasons.push('2 same employers'); }
  else if (commonOrgs.length === 1) { s += 12; reasons.push('same employer'); }
  let overlapJobs = 0;
  for (const ja of a.jobs) for (const jb of b.jobs) {
    if (!ja.org || !jb.org || ja.start == null || jb.start == null || !(ja.org === jb.org || sameCompany(ja.org, jb.org))) continue;
    if (Math.abs(ja.start - jb.start) <= 2) overlapJobs++;
  }
  if (overlapJobs) { s += Math.min(24, overlapJobs * 10); reasons.push(overlapJobs > 1 ? `${overlapJobs} jobs with the same joining dates` : 'same joining dates'); }
  if (orgsA.size >= 2 && orgsB.size >= 2 && !commonOrgs.length) { s -= 15; conflicts.push('no employer in common'); }

  // skills, education, location, experience
  if (a.skills.size && b.skills.size) {
    const inter = [...a.skills].filter((x) => b.skills.has(x)).length;
    const j = inter / new Set([...a.skills, ...b.skills]).size;
    if (j >= 0.6) { s += 10; reasons.push('same skill set'); } else if (j >= 0.35) s += 5;
  }
  if (a.education.length && b.education.length && a.education.some((e) => b.education.some((f) => e.slice(0, 25) && f.includes(e.slice(0, 25))))) { s += 8; reasons.push('same education'); }
  if (a.city && b.city) { if (a.city.toLowerCase() === b.city.toLowerCase()) { s += 4; } }
  if (a.total_exp_months != null && b.total_exp_months != null) {
    const ageGap = Math.abs((monthIndex(a.resume_date) ?? 0) - (monthIndex(b.resume_date) ?? 0));
    if (Math.abs(a.total_exp_months - b.total_exp_months) > ageGap + 36) { s -= 10; conflicts.push('experience does not line up'); }
  }
  return { score: Math.max(0, Math.min(100, Math.round(s))), reasons, conflicts };
}

// ---------------------------------------------------------------- scanning
/** Candidate pairs from cheap keys. With `onlyIds`, pairs touching those people only (after an import). */
async function candidatePairs(onlyIds?: number[]): Promise<[number, number][]> {
  const scope = onlyIds?.length ? 'AND (a.id = ANY($1) OR b.id = ANY($1))' : '';
  const params = onlyIds?.length ? [onlyIds] : [];
  await q(`SELECT set_limit(0.55)`);
  const rows = await q(`
    WITH k AS (
      SELECT id, 'e:' || lower(e) AS key FROM persons, unnest(array_append(alt_emails, email)) e WHERE archived_at IS NULL AND e IS NOT NULL AND e <> ''
      UNION SELECT id, 'p:' || right(regexp_replace(ph, '\\D', '', 'g'), 10) FROM persons, unnest(array_append(alt_phones, phone)) ph
        WHERE archived_at IS NULL AND ph IS NOT NULL AND length(regexp_replace(ph, '\\D', '', 'g')) >= 10
      UNION SELECT id, 'l:' || lower(substring(linkedin_url from 'linkedin\\.com/in/([^/?#]+)')) FROM persons WHERE archived_at IS NULL AND linkedin_url ~* 'linkedin\\.com/in/'
      UNION SELECT id, 'n:' || upper(pan) FROM persons WHERE archived_at IS NULL AND pan IS NOT NULL AND pan <> ''
    )
    SELECT DISTINCT least(a.id, b.id) AS a, greatest(a.id, b.id) AS b FROM k a JOIN k b ON a.key = b.key AND a.id < b.id WHERE true ${scope}
    UNION
    SELECT a.id, b.id FROM persons a JOIN persons b ON b.id > a.id AND a.full_name % b.full_name WHERE a.archived_at IS NULL AND b.archived_at IS NULL ${scope}
    LIMIT 200000`, params);
  return rows.map((r) => [r.a, r.b]);
}

export async function scanDuplicates(onlyIds?: number[], opts: { reconsiderDismissed?: boolean; redoAi?: boolean } = {}) {
  if (opts.reconsiderDismissed) await q(`UPDATE dedupe_pairs SET status = 'open', updated_at = now() WHERE status = 'dismissed'`);
  if (opts.redoAi) await q(`UPDATE dedupe_pairs SET ai_verdict = NULL, ai_confidence = NULL, ai_reason = NULL, verdict_by = NULL WHERE status = 'open'`);
  const started = (await one('SELECT now() AS t'))!.t;
  const pairs = await candidatePairs(onlyIds);
  let stored = 0;
  for (let i = 0; i < pairs.length; i += 500) {
    const chunk = pairs.slice(i, i + 500);
    const profiles = await loadProfiles([...new Set(chunk.flat())]);
    const values: any[] = [];
    for (const [a, b] of chunk) {
      const pa = profiles.get(a), pb = profiles.get(b);
      if (!pa || !pb) continue;
      const r = scorePair(pa, pb);
      if (r.score < 45) continue;
      values.push([a, b, r.score, JSON.stringify(r.reasons), JSON.stringify(r.conflicts)]);
    }
    for (const v of values) {
      await q(`INSERT INTO dedupe_pairs (a, b, score, reasons, conflicts) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (a, b) DO UPDATE SET score = EXCLUDED.score, reasons = EXCLUDED.reasons, conflicts = EXCLUDED.conflicts, updated_at = now(),
          ai_verdict = CASE WHEN dedupe_pairs.verdict_by = 'rules' THEN NULL ELSE dedupe_pairs.ai_verdict END,
          verdict_by = CASE WHEN dedupe_pairs.verdict_by = 'rules' THEN NULL ELSE dedupe_pairs.verdict_by END
        WHERE dedupe_pairs.status = 'open'`, v);
      stored++;
    }
  }
  // pairs whose people changed so they no longer look alike drop out
  if (!onlyIds) await q(`DELETE FROM dedupe_pairs WHERE status = 'open' AND updated_at < $1 AND (ai_verdict IS NULL OR verdict_by = 'rules')`, [started]);
  return { candidates: pairs.length, flagged: stored };
}

// ---------------------------------------------------------------- built-in review (the rules the AI review used)
/**
 * Same or different person, from the facts on both records:
 *  - identical email / phone / LinkedIn / PAN = same (unless another identifier clearly conflicts or the names differ);
 *  - the same run of employers with matching joining dates = same;
 *  - different PAN or LinkedIn, no employer in common across the whole career, or two careers that cannot both be
 *    true (full-time at different companies over the same long stretch) = different;
 *  - a name alone is never enough: unsure.
 */
/** The evidence about a pair that the review rules (and the learned model) weigh. */
export function pairFacts(a: Profile, b: Profile) {
  const ns = nameSimilarity(a.full_name, b.full_name);
  const shared = (x: string[], y: string[]) => x.some((v) => y.includes(v));
  const sameEmail = shared(a.emails, b.emails), samePhone = shared(a.phones, b.phones);
  const samePan = !!a.pan && a.pan === b.pan, diffPan = !!a.pan && !!b.pan && a.pan !== b.pan;
  const sameLi = !!a.linkedin && a.linkedin === b.linkedin, diffLi = !!a.linkedin && !!b.linkedin && a.linkedin !== b.linkedin;
  const orgsA = new Set(a.jobs.map((j) => j.org).filter(Boolean)), orgsB = new Set(b.jobs.map((j) => j.org).filter(Boolean));
  const common = [...orgsA].filter((o) => orgsB.has(o) || [...orgsB].some((p) => sameCompany(o, p)));
  let sameDates = 0;
  for (const ja of a.jobs) for (const jb of b.jobs) {
    if (!ja.org || !jb.org || ja.start == null || jb.start == null) continue;
    if ((ja.org === jb.org || sameCompany(ja.org, jb.org)) && Math.abs(ja.start - jb.start) <= 2) sameDates++;
  }
  let clash = 0;
  for (const ja of a.jobs) for (const jb of b.jobs) {
    if (!ja.org || !jb.org || ja.start == null || jb.start == null || ja.end == null || jb.end == null) continue;
    if (ja.org === jb.org || sameCompany(ja.org, jb.org) || orgsB.has(ja.org) || orgsA.has(jb.org)) continue;
    if (Math.min(ja.end, jb.end) - Math.max(ja.start, jb.start) >= 18) clash++;
  }
  const skillsA = a.skills, skillsB = b.skills;
  const inter = [...skillsA].filter((x) => skillsB.has(x)).length, uni = new Set([...skillsA, ...skillsB]).size;
  const eduA = a.education.map((e) => e.toLowerCase().replace(/[^a-z]/g, '').slice(0, 24)), eduB = b.education.map((e) => e.toLowerCase().replace(/[^a-z]/g, '').slice(0, 24));
  return {
    ns, sameEmail, samePhone, samePan, diffPan, sameLi, diffLi, common: common.length, sameDates, clash,
    orgsA: orgsA.size, orgsB: orgsB.size, skillJaccard: uni ? inter / uni : 0, sameEdu: eduA.some((e) => e && eduB.includes(e)),
    sameCity: !!a.city && !!b.city && a.city.toLowerCase() === b.city.toLowerCase(), expDiff: a.total_exp_months != null && b.total_exp_months != null ? Math.abs(a.total_exp_months - b.total_exp_months) : null,
  };
}
export type PairFacts = ReturnType<typeof pairFacts>;
/** Numbers for the learned model, all scaled to about 0..1. */
export function pairVector(f: PairFacts): number[] {
  return [f.ns, +f.sameEmail, +f.samePhone, +f.samePan, +f.diffPan, +f.sameLi, +f.diffLi, Math.min(f.common, 4) / 4, Math.min(f.sameDates, 3) / 3, Math.min(f.clash, 2) / 2,
    f.orgsA >= 2 && f.orgsB >= 2 && !f.common ? 1 : 0, f.skillJaccard, +f.sameEdu, +f.sameCity, f.expDiff == null ? 0.5 : Math.min(f.expDiff, 60) / 60];
}
export const PAIR_FEATURES = ['name similarity', 'same email', 'same phone', 'same PAN', 'different PAN', 'same LinkedIn', 'different LinkedIn', 'employers in common',
  'jobs with the same joining date', 'careers that clash', 'no employer in common', 'skills in common', 'same education', 'same city', 'difference in experience'];

/**
 * Same or different person, from the facts on both records:
 *  - identical email / phone / LinkedIn / PAN = same (unless another identifier clearly conflicts or the names differ);
 *  - the same run of employers with matching joining dates = same;
 *  - different PAN or LinkedIn, no employer in common across the whole career, or two careers that cannot both be
 *    true (full-time at different companies over the same long stretch) = different;
 *  - a name alone is never enough: unsure.
 * When those rules are unsure, the model learned from earlier AI and human decisions decides if it is confident.
 */
export function ruleVerdict(a: Profile, b: Profile, useLearned = true): { verdict: 'same' | 'different' | 'unsure'; confidence: number; reason: string; learned?: boolean } {
  const f = pairFacts(a, b);
  const v = handVerdict(f);
  if (v.verdict !== 'unsure' || !useLearned) return v;
  const m = learnedPairVerdict(pairVector(f));
  return m ?? v;
}
function handVerdict(f: PairFacts): { verdict: 'same' | 'different' | 'unsure'; confidence: number; reason: string } {
  const { ns, sameEmail, samePhone, samePan, diffPan, sameLi, diffLi, sameDates, clash } = f;
  const common = f.common;
  if (diffPan) return { verdict: 'different', confidence: 0.95, reason: 'Different PAN numbers.' };
  const ids = [samePan && 'PAN', sameLi && 'LinkedIn', sameEmail && 'email', samePhone && 'phone'].filter(Boolean) as string[];
  if (ids.length) {
    if (diffLi && !sameEmail && !samePhone) return { verdict: 'unsure', confidence: 0.5, reason: `Same ${ids.join(' and ')} but different LinkedIn profiles.` };
    if (ns < 0.5 && !samePan && !sameLi) return { verdict: 'unsure', confidence: 0.5, reason: `Same ${ids.join(' and ')} but different names (a shared or agency contact?).` };
    return { verdict: 'same', confidence: ids.length > 1 || samePan || sameLi ? 0.95 : 0.85, reason: `Same ${ids.join(' and ')}${ns >= 0.8 ? ' and name' : ''}.` };
  }
  if (diffLi) return { verdict: 'different', confidence: 0.85, reason: 'Different LinkedIn profiles.' };
  if (sameDates >= 2 && ns >= 0.65) return { verdict: 'same', confidence: sameDates >= 3 ? 0.9 : 0.8, reason: `${sameDates} jobs at the same employers with the same joining dates.` };
  if (common >= 3 && ns >= 0.8 && !clash) return { verdict: 'same', confidence: 0.75, reason: `The same run of ${common} employers and the same name.` };
  if (sameDates === 1 && common >= 2 && ns >= 0.8) return { verdict: 'same', confidence: 0.75, reason: `Same employers (${common}) and a matching joining date.` };
  if (clash >= 1 && !sameDates) return { verdict: 'different', confidence: clash >= 2 ? 0.9 : 0.75, reason: 'The two careers overlap at different employers over the same years.' };
  if (f.orgsA >= 2 && f.orgsB >= 2 && !common) return { verdict: 'different', confidence: 0.8, reason: 'No employer in common across the whole career.' };
  if (ns < 0.5) return { verdict: 'different', confidence: 0.7, reason: 'Different names and nothing else in common.' };
  return { verdict: 'unsure', confidence: 0.5, reason: common ? `Similar name and ${common === 1 ? 'one employer' : `${common} employers`} in common, but no matching dates or contact details.` : 'Only the name is similar: a name alone is not enough.' };
}

/** Review every open pair the rules or AI have not judged yet. Free; runs after each duplicate scan. */
export async function ruleReviewPairs(redo = false) {
  const pairs = await q(`SELECT a, b FROM dedupe_pairs WHERE status = 'open' AND ${redo ? "coalesce(verdict_by, 'rules') = 'rules'" : 'ai_verdict IS NULL'}`);
  let same = 0, different = 0, unsure = 0, learned = 0;
  await refreshLearned();
  for (let i = 0; i < pairs.length; i += 400) {
    const chunk = pairs.slice(i, i + 400);
    const profiles = await loadProfiles([...new Set(chunk.flatMap((p) => [p.a, p.b]))]);
    for (const p of chunk) {
      const A = profiles.get(p.a), B = profiles.get(p.b);
      if (!A || !B) continue;
      const v = ruleVerdict(A, B);
      if (v.learned) learned++;
      if (v.verdict === 'same') same++; else if (v.verdict === 'different') different++; else unsure++;
      await q(`UPDATE dedupe_pairs SET ai_verdict = $3, ai_confidence = $4, ai_reason = $5, verdict_by = 'rules', updated_at = now() WHERE a = $1 AND b = $2`, [p.a, p.b, v.verdict, v.confidence, v.reason]);
    }
  }
  return { reviewed: pairs.length, same, different, unsure, by_learned_model: learned };
}

// ---------------------------------------------------------------- company names: the same company written differently
/** Short forms people use for big employers (normalised with normOrg). */
const COMPANY_ALIASES: string[][] = [
  ['tata consultancy', 'tcs'], ['cognizant', 'cts', 'cognizant solutions'], ['infosys', 'infy'], ['wipro'], ['hcl', 'hcltech'],
  ['tech mahindra', 'techm', 'mahindra satyam', 'satyam computer'], ['larsen toubro infotech', 'l t infotech', 'lti', 'ltimindtree', 'mindtree', 'lt infotech'],
  ['accenture'], ['capgemini', 'igate'], ['ibm', 'international business machines'], ['deloitte'], ['ernst young', 'ey', 'e y'], ['pricewaterhousecoopers', 'pwc'],
  ['kpmg'], ['hewlett packard', 'hp', 'hpe', 'hewlett packard enterprise'], ['dxc', 'csc', 'computer sciences'], ['mphasis'], ['hexaware'], ['persistent'],
  ['zensar'], ['cybage'], ['ust', 'ust global'], ['ntt data', 'ntt'], ['virtusa'], ['birlasoft'], ['coforge', 'niit'], ['sonata'], ['kpit'],
  ['oracle'], ['microsoft', 'msft'], ['amazon', 'aws', 'amazon web services'], ['google'], ['sap labs', 'sap'], ['jp morgan', 'jpmorgan chase', 'jpmc', 'j p morgan'],
  ['goldman sachs', 'gs'], ['morgan stanley'], ['hdfc bank', 'hdfc'], ['icici bank', 'icici'], ['state bank', 'sbi'],
];
const aliasOf = new Map<string, number>();
COMPANY_ALIASES.forEach((g, i) => g.forEach((n) => aliasOf.set(normOrg(n) || n, i)));
const initials = (o: string) => o.split(' ').filter((w) => w.length > 1 || /\d/.test(w)).map((w) => w[0]).join('');
/** "TCS" ~ "Tata Consultancy Services", "Infosys" ~ "Infosys BPO", "L&T Infotech" ~ "LTI". Inputs are normOrg()ed. */
export function sameCompany(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (learnedAlias(a, b)) return true;
  const ga = aliasOf.get(a), gb = aliasOf.get(b);
  if (ga != null && ga === gb) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (!s.includes(' ') && s.length >= 3 && s.length <= 5 && l.includes(' ') && initials(l) === s) return true; // acronym
  if (s.length >= 5 && (l.startsWith(s + ' ') || l === s)) return true;                                       // "infosys" ~ "infosys bpo"
  return false;
}

// ---------------------------------------------------------------- AI review (second opinion, on request)
function brief(p: Profile, extra: any) {
  return {
    name: p.full_name, emails: p.emails, phones: p.phones.map((x) => `xxxxxx${x.slice(-4)}`), linkedin: p.linkedin, city: p.city,
    current: [p.current_designation, p.current_org].filter(Boolean).join(' @ '), years_experience: p.total_exp_months ? +(p.total_exp_months / 12).toFixed(1) : null,
    jobs: extra.jobs, education: extra.education, skills: [...p.skills].slice(0, 25),
  };
}
export async function aiReviewPairs(limit = 40, minScore = 50, maxScore = 92, onlyPeople?: number[]) {
  if (!llmEnabled()) throw new Error('AI is not configured (ANTHROPIC_API_KEY)');
  // only what the built-in rules could not decide, or exactly the people someone asked about
  const pairs = onlyPeople?.length
    ? await q(`SELECT a, b, score FROM dedupe_pairs WHERE status = 'open' AND a = ANY($1) AND b = ANY($1) ORDER BY score DESC LIMIT 30`, [onlyPeople])
    : await q(`SELECT a, b, score FROM dedupe_pairs WHERE status = 'open' AND (ai_verdict IS NULL OR (verdict_by = 'rules' AND ai_verdict = 'unsure')) AND score BETWEEN $1 AND $2 ORDER BY score DESC LIMIT $3`, [minScore, maxScore, limit]);
  if (!pairs.length) return { reviewed: 0 };
  const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
  const profiles = await loadProfiles(ids);
  const jobs = await q(`SELECT person_id, employer, title, to_char(start_date, 'Mon YYYY') AS s, coalesce(to_char(end_date, 'Mon YYYY'), 'Present') AS e FROM employment_entries WHERE person_id = ANY($1) ORDER BY start_date DESC NULLS LAST`, [ids]);
  const edu = await q(`SELECT id, education FROM persons WHERE id = ANY($1)`, [ids]);
  const extra = (id: number) => ({ jobs: jobs.filter((j) => j.person_id === id).slice(0, 8).map((j) => `${j.title ?? ''} @ ${j.employer ?? ''} (${j.s ?? '?'} - ${j.e})`), education: (edu.find((e) => e.id === id)?.education ?? []).map((e: any) => e.text).slice(0, 3) });
  let reviewed = 0;
  for (let i = 0; i < pairs.length; i += 6) {
    const batch = pairs.slice(i, i + 6).filter((p) => profiles.get(p.a) && profiles.get(p.b));
    const prompt = `You de-duplicate a recruitment database. For each pair, decide whether the two records are the SAME real person
(e.g. two versions of one resume, a LinkedIn export and a resume) or DIFFERENT people who look alike (common Indian names, same employer).
Weigh: identical email/phone/LinkedIn = same; the same sequence of employers with matching dates = same; different employers across the
whole career, or careers that cannot both be true at once = different. A name alone is never enough.
Return {"results":[{"pair":number,"verdict":"same"|"different"|"unsure","confidence":0..1,"reason":"one short sentence"}]}

${JSON.stringify(batch.map((p, k) => ({ pair: k, A: brief(profiles.get(p.a)!, extra(p.a)), B: brief(profiles.get(p.b)!, extra(p.b)) })))}`;
    const res: any = await llmJson(prompt, 1500, { feature: 'dedupe_review' });
    for (const r of res.results ?? []) {
      const p = batch[r.pair];
      if (p && (r.verdict === 'same' || r.verdict === 'different')) {
        const A = profiles.get(p.a), B = profiles.get(p.b);
        if (A && B) await recordExample('dedupe_pair', r.verdict, 'ai', { x: pairVector(pairFacts(A, B)), a: p.a, b: p.b, confidence: Number(r.confidence) });
      }
      if (!p || !['same', 'different', 'unsure'].includes(r.verdict)) continue;
      await q(`UPDATE dedupe_pairs SET ai_verdict = $3, ai_confidence = $4, ai_reason = $5, verdict_by = 'ai', updated_at = now() WHERE a = $1 AND b = $2`,
        [p.a, p.b, r.verdict, Math.max(0, Math.min(1, Number(r.confidence) || 0)), String(r.reason ?? '').slice(0, 300)]);
      reviewed++;
    }
  }
  return { reviewed };
}

// ---------------------------------------------------------------- clusters
/** Effective confidence: rules score adjusted by the AI verdict. */
const effective = (p: any) => {
  if (p.ai_verdict === 'same' && p.verdict_by === 'rules') return Math.max(p.score, Math.round(55 + 40 * Number(p.ai_confidence)));
  if (p.ai_verdict === 'same') return Math.max(p.score, Math.round(70 + 30 * Number(p.ai_confidence)));
  if (p.ai_verdict === 'different') return Math.min(p.score, Math.round(40 * (1 - Number(p.ai_confidence))));
  return p.score;
};
export const SAFE = 90, REVIEW = 60;

export async function clusters(opts: { minConfidence?: number; filter?: 'all' | 'safe' | 'review' | 'ai_same' | 'ai_different' } = {}) {
  const pairs: any[] = (await q(`SELECT d.* FROM dedupe_pairs d JOIN persons pa ON pa.id = d.a AND pa.archived_at IS NULL JOIN persons pb ON pb.id = d.b AND pb.archived_at IS NULL WHERE d.status = 'open'`)).map((p: any) => ({ ...p, confidence: effective(p) }));
  const min = opts.filter === 'ai_different' ? 0 : opts.minConfidence ?? REVIEW;
  const use = pairs.filter((p) => opts.filter === 'ai_different' ? p.ai_verdict === 'different' : p.confidence >= min);
  // union-find
  const parent = new Map<number, number>();
  const find = (x: number): number => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  for (const p of use) { const ra = find(p.a), rb = find(p.b); if (ra !== rb) parent.set(ra, rb); }
  const groups = new Map<number, { ids: Set<number>; pairs: any[] }>();
  for (const p of use) {
    const r = find(p.a);
    const g = groups.get(r) ?? { ids: new Set(), pairs: [] };
    g.ids.add(p.a); g.ids.add(p.b); g.pairs.push(p);
    groups.set(r, g);
  }
  const ids = [...new Set(use.flatMap((p) => [p.a, p.b]))];
  const people = ids.length ? await q(`SELECT p.id, p.full_name, p.email, p.phone, p.city, p.current_org, p.current_designation, p.total_exp_months, p.resume_date,
      p.status, p.updated_at, p.linkedin_url, p.tech_roles, p.profile_basis, (SELECT count(*)::int FROM documents d WHERE d.person_id = p.id) AS documents,
      (SELECT count(*)::int FROM placements pl WHERE pl.person_id = p.id AND pl.status <> 'ended') AS live_placements
    FROM persons p WHERE p.id = ANY($1)`, [ids]) : [];
  const byId = new Map<number, any>(people.map((p: any) => [p.id, p]));
  let out = [...groups.values()].map((g) => {
    const members = [...g.ids].map((id) => byId.get(id)).filter(Boolean);
    const confidence = Math.min(...g.pairs.map((p) => p.confidence));
    const conflicts = [...new Set(g.pairs.flatMap((p) => p.conflicts))];
    const safe = confidence >= SAFE && !conflicts.some((c) => /PAN|LinkedIn/.test(c)) && members.filter((m: any) => m.live_placements).length <= 1;
    return {
      key: [...g.ids].sort((x, y) => x - y).join('-'), members, primary: suggestPrimary(members), confidence, safe, conflicts,
      reasons: [...new Set(g.pairs.flatMap((p) => p.reasons))],
      ai: g.pairs.filter((p) => p.ai_verdict).map((p) => ({ a: p.a, b: p.b, verdict: p.ai_verdict, confidence: Number(p.ai_confidence), reason: p.ai_reason, by: p.verdict_by ?? 'ai' })),
      pairs: g.pairs.map((p) => ({ a: p.a, b: p.b, score: p.score, confidence: p.confidence })),
    };
  });
  if (opts.filter === 'safe') out = out.filter((c) => c.safe);
  if (opts.filter === 'review') out = out.filter((c) => !c.safe);
  if (opts.filter === 'ai_same') out = out.filter((c) => c.ai.some((x) => x.verdict === 'same'));
  out.sort((x, y) => Number(y.safe) - Number(x.safe) || y.confidence - x.confidence);
  const stats = {
    open_pairs: pairs.length, clusters: out.length, safe: out.filter((c) => c.safe).length,
    ai_checked: pairs.filter((p) => p.ai_verdict).length,
    rules_checked: pairs.filter((p) => p.verdict_by === 'rules').length, rules_unsure: pairs.filter((p) => p.verdict_by === 'rules' && p.ai_verdict === 'unsure').length,
    ai_pending: pairs.filter((p) => (!p.ai_verdict || (p.verdict_by === 'rules' && p.ai_verdict === 'unsure')) && p.score >= 50 && p.score <= 92).length,
    ai_different: pairs.filter((p) => p.ai_verdict === 'different').length, ai_enabled: llmEnabled(),
  };
  return { stats, clusters: out };
}

/** The record to keep: one with a live assignment, then the newest resume, then the most documents. */
export function suggestPrimary(members: any[]) {
  return [...members].sort((a, b) =>
    (b.live_placements ?? 0) - (a.live_placements ?? 0)
    || (a.profile_basis === 'repurposed' ? 1 : 0) - (b.profile_basis === 'repurposed' ? 1 : 0)
    || (b.status === 'active' ? 1 : 0) - (a.status === 'active' ? 1 : 0)
    || new Date(b.resume_date ?? 0).getTime() - new Date(a.resume_date ?? 0).getTime()
    || (b.documents ?? 0) - (a.documents ?? 0)
    || a.id - b.id)[0]?.id;
}

export async function dismissPairs(ids: number[], userId?: number) {
  // a person said these are different people: keep the evidence for the learned rules
  const open = await q(`SELECT a, b FROM dedupe_pairs WHERE status = 'open' AND a = ANY($1) AND b = ANY($1)`, [ids]);
  if (open.length) {
    const P = await loadProfiles([...new Set(open.flatMap((x) => [x.a, x.b]))]);
    for (const x of open) { const A = P.get(x.a), B = P.get(x.b); if (A && B) await recordExample('dedupe_pair', 'different', 'human', { x: pairVector(pairFacts(A, B)), a: x.a, b: x.b }); }
  }
  await q(`UPDATE dedupe_pairs SET status = 'dismissed', decided_by = $2, updated_at = now() WHERE status = 'open' AND a = ANY($1) AND b = ANY($1)`, [ids, userId ?? null]);
  return { ok: true };
}

// ---------------------------------------------------------------- merge plan
const FIELDS = ['full_name', 'email', 'phone', 'linkedin_url', 'pan', 'country', 'state', 'city', 'headline', 'summary', 'current_org', 'current_designation',
  'current_start', 'employment_type', 'work_mode', 'total_exp_months', 'practice', 'seniority', 'role_family', 'availability', 'notice_days', 'expected_ctc', 'source', 'owner_id', 'resume_text', 'resume_date'] as const;
const STATUS_RANK: Record<string, number> = { do_not_engage: 5, active: 4, bench: 3, alumni: 2, candidate: 1 };
const isEmpty = (v: any) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

export interface MergePlan {
  primary: number; others: number[];
  fields: { field: string; chosen: any; from: number | null; options: { id: number; value: any }[] }[];
  alt_emails: string[]; alt_phones: string[]; status: string; consent_status: string;
  employment: any[]; skills: number; certifications: string[]; education: any[]; tags: string[];
  moves: Record<string, number>; warnings: string[]; ai_used: boolean;
}

export async function mergePlan(primary: number, others: number[], useAi = false): Promise<MergePlan> {
  others = others.filter((x) => x !== primary);
  const all = [primary, ...others];
  const people = await q('SELECT * FROM persons WHERE id = ANY($1)', [all]);
  if (people.length !== all.length) throw new Error('Some of these people no longer exist (already merged?)');
  const byId = new Map<number, any>(people.map((p: any) => [p.id, p]));
  // profiles built from an original resume first (a copy rewritten for a client JD never wins), then newest resume; the primary breaks ties
  const orig = (id: number) => (byId.get(id).profile_basis === 'repurposed' ? 1 : 0);
  const order = [...all].sort((x, y) => orig(x) - orig(y) || new Date(byId.get(y).resume_date ?? 0).getTime() - new Date(byId.get(x).resume_date ?? 0).getTime() || (x === primary ? -1 : y === primary ? 1 : 0));
  const warnings: string[] = [];
  const fields = FIELDS.map((f) => {
    const options = all.map((id) => ({ id, value: byId.get(id)[f] })).filter((o) => !isEmpty(o.value));
    let from: number | null = null;
    if (f === 'summary') from = [...options].sort((a, b) => orig(a.id) - orig(b.id) || String(b.value).length - String(a.value).length)[0]?.id ?? null; // fullest summary from an original
    else if (f === 'email' || f === 'phone' || f === 'full_name' || f === 'owner_id' || f === 'pan') from = options.find((o) => o.id === primary)?.id ?? options[0]?.id ?? null;
    else from = order.find((id) => options.some((o) => o.id === id)) ?? null;
    return { field: f, chosen: from === null ? null : byId.get(from)[f], from, options: options.map((o) => ({ id: o.id, value: typeof o.value === 'string' && o.value.length > 200 ? o.value.slice(0, 200) + '…' : o.value })) };
  });
  const chosen = (f: string) => fields.find((x) => x.field === f)!.chosen;
  const pans = [...new Set(people.map((p) => p.pan).filter(Boolean).map((x: string) => x.toUpperCase()))];
  if (pans.length > 1) warnings.push(`Different PAN numbers on these records (${pans.length}). Check they are really one person.`);
  const alt_emails = [...new Set(people.flatMap((p) => [p.email, ...(p.alt_emails ?? [])]).filter(Boolean).map((e: string) => e.trim()))]
    .filter((e) => normEmail(e) !== normEmail(chosen('email')));
  const alt_phones = [...new Set(people.flatMap((p) => [p.phone, ...(p.alt_phones ?? [])]).filter(Boolean))]
    .filter((x) => phone10(x) !== phone10(chosen('phone'))).filter((x, i, arr) => arr.findIndex((y) => phone10(y) === phone10(x)) === i);
  const status = people.map((p) => p.status).sort((a, b) => (STATUS_RANK[b] ?? 0) - (STATUS_RANK[a] ?? 0))[0];
  const consent_status = people.some((p) => p.consent_status === 'withdrawn') ? 'withdrawn' : people.some((p) => p.consent_status === 'given') ? 'given' : 'pending';

  // employment: union, then collapse entries that are the same job
  // work history comes from original resumes when there are any (repurposed copies retitle jobs for the client JD)
  const fromOriginals = all.filter((id) => byId.get(id).profile_basis !== 'repurposed');
  const jobs = await q('SELECT * FROM employment_entries WHERE person_id = ANY($1) ORDER BY start_date DESC NULLS LAST', [fromOriginals.length ? fromOriginals : all]);
  let employment = collapseJobs(jobs);
  let ai_used = false;
  if (useAi && llmEnabled() && jobs.length > 1) {
    try { employment = await aiCollapseJobs(jobs); ai_used = true; } catch (e: any) { warnings.push(`AI merge of the job history failed, used rules instead (${e.message})`); }
  }
  const skills = (await one('SELECT count(DISTINCT lower(skill))::int AS n FROM person_skills WHERE person_id = ANY($1)', [all]))!.n;
  const certifications = dedupeText(people.flatMap((p) => p.certifications ?? []));
  const eduSeen = new Set<string>();
  const education = people.flatMap((p) => p.education ?? []).filter((e: any) => { const k = String(e.text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40); if (!k || eduSeen.has(k)) return false; eduSeen.add(k); return true; });
  const tags = [...new Set(people.flatMap((p) => p.tags ?? []))];
  const moves: Record<string, number> = {};
  for (const t of ['documents', 'submissions', 'placements', 'resume_versions', 'message_logs', 'payouts']) moves[t] = (await one(`SELECT count(*)::int AS n FROM ${t} WHERE person_id = ANY($1)`, [others]))!.n;
  const live = (await q(`SELECT person_id FROM placements WHERE person_id = ANY($1) AND status <> 'ended' GROUP BY person_id`, [all])).length;
  if (live > 1) warnings.push('More than one of these records has a live assignment.');
  return { primary, others, fields, alt_emails, alt_phones, status, consent_status, employment, skills, certifications, education, tags, moves, warnings, ai_used };
}

function dedupeText(list: string[]) {
  const seen = new Set<string>();
  return list.filter((c) => { const k = c.toLowerCase().replace(/[^a-z0-9]/g, ''); if (!k || seen.has(k)) return false; seen.add(k); return true; });
}

/** Same employer and overlapping dates (or same title with no dates) = one job; keep the richest version. */
export function collapseJobs(jobs: any[]) {
  const out: any[] = [];
  const mi = (d: any) => (d ? new Date(d).getTime() : null);
  for (const j of jobs) {
    const org = normOrg(j.employer);
    const hit = out.find((o) => {
      if (!org || !sameCompany(normOrg(o.employer), org)) return false;
      const [s1, e1, s2, e2] = [mi(o.start_date), mi(o.end_date) ?? Date.now(), mi(j.start_date), mi(j.end_date) ?? Date.now()];
      if (s1 == null || s2 == null) return nameSimilarity(o.title ?? '', j.title ?? '') > 0.6 || !o.title || !j.title;
      const overlap = Math.min(e1, e2) - Math.max(s1, s2);
      return overlap > 0.5 * Math.min(e1 - s1, e2 - s2) || Math.abs(s1 - s2) < 62 * 864e5;
    });
    if (!hit) { out.push({ ...j }); continue; }
    if (String(j.employer ?? '').length > String(hit.employer ?? '').length) hit.employer = j.employer; // "Tata Consultancy Services" over "TCS"
    if (String(j.description ?? '').length > String(hit.description ?? '').length) hit.description = j.description;
    if (j.start_date && (!hit.start_date || new Date(j.start_date) < new Date(hit.start_date))) hit.start_date = j.start_date;
    if (!j.end_date) hit.end_date = null; else if (hit.end_date && new Date(j.end_date) > new Date(hit.end_date)) hit.end_date = j.end_date;
    for (const k of ['title', 'location', 'employment_type', 'work_mode']) if (!hit[k] && j[k]) hit[k] = j[k];
    if (j.title && hit.title && j.title.length > hit.title.length && nameSimilarity(j.title, hit.title) > 0.5) hit.title = j.title;
  }
  return out.sort((a, b) => new Date(b.start_date ?? 0).getTime() - new Date(a.start_date ?? 0).getTime());
}

/** AI groups job entries that describe the same job (different wording across resume versions). */
async function aiCollapseJobs(jobs: any[]) {
  const list = jobs.map((j, i) => ({ i, employer: j.employer, title: j.title, start: j.start_date, end: j.end_date ?? 'Present', location: j.location }));
  const res: any = await llmJson(`These job entries come from several resumes of ONE person. Group entries that are the same job
(same company, even if spelled differently, e.g. "TCS" and "Tata Consultancy Services"; overlapping dates). Different roles at the same
company with different dates are different jobs. Use only the indexes given.
Return {"groups":[[index,...],...]} covering every index exactly once.
${JSON.stringify(list)}`, 1500, { feature: 'dedupe_merge_jobs' });
  const groups: number[][] = (res.groups ?? []).map((g: any[]) => g.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < jobs.length));
  const seen = new Set(groups.flat());
  if (seen.size !== jobs.length) throw new Error('incomplete grouping');
  // AI said these employer spellings are one company: the learned rules remember it
  for (const g of groups) {
    const orgs = [...new Set(g.map((k) => normOrg(jobs[k].employer)).filter(Boolean))];
    for (let i = 0; i < orgs.length; i++) for (let j = i + 1; j < orgs.length; j++)
      if (!sameCompany(orgs[i], orgs[j])) await recordExample('company_alias', null, 'ai', { a: orgs[i], b: orgs[j] });
  }
  return groups.map((g) => {
    const items = g.map((k) => jobs[k]);
    const best = { ...items.sort((a, b) => String(b.description ?? '').length - String(a.description ?? '').length)[0] };
    best.start_date = items.map((x) => x.start_date).filter(Boolean).sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0] ?? null;
    best.end_date = items.some((x) => !x.end_date) ? null : items.map((x) => x.end_date).sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0];
    for (const k of ['title', 'location', 'employment_type', 'work_mode']) if (!best[k]) best[k] = items.find((x) => x[k])?.[k] ?? null;
    return best;
  }).sort((a, b) => new Date(b.start_date ?? 0).getTime() - new Date(a.start_date ?? 0).getTime());
}

// ---------------------------------------------------------------- merge
/** Apply a plan. `choices` overrides the chosen source per field: { field: personId }. */
export async function mergeCluster(primary: number, others: number[], opts: { choices?: Record<string, number>; useAi?: boolean; userId?: number } = {}) {
  const plan = await mergePlan(primary, others, opts.useAi);
  const people = await q('SELECT * FROM persons WHERE id = ANY($1)', [[primary, ...plan.others]]);
  const byId = new Map<number, any>(people.map((p: any) => [p.id, p]));
  const patch: Record<string, any> = {};
  for (const f of plan.fields) {
    const src = opts.choices?.[f.field] ?? f.from;
    if (src != null && byId.has(src)) patch[f.field] = byId.get(src)[f.field];
  }
  const finalEmail = patch.email, finalPhone = patch.phone;
  patch.alt_emails = [...new Set(people.flatMap((p) => [p.email, ...(p.alt_emails ?? [])]).filter((e) => e && normEmail(e) !== normEmail(finalEmail)))];
  patch.alt_phones = [...new Set(people.flatMap((p) => [p.phone, ...(p.alt_phones ?? [])]).filter((x) => x && phone10(x) !== phone10(finalPhone)))]
    .filter((x, i, arr) => arr.findIndex((y) => phone10(y) === phone10(x)) === i);
  Object.assign(patch, {
    status: plan.status, consent_status: plan.consent_status, certifications: plan.certifications, education: JSON.stringify(plan.education), tags: plan.tags,
    whatsapp_opt_in: people.some((p) => p.whatsapp_opt_in), primary_stack: [...new Set(people.flatMap((p) => p.primary_stack ?? []))].slice(0, 8),
    merged_from: [...new Set([...people.flatMap((p) => p.merged_from ?? []), ...plan.others])], needs_review: false, updated_at: new Date(),
    profile_basis: people.some((p) => p.profile_basis === 'original') ? 'original' : people.some((p) => p.profile_basis === 'repurposed') ? 'repurposed' : null,
    consent_at: people.map((p) => p.consent_at).filter(Boolean).sort()[0] ?? null,
  });
  await recordMergeEvidence(primary, plan.others, opts.userId != null ? 'human' : 'ai', plan.ai_used);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ids = plan.others;
    // unique-ish identifiers move to the survivor: clear them on the others first
    await client.query('UPDATE persons SET email = NULL, phone = NULL, linkedin_url = NULL, pan = NULL WHERE id = ANY($1)', [ids]);
    const cols = Object.keys(patch);
    await client.query(`UPDATE persons SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [primary, ...cols.map((c) => patch[c])]);
    for (const t of ['documents', 'resume_versions', 'message_logs', 'placements', 'payouts']) await client.query(`UPDATE ${t} SET person_id = $2 WHERE person_id = ANY($1)`, [ids, primary]);
    await client.query(`UPDATE contractor_bank_accounts SET person_id = $2 WHERE person_id = ANY($1) AND NOT EXISTS (SELECT 1 FROM contractor_bank_accounts WHERE person_id = $2)`, [ids, primary]).catch(() => undefined);
    // pipeline: keep one row per requirement (the most advanced stage is not knowable generically: keep the survivor's, else the first)
    await client.query(`UPDATE submissions s SET person_id = $2 WHERE person_id = ANY($1) AND NOT EXISTS (SELECT 1 FROM submissions x WHERE x.person_id = $2 AND x.requirement_id = s.requirement_id)
      AND s.id = (SELECT min(y.id) FROM submissions y WHERE y.requirement_id = s.requirement_id AND y.person_id = ANY($1))`, [ids, primary]);
    await client.query(`UPDATE interviews SET submission_id = (SELECT x.id FROM submissions x JOIN submissions s ON s.requirement_id = x.requirement_id WHERE s.id = interviews.submission_id AND x.person_id = $2)
      WHERE submission_id IN (SELECT id FROM submissions WHERE person_id = ANY($1))`, [ids, primary]).catch(() => undefined);
    // employment: replace with the collapsed history
    await client.query('DELETE FROM employment_entries WHERE person_id = ANY($1)', [[primary, ...ids]]);
    for (const j of plan.employment) {
      await client.query(`INSERT INTO employment_entries (person_id, employer, title, start_date, end_date, employment_type, work_mode, location, description) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [primary, j.employer, j.title, j.start_date, j.end_date, j.employment_type, j.work_mode, j.location, j.description]);
    }
    const repIds = ids.filter((id) => byId.get(id).profile_basis === 'repurposed' && byId.get(primary).profile_basis !== 'repurposed');
    const origIds = ids.filter((id) => !repIds.includes(id));
    // skills only listed on a repurposed copy are kept but marked, without claiming experience
    await client.query(`INSERT INTO person_skills (person_id, skill, months, source, confidence) SELECT DISTINCT $2::int, skill, 0, 'repurposed', 0.5 FROM person_skills WHERE person_id = ANY($1) ON CONFLICT (person_id, skill) DO NOTHING`, [repIds, primary]);
    await client.query(`INSERT INTO person_skills (person_id, skill, months, last_used, source, confidence) SELECT $2, skill, max(months), max(last_used), min(source), max(confidence) FROM person_skills WHERE person_id = ANY($1) GROUP BY skill
      ON CONFLICT (person_id, skill) DO UPDATE SET months = GREATEST(person_skills.months, EXCLUDED.months), last_used = GREATEST(person_skills.last_used, EXCLUDED.last_used), confidence = GREATEST(person_skills.confidence, EXCLUDED.confidence)`, [origIds, primary]);
    await client.query(`UPDATE dedupe_pairs SET status = 'merged', decided_by = $2, updated_at = now() WHERE (a = ANY($1) OR b = ANY($1)) AND (a = ANY($3) OR b = ANY($3))`, [ids, opts.userId ?? null, [primary, ...ids]]);
    await client.query('DELETE FROM persons WHERE id = ANY($1)', [ids]);
    await client.query(`UPDATE documents SET status = 'processed', error = NULL WHERE person_id = $1 AND status = 'review' AND error LIKE 'Possible duplicate%'`, [primary]);
    await client.query(`INSERT INTO audit_log (user_id, action, entity, entity_id, diff) VALUES ($1, 'merge', 'person', $2, $3)`,
      [opts.userId ?? null, primary, JSON.stringify({ merged: ids, choices: opts.choices ?? {}, ai: plan.ai_used })]).catch(() => undefined);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await refreshTags(primary);
  return { ok: true, id: primary, merged: plan.others };
}

/**
 * Before records are merged (and deleted), keep what the learned rules need: the pair evidence labelled "same", and
 * pairs of employer names that turned out to be the same company (same joining and leaving dates, different wording).
 */
async function recordMergeEvidence(primary: number, others: number[], source: 'ai' | 'human', aiGrouped?: boolean) {
  try {
    const P = await loadProfiles([primary, ...others]);
    const A = P.get(primary);
    if (!A) return;
    for (const o of others) {
      const B = P.get(o);
      if (!B) continue;
      await recordExample('dedupe_pair', 'same', source, { x: pairVector(pairFacts(A, B)), a: primary, b: o });
      for (const ja of A.jobs) for (const jb of B.jobs) {
        if (!ja.org || !jb.org || ja.org === jb.org || ja.start == null || jb.start == null) continue;
        if (Math.abs(ja.start - jb.start) <= 1 && ((ja.end == null && jb.end == null) || (ja.end != null && jb.end != null && Math.abs(ja.end - jb.end) <= 1)) && !sameCompany(ja.org, jb.org))
          await recordExample('company_alias', null, aiGrouped ? 'ai' : source, { a: ja.org, b: jb.org, display: [ja.employer, jb.employer] });
      }
    }
  } catch { /* learning evidence is best effort */ }
}

/** Merge every cluster the engine is sure about. */
export async function mergeAllSafe(userId?: number, max = 500) {
  const { clusters: list } = await clusters({ filter: 'safe' });
  let merged = 0, people = 0;
  for (const c of list.slice(0, max)) {
    try {
      const r = await mergeCluster(c.primary, c.members.map((m: any) => m.id).filter((id: number) => id !== c.primary), { userId });
      merged++; people += r.merged.length;
    } catch { /* a member vanished in an earlier merge: skip */ }
  }
  return { clusters: merged, records_removed: people };
}
