/**
 * Find each candidate's public LinkedIn profile URL.
 *
 * 1. The resume itself (and LinkedIn "Save to PDF" exports) usually carries it: taken as is.
 * 2. Otherwise Claude runs a web search restricted to linkedin.com with the person's name, current title, employers
 *    and city, then picks the matching profile from the results or says none match.
 *
 * Only the URL and the search result's title/snippet are used. LinkedIn pages are never opened or scraped.
 * A URL is accepted only if it appeared in the search results (no invented links). High confidence is saved on the
 * profile; medium confidence waits for a recruiter to confirm; low confidence is recorded as not found.
 */
import { q, one } from '../db/index.js';
import { config } from '../config.js';
import { llmEnabled } from './llm.js';
import { recordUsage, checkBudget } from './aiUsage.js';
import { linkedinSlug } from './dedupe.js';

export const ACCEPT = 0.85, SUGGEST = 0.55;
export const linkedinEnabled = () => llmEnabled();

export function normaliseLinkedIn(u: string) {
  const slug = String(u).match(/linkedin\.com\/in\/([^/?#\s]+)/i)?.[1];
  return slug ? `https://www.linkedin.com/in/${decodeURIComponent(slug).replace(/\/$/, '')}` : null;
}

class CreditError extends Error {}

async function searchCall(prompt: string, personId?: number) {
  await checkBudget();
  const body = {
    model: config.llm.fastModel, max_tokens: 900,
    system: 'You match job candidates to their public LinkedIn profiles using web search results. Never invent URLs: only use profile URLs that appear in your search results. Reply with one JSON object and nothing else.',
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2, allowed_domains: ['linkedin.com'] }],
    messages: [{ role: 'user', content: prompt }],
  };
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': config.llm.anthropicKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body),
    });
    if (res.ok) { const data: any = await res.json(); await recordUsage({ feature: 'linkedin_lookup', person_id: personId }, data.model ?? body.model, data.usage, true, null, 0); return data; }
    const text = await res.text();
    await recordUsage({ feature: 'linkedin_lookup', person_id: personId }, body.model, null, false, `${res.status}: ${text.slice(0, 150)}`, 0);
    if (/credit balance|billing|insufficient/i.test(text)) throw new CreditError('Anthropic credit has run out: add funds in the Claude Console, then run the LinkedIn pass again');
    if (/web search is not enabled/i.test(text)) throw new CreditError('Web search is turned off for your Anthropic organisation (Claude Console > settings)');
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await new Promise((r) => setTimeout(r, (2 ** attempt) * 4000)); continue; }
    throw new Error(`LLM ${res.status}: ${text.slice(0, 200)}`);
  }
}

/** Look up one person. Returns what was stored. */
export async function findLinkedIn(personId: number, force = false) {
  const p = await one(`SELECT id, full_name, current_designation, current_org, city, state, country, linkedin_url, linkedin_status, total_exp_months FROM persons WHERE id = $1`, [personId]);
  if (!p) throw new Error('Person not found');
  if (p.linkedin_url) return { status: p.linkedin_status ?? 'from_resume', url: p.linkedin_url }; // already known: no search, no credit
  if (!force && p.linkedin_status === 'rejected') return { status: p.linkedin_status, url: null };
  // last free check before paying for a search: the person's own files
  const fromFiles = await scanFilesForLinkedIn([personId]);
  if (fromFiles.from_text || fromFiles.from_files) { const u = (await one('SELECT linkedin_url FROM persons WHERE id = $1', [personId]))!.linkedin_url; return { status: 'from_resume', url: u }; }
  const jobs = await q(`SELECT employer, title, to_char(start_date, 'YYYY') AS s, coalesce(to_char(end_date, 'YYYY'), 'now') AS e FROM employment_entries WHERE person_id = $1 ORDER BY start_date DESC NULLS LAST LIMIT 5`, [personId]);
  const edu = (await one('SELECT education FROM persons WHERE id = $1', [personId]))?.education ?? [];
  const skills = (await q('SELECT skill FROM person_skills WHERE person_id = $1 ORDER BY months DESC LIMIT 6', [personId])).map((s) => s.skill);
  const facts = {
    name: p.full_name, current: [p.current_designation, p.current_org].filter(Boolean).join(' at ') || null,
    location: [p.city, p.state, p.country].filter(Boolean).join(', ') || null, years_experience: p.total_exp_months ? Math.round(p.total_exp_months / 12) : null,
    employers: jobs.map((j) => `${j.title ?? ''} @ ${j.employer ?? ''} (${j.s ?? '?'}-${j.e})`), education: edu.map((e: any) => e.text).slice(0, 2), skills,
  };
  const prompt = `Find this candidate's own LinkedIn profile (linkedin.com/in/...). Search with their name plus current company or title, and city if useful.
A match needs the same name AND at least one more matching fact (a current or past employer, title or field, location or education).
Many people share Indian names: if the results show someone at a different company in a different field, that is NOT a match.
Candidate: ${JSON.stringify(facts)}
Return {"url": string|null, "confidence": number between 0 and 1, "evidence": "which facts in the search result match", "others": [{"url": string, "why_not": string}]}`;
  const res = await searchCall(prompt, personId);
  // URLs the search actually returned
  const seen = new Map<string, { title?: string }>();
  for (const block of res.content ?? []) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) for (const r of block.content) { const u = r.url && normaliseLinkedIn(r.url); if (u) seen.set(u, { title: r.title }); }
    if (block.type === 'text') for (const c of block.citations ?? []) { const u = c.url && normaliseLinkedIn(c.url); if (u && !seen.has(u)) seen.set(u, { title: c.title }); }
  }
  const text = (res.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  let ans: any = {};
  try { ans = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { ans = {}; }
  const url = ans.url ? normaliseLinkedIn(ans.url) : null;
  const inResults = !!url && seen.has(url);
  const conf = inResults ? Math.max(0, Math.min(1, Number(ans.confidence) || 0)) : 0;
  const candidates = [...seen.entries()].slice(0, 5).map(([u, v]) => ({ url: u, title: v.title ?? null, picked: u === url }));
  // never reuse a URL that already belongs to someone else (then it's a duplicate question, not a lookup)
  const owner = url ? await one(`SELECT id FROM persons WHERE id <> $1 AND lower(linkedin_url) LIKE $2 LIMIT 1`, [personId, `%/in/${linkedinSlug(url)}%`]) : null;
  let status: string;
  if (url && conf >= ACCEPT && !owner) status = 'found';
  else if (url && conf >= SUGGEST) status = 'suggested';
  else status = 'not_found';
  await q(`UPDATE persons SET linkedin_url = CASE WHEN $2 = 'found' THEN $3 ELSE linkedin_url END, linkedin_status = $2, linkedin_candidates = $4,
      linkedin_confidence = $5, linkedin_evidence = $6, linkedin_checked_at = now() WHERE id = $1`,
    [personId, status, url, JSON.stringify(candidates), conf || null, owner ? `Same profile is already on record #${owner.id}: possible duplicate. ${ans.evidence ?? ''}`.slice(0, 400) : String(ans.evidence ?? '').slice(0, 400)]);
  return { status, url: status === 'not_found' ? null : url, confidence: conf, evidence: ans.evidence ?? null, candidates };
}

/** One pass over many people (an import, or the whole database). Stops cleanly if credit runs out. */
export async function linkedinPass(opts: { ids?: number[]; all?: boolean; retryNotFound?: boolean; limit?: number; onProgress?: (p: any) => Promise<void> }) {
  if (!linkedinEnabled()) throw new Error('AI is not configured (ANTHROPIC_API_KEY), so LinkedIn profiles cannot be looked up');
  const where = opts.ids?.length ? 'id = ANY($2)' : `(linkedin_status IS NULL${opts.retryNotFound ? " OR linkedin_status IN ('not_found','error')" : ''})`;
  const people = await q(`SELECT id FROM persons WHERE archived_at IS NULL AND quality NOT IN ('junk') AND linkedin_url IS NULL
      AND coalesce(linkedin_status, '') NOT IN ('confirmed','rejected','suggested') AND ${where} ORDER BY coalesce(resume_date, updated_at) DESC LIMIT $1`,
    opts.ids?.length ? [opts.limit ?? 100000, opts.ids] : [opts.limit ?? 100000]);
  const stats = { total: people.length, done: 0, found: 0, suggested: 0, not_found: 0, errors: 0, stopped: null as string | null };
  let i = 0;
  const worker = async () => {
    while (i < people.length && !stats.stopped) {
      const id = people[i++].id;
      try {
        const r = await findLinkedIn(id);
        (stats as any)[r.status] = ((stats as any)[r.status] ?? 0) + 1;
      } catch (e: any) {
        if (e instanceof CreditError) { stats.stopped = e.message; break; }
        stats.errors++;
        await q(`UPDATE persons SET linkedin_status = 'error', linkedin_evidence = $2, linkedin_checked_at = now() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]);
      }
      stats.done++;
      if (stats.done % 10 === 0) await opts.onProgress?.({ ...stats });
    }
  };
  await Promise.all([worker(), worker(), worker()]); // three at a time keeps well inside API rate limits
  return stats;
}

/**
 * Free pass over existing profiles: find links already in their resumes (visible text, wrapped LinkedIn-export lines,
 * or hidden behind a clickable "LinkedIn" word in the stored file). No search, no credit.
 */
export async function scanFilesForLinkedIn(ids?: number[], onProgress?: (p: any) => Promise<void>) {
  const { findLinkedInInFile } = await import('./extract.js');
  const { readFile, mimeFromName } = await import('./storage.js');
  const people = await q(`SELECT id, resume_text FROM persons WHERE linkedin_url IS NULL AND archived_at IS NULL ${ids?.length ? 'AND id = ANY($1)' : ''} ORDER BY id`, ids?.length ? [ids] : []);
  const stats = { total: people.length, done: 0, from_text: 0, from_files: 0, none: 0 };
  for (const p of people) {
    let url: string | null = null;
    const text = String(p.resume_text ?? '').replace(/(linkedin\.com\/in\/[\w\-%]*-)\s*\n\s*([\w\-%]+)/gi, '$1$2');
    const m = text.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w\-%]+/i)?.[0];
    if (m) { url = normaliseLinkedIn(m); if (url) stats.from_text++; }
    if (!url) {
      const docs = await q(`SELECT storage_path, mime, filename FROM documents WHERE person_id = $1 AND coalesce(storage_path, '') <> '' AND NOT sensitive
        AND coalesce(doc_class, 'resume') IN ('resume', 'other') ORDER BY id DESC LIMIT 5`, [p.id]);
      for (const d of docs) {
        try { url = await findLinkedInInFile(await readFile(d.storage_path), d.mime ?? mimeFromName(d.filename), d.filename); } catch { url = null; }
        if (url) { url = normaliseLinkedIn(url); stats.from_files++; break; }
      }
    }
    if (url) await q(`UPDATE persons SET linkedin_url = $2, linkedin_status = 'from_resume', linkedin_checked_at = now() WHERE id = $1`, [p.id, url]);
    else stats.none++;
    stats.done++;
    if (stats.done % 50 === 0) await onProgress?.({ ...stats });
  }
  return stats;
}

/** Scope: one import (people created or updated by it) or the whole database. */
const scopeSql = (importJobId?: number) => importJobId
  ? `archived_at IS NULL AND id IN (SELECT person_id FROM documents WHERE import_job_id = ${Number(importJobId)} AND person_id IS NOT NULL)`
  : 'archived_at IS NULL';

export async function linkedinSummary(importJobId?: number) {
  const s = await one(`SELECT count(*)::int AS people,
      count(*) FILTER (WHERE linkedin_url IS NOT NULL)::int AS with_linkedin,
      count(*) FILTER (WHERE linkedin_url IS NULL)::int AS without_linkedin,
      count(*) FILTER (WHERE linkedin_status = 'from_resume')::int AS from_resume,
      count(*) FILTER (WHERE linkedin_status = 'found')::int AS found,
      count(*) FILTER (WHERE linkedin_status = 'confirmed')::int AS confirmed,
      count(*) FILTER (WHERE linkedin_status = 'suggested')::int AS suggested,
      count(*) FILTER (WHERE linkedin_url IS NULL AND linkedin_status IN ('not_found','error','rejected'))::int AS not_found,
      count(*) FILTER (WHERE linkedin_url IS NULL AND linkedin_status IS NULL)::int AS not_checked
    FROM persons WHERE ${scopeSql(importJobId)}`);
  return { ...s, enabled: linkedinEnabled() };
}

const LI_SORTS: Record<string, string> = {
  smart: "(linkedin_status = 'suggested') DESC NULLS LAST, lower(full_name), id",
  name: 'lower(full_name), id', name_desc: 'lower(full_name) DESC, id',
  newest: 'created_at DESC, id DESC', oldest: 'created_at, id',
  updated: 'updated_at DESC NULLS LAST, id DESC', checked: 'linkedin_checked_at DESC NULLS LAST, id DESC',
  confidence: 'linkedin_confidence DESC NULLS LAST, lower(full_name)', company: 'lower(current_org) NULLS LAST, lower(full_name)',
  city: 'lower(city) NULLS LAST, lower(full_name)', experience: 'total_exp_months DESC NULLS LAST, lower(full_name)',
};
export const LINKEDIN_SORTS = Object.keys(LI_SORTS);
export async function linkedinList(filter: string, offset = 0, importJobId?: number, search?: string, sort = 'smart') {
  const where = filter === 'all' ? 'true'
    : filter === 'has' ? 'linkedin_url IS NOT NULL'
    : filter === 'suggested' ? "linkedin_url IS NULL AND linkedin_status = 'suggested'"
    : filter === 'not_found' ? "linkedin_url IS NULL AND linkedin_status IN ('not_found','error','rejected')"
    : 'linkedin_url IS NULL';
  const params: any[] = [offset];
  let find = '';
  const t = String(search ?? '').trim();
  if (t) {
    // name, email, phone, company, title, city or the LinkedIn link itself; every word must match somewhere
    const words = t.split(/\s+/).slice(0, 6);
    find = words.map((w) => { params.push(`%${w.replace(/[%_\\]/g, '\\$&')}%`); const i = params.length;
      return `(full_name ILIKE $${i} OR email ILIKE $${i} OR phone ILIKE $${i} OR current_org ILIKE $${i} OR current_designation ILIKE $${i} OR city ILIKE $${i} OR linkedin_url ILIKE $${i} OR array_to_string(alt_emails, ' ') ILIKE $${i} OR array_to_string(tech_roles, ' ') ILIKE $${i})`; }).join(' AND ');
  }
  return q(`SELECT id, full_name, current_designation, current_org, city, email, phone, total_exp_months, tech_roles, created_at, linkedin_url, linkedin_status, linkedin_candidates, linkedin_confidence, linkedin_evidence, linkedin_checked_at,
      count(*) OVER() AS total
    FROM persons WHERE ${scopeSql(importJobId)} AND ${where}${find ? ` AND ${find}` : ''} ORDER BY ${LI_SORTS[sort] ?? LI_SORTS.smart} LIMIT 200 OFFSET $1`, params);
}

/** Recruiter decision on a lookup: confirm a URL (picked from candidates or typed), or say none is right. */
export async function decideLinkedIn(personId: number, decision: { url?: string | null; reject?: boolean; remove?: boolean }) {
  if (decision.remove) {
    await q(`UPDATE persons SET linkedin_url = NULL, linkedin_status = NULL, linkedin_candidates = '[]', linkedin_checked_at = now() WHERE id = $1`, [personId]);
    return { ok: true, status: null };
  }
  if (decision.reject) {
    await q(`UPDATE persons SET linkedin_status = 'rejected', linkedin_url = CASE WHEN linkedin_status = 'found' THEN NULL ELSE linkedin_url END, linkedin_checked_at = now() WHERE id = $1`, [personId]);
    return { ok: true, status: 'rejected' };
  }
  const url = decision.url ? normaliseLinkedIn(decision.url) : null;
  if (!url) throw new Error('That is not a linkedin.com/in/ profile link');
  await q(`UPDATE persons SET linkedin_url = $2, linkedin_status = 'confirmed', linkedin_checked_at = now() WHERE id = $1`, [personId, url]);
  return { ok: true, status: 'confirmed', url };
}
