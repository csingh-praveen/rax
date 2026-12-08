/**
 * Candidate names. Resumes put headings ("Career Objective", "Professional Synopsis") and sentence fragments
 * ("To The It Industry") where a parser expects the name, and archive file names carry numbers, roles, cities
 * and years ("025 Sr Java Developer Dhamodharan J.docx", "00 JAVA J2EE SolutionsArchitect Kiran Pailkar Mumbai 16yrs").
 * Every source is tried (labelled "Name:", top lines, the line next to the contact details, the file name, the email
 * address) and the candidates are scored; sources that agree win.
 */
import { CITIES } from './cities.js';
import { SKILL_ALIASES } from './skills.js';

const HEADING = new Set(`objective objectives career summary professional synopsis profile profiles experience experiences years year yrs exp total
industry development developments model methodology methodologies agile waterfall scrum skills skill technical technologies technology tools education
educational qualification qualifications declaration personal details detail contact contacts resume resumes curriculum vitae cv biodata bio data project projects
responsibilities responsibility roles role achievements achievement awards certifications certification languages hobbies interests strengths
references reference page overview introduction about me myself key expertise competencies core areas domain knowledge environment client clients
company companies organization organisation employer employment work history duration present current address mobile phone email linkedin
software hardware application applications system systems solutions solution services service team teams management manager business
architect architects developer developers engineer engineers consultant consultants analyst analysts lead leads senior junior sr jr trainee intern
fresher associate executive specialist administrator admin designer tester programmer head director officer member staff principal
updated final new copy draft latest version doc docx pdf file scan img image photo sample template format`.split(/\s+/));
const FILLER = new Set(['naukri', 'monster', 'indeed', 'shine', 'timesjobs', 'foundit', 'linkedin', 'to', 'the', 'and', 'of', 'in', 'for', 'with', 'at', 'on', 'by', 'as', 'an', 'a', 'is', 'my', 'i', 'am', 'from', 'into', 'using', 'over', 'having', 'year', 'years']);
// words from the skills taxonomy ("java", "j2ee", "sap", "fico", "azure", ...)
const TECH = new Set<string>();
// single-word skill names and aliases only (multi-word aliases would ban ordinary words like "real" or "journey")
for (const [name, aliases] of Object.entries(SKILL_ALIASES)) for (const w of [name, ...aliases]) if (!/\s/.test(w) && w.length >= 2) TECH.add(w.toLowerCase());
for (const w of ['j2ee', 'jee', 'java', 'dotnet', 'net', 'sap', 'oracle', 'fullstack', 'full', 'stack', 'frontend', 'backend', 'front', 'end', 'back', 'devops', 'qa', 'ui', 'ux', 'etl', 'bi', 'erp', 'crm', 'aws', 'gcp', 'azure', 'data', 'cloud', 'mobile', 'web', 'it']) TECH.add(w);
const CITY = new Set(Object.keys(CITIES).flatMap((c) => c.split(' ')));
['india', 'usa', 'uk', 'uae', 'dubai', 'singapore', 'ncr', 'gurgaon', 'noida', 'delhi', 'bangalore', 'bengaluru', 'remote', 'onsite', 'hybrid'].forEach((c) => CITY.add(c));

const tokens = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)|(\d)([A-Za-z])/g, '$1$3 $2$4').split(/[\s_\-–—.,()[\]{}|:;/\\+&@#"']+/).filter(Boolean);
const isWordy = (t: string) => /^[A-Za-z][A-Za-z']*$/.test(t);
const bad = (t: string) => { const w = t.toLowerCase(); return HEADING.has(w) || FILLER.has(w) || (TECH.has(w) && w.length > 1) || CITY.has(w); };

export function tidyName(s: string) {
  return s.trim().split(/\s+/).map((t) => (t.length === 1 ? t.toUpperCase() : t.length === 2 && t.endsWith('.') ? t[0].toUpperCase() + '.'
    : /^[A-Z]+$/.test(t) || /^[a-z]+$/.test(t) ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : t)).join(' ');
}

/** Could this be a person's name? 2-4 words (initials allowed), no headings, tech words, cities, digits or sentence words. */
export function isPlausibleName(s?: string | null) {
  if (!s) return false;
  const raw = s.trim();
  if (raw.length < 3 || raw.length > 45 || /\d|@|https?:|www\.|[:;!?]/.test(raw) || /[.,]$/.test(raw) && !/\b[A-Z]\.$/.test(raw)) return false;
  const t = raw.replace(/\./g, ' ').split(/\s+/).filter(Boolean);
  if (t.length < 2 || t.length > 4) return false;
  if (!t.every((x) => /^[A-Za-z][A-Za-z'-]*$/.test(x))) return false;
  if (!t.some((x) => x.length >= 3)) return false;
  if (t.filter((x) => x.length === 1).length > 2) return false;
  if (t.some((x) => x.length > 1 && bad(x))) return false;
  // sentence case fragments ("development of reports") are not names: names are capitalised or all caps
  if (!t.every((x) => /^[A-Z]/.test(x))) return false;
  return true;
}

/** "025 Sr Java Developer Dhamodharan J" -> "Dhamodharan J"; "Resume2022 Ash V" -> "Ash V"; "Kiran_Pailkar_CV_updated" -> "Kiran Pailkar". */
export function nameFromFilename(filename: string) {
  const t = tokens(String(filename).replace(/\.[a-z0-9]{2,5}$/i, ''));
  // runs of name-like words (initials allowed), split wherever a number, role, tech, city or filler word sits
  const runs: string[][] = [];
  let cur: string[] = [];
  for (const x of t) {
    if (isWordy(x) && !(x.length > 1 && bad(x))) cur.push(x);
    else { if (cur.length) runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  const good = runs.map((r) => r.slice(0, 4)).filter((r) => r.length >= 2 || (r.length === 1 && r[0].length >= 3));
  // prefer two-to-four word runs, then the last one (names usually follow the role in archive file names)
  const pick = [...good].sort((a, b) => Number(b.length >= 2) - Number(a.length >= 2))[0];
  if (!pick) return null;
  const best = good.filter((r) => r.length >= 2).pop() ?? pick;
  return tidyName(best.join(' '));
}

/** "kiran.pailkar88@gmail.com" -> "Kiran Pailkar" (only when it splits cleanly into two or three name words). */
export function nameFromEmail(email?: string | null) {
  const local = String(email ?? '').split('@')[0];
  const parts = local.split(/[._\-]+|\d+/).filter((p) => p.length >= 2 && /^[a-z]+$/i.test(p));
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => bad(p))) return null;
  return tidyName(parts.join(' '));
}

export interface NameSources { text?: string | null; filename?: string | null; email?: string | null; parsed?: string | null; current?: string | null }

/** Best name from every source; null when nothing looks like a name. */
export function bestName(src: NameSources): { name: string; source: string; score: number } | null {
  const text = String(src.text ?? '').replace(/\r/g, '');
  const lines = text.split('\n').map((l) => l.replace(/^[\s•*\-–|]+|[\s•*\-–|]+$/g, '').replace(/\s{2,}/g, ' ').trim()).filter(Boolean).slice(0, 25);
  const cands: { name: string; source: string; score: number }[] = [];
  const add = (n: string | null | undefined, source: string, score: number) => { if (n && isPlausibleName(tidyName(n))) cands.push({ name: tidyName(n), source, score }); };
  const labelled = text.match(/^\s*(?:full\s*)?name\s*[:\-–]\s*([A-Za-z .'-]{3,45})$/im)?.[1];
  add(labelled, 'labelled', 90);
  add(src.parsed, 'parser', 60);
  lines.slice(0, 8).forEach((l, i) => {
    add(l, 'top line', 62 - i * 3);
    // "Kiran Pailkar | Java Architect" / "KIRAN PAILKAR, Mumbai"
    const head = l.split(/\s*[|,–—•]\s*|\s{3,}/)[0];
    if (head !== l) add(head, 'top line', 58 - i * 3);
  });
  // the line right above the contact details
  const ci = lines.findIndex((l) => /@|\+?\d[\d\s-]{8,}/.test(l));
  if (ci > 0) add(lines[ci - 1], 'above contact', 64);
  add(src.filename ? nameFromFilename(src.filename) : null, 'file name', 55);
  add(nameFromEmail(src.email), 'email', 45);
  if (src.current) add(src.current, 'current', 50);
  if (!cands.length) return null;
  // agreement: words shared with the email address, the file name or the top of the resume
  const emailLocal = String(src.email ?? '').split('@')[0].toLowerCase();
  const fileT = tokens(String(src.filename ?? '')).map((x) => x.toLowerCase());
  const top = lines.slice(0, 12).join(' ').toLowerCase();
  for (const c of cands) {
    const w = c.name.toLowerCase().split(/\s+/).filter((x) => x.length >= 3);
    if (w.some((x) => emailLocal.includes(x))) c.score += 20;
    if (w.some((x) => fileT.includes(x))) c.score += 15;
    if (c.source !== 'top line' && w.every((x) => top.includes(x))) c.score += 10;
    if (c.name.split(' ').length >= 2 && c.name.split(' ').every((x) => x.length > 1)) c.score += 3; // full words beat initials
  }
  return cands.sort((a, b) => b.score - a.score)[0];
}

/**
 * Repair names of people already imported: anything that is not a plausible person's name (headings, sentences,
 * file names with numbers and roles) is replaced by the best name found in their resume text, file names or email.
 */
export async function fixNames(onProgress?: (p: any) => Promise<void>) {
  const { q } = await import('../db/index.js');
  const people = await q(`SELECT p.id, p.full_name, p.email, p.resume_text, p.alt_emails,
      (SELECT array_agg(filename ORDER BY (variant = 'original') DESC NULLS LAST, id) FROM documents d WHERE d.person_id = p.id) AS files
    FROM persons p ORDER BY p.id`);
  const stats = { checked: 0, renamed: 0, not_found: 0, examples: [] as string[] };
  for (const p of people) {
    stats.checked++;
    if (isPlausibleName(tidyName(p.full_name ?? ''))) {
      if (p.full_name !== tidyName(p.full_name)) await q('UPDATE persons SET full_name = $2 WHERE id = $1', [p.id, tidyName(p.full_name)]); // "KIRAN PAILKAR" -> "Kiran Pailkar"
      continue;
    }
    let best: ReturnType<typeof bestName> = null;
    for (const f of [...(p.files ?? []), null]) {
      const b = bestName({ text: p.resume_text, filename: f, email: p.email ?? p.alt_emails?.[0] });
      if (b && (!best || b.score > best.score)) best = b;
    }
    // the old "name" may itself be a file name ("025 Sr Java Developer Dhamodharan J")
    const fromOld = nameFromFilename(p.full_name ?? '');
    if (!best && fromOld && isPlausibleName(fromOld)) best = { name: fromOld, source: 'old name', score: 50 };
    if (best && best.name !== p.full_name) {
      await q('UPDATE persons SET full_name = $2, updated_at = now() WHERE id = $1', [p.id, best.name]);
      await q(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('person', $1, 'rename', $2)`, [p.id, JSON.stringify({ from: p.full_name, to: best.name, source: best.source })]).catch(() => undefined);
      stats.renamed++;
      if (stats.examples.length < 8) stats.examples.push(`${p.full_name} -> ${best.name}`);
    } else if (!best) stats.not_found++;
    if (stats.checked % 200 === 0) await onProgress?.({ ...stats });
  }
  return stats;
}
