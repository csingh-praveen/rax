/**
 * Real candidate or junk? Bulk imports of old folders bring in job descriptions, templates, cover letters,
 * company decks, invoices and unreadable scans that the parser turns into "people". Rules score every
 * profile, recognising each kind of non-resume the AI review looked for (job descriptions, templates and samples,
 * cover letters, company decks, invoices, offer letters, policies, timesheets, unreadable scans) and recovering the
 * real name from the text; AI is a second opinion on request. Junk is archived, never silently
 * deleted, and archived profiles disappear from search, roles and duplicate checks until restored.
 */
import { q, one } from '../db/index.js';
import { llmEnabled, llmJson } from './llm.js';
import { isPlausibleName, tidyName, bestName } from './names.js';
import { junkProbability, refreshLearned } from './learned.js';

const BAD_NAME = /\b(resume|résumé|curriculum|vitae|\bcv\b|biodata|bio-data|profile|template|sample|format|untitled|document|unknown|candidate|applicant|job|description|jd|requirement|vacancy|opening|position|invoice|offer|letter|agreement|contract|policy|company|pvt|ltd|limited|llp|inc|technologies|solutions|services|consulting|page|copy|final|draft|updated|new|scan|img|image|doc|docx|pdf)\b/i;
const JD_TEXT = /(we are (looking|hiring|seeking)|job description|roles? (and|&) responsibilities|key responsibilities|requirements?:|qualifications?:|what you('| wi)ll do|who you are|about the (role|company|job)|apply (now|at|by)|interested candidates|equal opportunity employer|ctc offered|no\. of positions|notice period:? immediate joiners|job location|job type|we offer)/gi;
const COVER = /\b(dear (sir|madam|hiring|recruit)|i am writing to|to whom it may concern|yours (sincerely|faithfully)|i would welcome the opportunity)\b/gi;
// the other kinds of document the AI review recognised
const TEMPLATE = /(lorem ipsum|\[(your )?name\]|<name>|your name here|your (full )?name|insert (your )?|sample resume|resume (template|format|sample)|\bx{3}[- ]x{3}[- ]x{4}\b|\b(?:\+91[- ]?)?x{10}\b|abc@(xyz|example)|candidate name\s*:\s*$|name of (the )?candidate)/gim;
const INVOICE = /\b(tax invoice|invoice (no|number|date)|bill to|amount (due|payable)|gstin|hsn|sac code|cgst|sgst|igst|sub ?total|total amount|payment terms|due date|purchase order|po number)\b/gi;
const OFFER = /\b(offer letter|we are pleased to offer|letter of (offer|intent|appointment)|appointment letter|annual (ctc|compensation)|date of joining|your (designation|compensation) will be|terms (and|&) conditions of (your )?employment|probation period|relieving letter|experience letter|this is to certify that)\b/gi;
const POLICY = /\b(policy (document|statement)|this policy|applies to all employees|code of conduct|leave policy|hr policy|scope of (this|the) policy|policy owner|effective date|non[- ]disclosure agreement|master services agreement|statement of work|hereinafter|whereas)\b/gi;
const TIMESHEET = /\b(timesheet|time sheet|hours worked|total hours|billable hours|week ending|attendance (sheet|register)|in time|out time|ot hours)\b/gi;
const DECK = /\b(about us|our (services|clients|team|mission|vision|offerings)|why choose us|case stud(y|ies)|company (profile|overview)|contact us|www\.|copyright ©|all rights reserved|thank you for your (time|interest))\b/gi;
const count = (t: string, re: RegExp) => (t.match(re) ?? []).length;

const RESUME_SIGNS = /\b(experience|employment|work history|education|skills|projects?|certifications?|professional summary|career objective|responsibilities|b\.?\s?tech|b\.?e\.?|m\.?c\.?a|mba|bachelor|master)\b/gi;

export interface QualityResult { score: number; reasons: string[]; type: string; verdict: 'real' | 'suspect' | 'junk' }

export function ruleCheck(p: any, extra: { jobs: number; skills: number; docClasses: string[]; filenames: string[]; roleFolder?: boolean }): QualityResult {
  const reasons: string[] = [];
  let s = 0;
  const name = String(p.full_name ?? '').trim();
  const tokens = name.split(/\s+/).filter(Boolean);
  const text: string = p.resume_text ?? '';
  const letters = (text.match(/[A-Za-z]/g) ?? []).length;
  let type = 'resume';

  if (!name || name.length < 3) { s += 35; reasons.push('no name'); }
  else {
    if (BAD_NAME.test(name) || name === 'Name not found') { s += 40; reasons.push(`name looks like a document title ("${name.slice(0, 40)}")`); }
    else if (tokens.length > 1 && !isPlausibleName(tidyName(name))) { s += 30; reasons.push(`"${name.slice(0, 40)}" is not a person's name (a heading or sentence)`); }
    if (/\d/.test(name)) { s += 25; reasons.push('digits in the name'); }
    if (tokens.length === 1) { s += 12; reasons.push('single-word name'); }
    if (tokens.length > 5 || name.length > 45) { s += 25; reasons.push('name is a sentence'); }
    if (/[@:/\\|]/.test(name)) { s += 30; reasons.push('odd characters in the name'); }
  }
  const contact = !!(p.email || p.phone || p.linkedin_url);
  if (!contact && !extra.roleFolder) { s += 15; reasons.push('no email, phone or LinkedIn'); } // repurposed resumes often have none
  if (extra.roleFolder) s -= 15; // filed under a role it was selected for: a real candidate
  if (letters < 250) { s += 30; reasons.push(letters < 40 ? 'no readable text' : 'very little text'); if (letters < 40) type = 'unreadable'; }
  const resumeSigns = new Set((text.match(RESUME_SIGNS) ?? []).map((x) => x.toLowerCase())).size;
  const jd = (text.match(JD_TEXT) ?? []).length;
  if (jd >= 3 && jd >= resumeSigns / 2) { s += 45; reasons.push('reads like a job description'); type = 'job_description'; }
  else if (jd >= 2) { s += 15; reasons.push('job-description wording'); }
  if ((text.match(COVER) ?? []).length >= 2 && extra.jobs === 0) { s += 30; reasons.push('reads like a cover letter'); type = 'cover_letter'; }
  // templates, invoices, offer letters, policies, timesheets, company decks: strong when the wording is there and the resume signs are not
  const kinds: [RegExp, string, string, number][] = [[TEMPLATE, 'template', 'a resume template or sample', 2], [INVOICE, 'invoice', 'an invoice', 3], [OFFER, 'offer_letter', 'an offer, appointment or experience letter', 2],
    [POLICY, 'policy', 'a policy or agreement', 3], [TIMESHEET, 'timesheet', 'a timesheet', 3], [DECK, 'company_document', 'a company profile or deck', 4]];
  // the strongest kind decides the type; each kind found adds to the score
  let bestKind: { t: string; r: number } | null = null;
  for (const [re, t, label, need] of kinds) {
    const n = count(text, re);
    if (n >= need && (extra.jobs <= 1 || n >= need * 2)) {
      s += n >= need * 2 ? 45 : 30; reasons.push(`reads like ${label}`);
      if (!bestKind || n / need > bestKind.r) bestKind = { t, r: n / need };
    }
  }
  if (bestKind && type === 'resume') type = bestKind.t;
  if (!extra.jobs && !extra.skills) { s += 25; reasons.push('no jobs or skills found'); }
  else if (!extra.jobs) { s += 8; reasons.push('no work history found'); }
  if (resumeSigns <= 1 && letters >= 250) { s += 15; reasons.push('few resume sections'); }
  const nonResume = extra.docClasses.filter((c) => c && c !== 'resume');
  if (extra.docClasses.length && nonResume.length === extra.docClasses.length) { s += 30; reasons.push(`source file is a ${nonResume[0].replace(/_/g, ' ')}`); type = 'company_document'; }
  if (extra.filenames.some((f) => /\b(jd|job[ _-]?desc|requirement|template|sample|format|invoice|offer|policy|proposal|deck|brochure)\b/i.test(f))) { s += 20; reasons.push('file name suggests it is not a resume'); }
  // strong signs of a real person pull the score back
  if (p.email && p.phone) s -= 20;
  if (p.linkedin_url) s -= 10;
  if (extra.jobs >= 2) s -= 20;
  if (extra.skills >= 5) s -= 10;
  if (p.status && p.status !== 'candidate') s -= 40; // anyone you placed is real
  // learned from documents AI or people already judged: the words of this one against both piles
  const pj = junkProbability(`${extra.filenames.join(' ')}\n${text}`);
  if (pj != null) {
    if (pj >= 0.97 && s < 70) { s += 25; reasons.push('reads like documents judged junk before (learned)'); }
    else if (pj <= 0.03 && s > 0) { s -= 15; }
  }
  const score = Math.max(0, Math.min(100, Math.round(s)));
  if (score < 35 && type === 'resume') reasons.length = 0;
  return { score, reasons, type: score >= 35 ? (type === 'resume' ? 'other' : type) : 'resume', verdict: score >= 70 ? 'junk' : score >= 35 ? 'suspect' : 'real' };
}

async function extras(ids: number[]) {
  const [jobs, skills, docs] = await Promise.all([
    q('SELECT person_id, count(*)::int AS n FROM employment_entries WHERE person_id = ANY($1) GROUP BY person_id', [ids]),
    q('SELECT person_id, count(*)::int AS n FROM person_skills WHERE person_id = ANY($1) GROUP BY person_id', [ids]),
    q('SELECT person_id, doc_class, filename, role_folder FROM documents WHERE person_id = ANY($1)', [ids]),
  ]);
  return (id: number) => ({
    jobs: jobs.find((j) => j.person_id === id)?.n ?? 0, skills: skills.find((j) => j.person_id === id)?.n ?? 0,
    docClasses: docs.filter((d) => d.person_id === id).map((d) => d.doc_class), filenames: docs.filter((d) => d.person_id === id).map((d) => d.filename),
    roleFolder: docs.some((d) => d.person_id === id && d.role_folder),
  });
}

/** Rules pass. Leaves AI and manual decisions alone unless `force`. */
export async function checkQuality(ids?: number[], force = false) {
  await refreshLearned();
  const people = await q(`SELECT id, full_name, email, phone, linkedin_url, resume_text, status, quality_source FROM persons
    WHERE archived_at IS NULL ${ids ? 'AND id = ANY($1)' : ''} ${force ? '' : "AND coalesce(quality_source, 'rules') = 'rules'"} ORDER BY id`, ids ? [ids] : []);
  const counts = { real: 0, suspect: 0, junk: 0 };
  for (let i = 0; i < people.length; i += 500) {
    const chunk = people.slice(i, i + 500);
    const ex = await extras(chunk.map((p) => p.id));
    for (const p of chunk) {
      // a heading or file name stored as the name of a real resume: take the person's name from the text (what the AI review did)
      if (p.resume_text && !isPlausibleName(tidyName(p.full_name ?? ''))) {
        const files = ex(p.id).filenames;
        const b = bestName({ text: p.resume_text, filename: files[0], email: p.email });
        if (b && b.score >= 55 && b.name !== p.full_name) {
          await q('UPDATE persons SET full_name = $2, updated_at = now() WHERE id = $1', [p.id, b.name]);
          await q(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('person', $1, 'rename', $2)`, [p.id, JSON.stringify({ from: p.full_name, to: b.name, source: 'rules' })]).catch(() => undefined);
          p.full_name = b.name;
        }
      }
      const r = ruleCheck(p, ex(p.id));
      counts[r.verdict]++;
      await q(`UPDATE persons SET quality = $2, quality_score = $3, quality_reasons = $4, quality_type = $5, quality_source = 'rules', quality_checked_at = now() WHERE id = $1`,
        [p.id, r.verdict, r.score, JSON.stringify(r.reasons), r.type]);
    }
  }
  return { checked: people.length, ...counts };
}

/** AI reads doubtful profiles (or every unverified one with `all`) and decides real candidate vs junk. */
export async function aiQuality(opts: { all?: boolean; limit?: number; ids?: number[] } = {}) {
  if (!llmEnabled()) throw new Error('AI is not configured (ANTHROPIC_API_KEY)');
  const where = opts.ids?.length ? 'id = ANY($2)' : opts.all ? `quality IN ('unchecked','real','suspect','junk') AND coalesce(quality_source,'rules') <> 'manual'` : `quality IN ('suspect','junk','unchecked') AND coalesce(quality_source,'rules') = 'rules'`;
  const people = await q(`SELECT p.id, p.full_name, p.email IS NOT NULL AS has_email, p.phone IS NOT NULL AS has_phone, p.linkedin_url IS NOT NULL AS has_linkedin,
      p.current_designation, p.current_org, p.total_exp_months, left(p.resume_text, 1800) AS text,
      (SELECT string_agg(filename, ' | ') FROM documents d WHERE d.person_id = p.id) AS files,
      (SELECT count(*)::int FROM employment_entries e WHERE e.person_id = p.id) AS jobs
    FROM persons p WHERE archived_at IS NULL AND ${where} ORDER BY quality_score DESC NULLS FIRST, id LIMIT $1`, opts.ids?.length ? [opts.limit ?? 500, opts.ids] : [opts.limit ?? 500]);
  let checked = 0, junk = 0;
  for (let i = 0; i < people.length; i += 6) {
    const batch = people.slice(i, i + 6);
    const res: any = await llmJson(`A staffing company bulk-imported old folders into its candidate database. Some records are real candidates (a person's
resume, CV or LinkedIn profile export, even if short or badly formatted); others are junk that the importer mistook for a person:
job descriptions, requirement notes, resume templates or samples, cover letters with no work history, company profiles or decks, invoices,
offer letters, policies, timesheets, or unreadable scans. Judge each record from its name, file name and text.
The "name" we stored may be wrong (a heading like "Career Objective" or a file name): if it is a real resume, give the person's actual name as written in the text.
Return {"results":[{"id":number,"verdict":"real"|"junk","name":string|null,"type":"resume"|"job_description"|"template"|"cover_letter"|"company_document"|"unreadable"|"other","confidence":0..1,"reason":"one short sentence"}]}

${JSON.stringify(batch.map((p) => ({ id: p.id, name: p.full_name, files: p.files, has_email: p.has_email, has_phone: p.has_phone, has_linkedin: p.has_linkedin,
      title: p.current_designation, company: p.current_org, years: p.total_exp_months ? Math.round(p.total_exp_months / 12) : null, jobs_found: p.jobs, text: p.text })))}`, 1600, { feature: 'quality_review' });
    for (const r of res.results ?? []) {
      if (!batch.some((p) => p.id === r.id) || !['real', 'junk'].includes(r.verdict)) continue;
      const conf = Math.max(0, Math.min(1, Number(r.confidence) || 0));
      const verdict = r.verdict === 'junk' ? (conf >= 0.7 ? 'junk' : 'suspect') : conf >= 0.6 ? 'real' : 'suspect';
      await q(`UPDATE persons SET quality = $2, quality_score = $3, quality_reasons = $4, quality_type = $5, quality_source = 'ai', quality_checked_at = now() WHERE id = $1`,
        [r.id, verdict, Math.round(r.verdict === 'junk' ? conf * 100 : (1 - conf) * 100), JSON.stringify([`AI: ${String(r.reason ?? '').slice(0, 200)}`]), r.verdict === 'junk' ? String(r.type ?? 'other') : 'resume']);
      // AI read the real name off the resume: fix headings / file names that became names
      if (r.verdict === 'real' && r.name && isPlausibleName(tidyName(String(r.name)))) {
        const cur = batch.find((p) => p.id === r.id)!;
        const name = tidyName(String(r.name));
        if (name !== cur.full_name && !isPlausibleName(tidyName(cur.full_name ?? '')) && String(cur.text ?? '').toLowerCase().includes(name.toLowerCase().split(' ')[0])) {
          await q('UPDATE persons SET full_name = $2, updated_at = now() WHERE id = $1', [r.id, name]);
          await q(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('person', $1, 'rename', $2)`, [r.id, JSON.stringify({ from: cur.full_name, to: name, source: 'ai' })]).catch(() => undefined);
        }
      }
      checked++; if (verdict === 'junk') junk++;
    }
  }
  return { reviewed: checked, junk, remaining: Math.max(0, people.length - checked) };
}

export async function archive(ids: number[], reason: string, userId?: number) {
  const live = await q(`SELECT DISTINCT person_id FROM placements WHERE person_id = ANY($1) AND status <> 'ended'`, [ids]);
  const ok = ids.filter((id) => !live.some((l) => l.person_id === id));
  await q(`UPDATE persons SET archived_at = now(), archived_reason = $2 WHERE id = ANY($1) AND archived_at IS NULL`, [ok, reason]);
  await q(`UPDATE dedupe_pairs SET status = 'dismissed', decided_by = $2, updated_at = now() WHERE status = 'open' AND (a = ANY($1) OR b = ANY($1))`, [ok, userId ?? null]);
  return { archived: ok.length, skipped_on_assignment: ids.length - ok.length };
}
export async function restore(ids: number[]) {
  await q(`UPDATE persons SET archived_at = NULL, archived_reason = NULL, quality = 'verified', quality_source = 'manual', quality_reasons = '[]', quality_checked_at = now() WHERE id = ANY($1)`, [ids]);
  return { restored: ids.length };
}
export async function markReal(ids: number[]) {
  await q(`UPDATE persons SET quality = 'verified', quality_source = 'manual', quality_reasons = '[]', quality_checked_at = now() WHERE id = ANY($1)`, [ids]);
  return { verified: ids.length };
}
/** Archive everything judged junk: by AI with good confidence, or by rules with a high score. */
export async function archiveAllJunk(userId?: number) {
  const ids = (await q(`SELECT id FROM persons WHERE archived_at IS NULL AND quality = 'junk' AND (quality_source = 'ai' OR quality_score >= 80)`)).map((r) => r.id);
  return ids.length ? archive(ids, 'junk (bulk clean-up)', userId) : { archived: 0, skipped_on_assignment: 0 };
}

export async function qualityList(filter: string, limit = 200, offset = 0) {
  const where = filter === 'archived' ? 'p.archived_at IS NOT NULL'
    : filter === 'verified' ? "p.archived_at IS NULL AND p.quality IN ('verified')"
    : filter === 'real' ? "p.archived_at IS NULL AND p.quality = 'real'"
    : filter === 'suspect' ? "p.archived_at IS NULL AND p.quality = 'suspect'"
    : "p.archived_at IS NULL AND p.quality = 'junk'";
  const rows = await q(`SELECT p.id, p.full_name, p.email, p.phone, p.quality, p.quality_score, p.quality_reasons, p.quality_type, p.quality_source, p.archived_at, p.archived_reason,
      p.current_designation, p.current_org, p.created_at, left(regexp_replace(coalesce(p.resume_text, ''), '\\s+', ' ', 'g'), 260) AS preview,
      (SELECT string_agg(d.filename, ' | ') FROM documents d WHERE d.person_id = p.id) AS files, count(*) OVER() AS total
    FROM persons p WHERE ${where} ORDER BY p.quality_score DESC NULLS LAST, p.id LIMIT $1 OFFSET $2`, [limit, offset]);
  const stats = await one(`SELECT count(*) FILTER (WHERE archived_at IS NULL)::int AS live,
      count(*) FILTER (WHERE archived_at IS NULL AND quality = 'unchecked')::int AS unchecked,
      count(*) FILTER (WHERE archived_at IS NULL AND quality = 'real')::int AS real,
      count(*) FILTER (WHERE archived_at IS NULL AND quality = 'verified')::int AS verified,
      count(*) FILTER (WHERE archived_at IS NULL AND quality = 'suspect')::int AS suspect,
      count(*) FILTER (WHERE archived_at IS NULL AND quality = 'junk')::int AS junk,
      count(*) FILTER (WHERE archived_at IS NULL AND quality IN ('suspect','junk') AND coalesce(quality_source,'rules') = 'rules')::int AS ai_pending,
      count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived FROM persons`);
  return { stats: { ...stats, ai_enabled: llmEnabled() }, total: Number(rows[0]?.total ?? 0), items: rows };
}
