import { findSkills, canonicalSkill, practiceFromSkills, seniorityFromMonths } from './skills.js';
import { llmJson, aiOnImport } from './llm.js';
import { structureResume } from './resumeProfile.js';
import { recordExample } from './learned.js';

// ---------------------------------------------------------------- document classification
export const DOC_CLASSES = ['resume', 'contract', 'offer_letter', 'timesheet', 'invoice', 'id_proof', 'bank', 'certificate', 'other'] as const;
export type DocClass = (typeof DOC_CLASSES)[number];
export const SENSITIVE_CLASSES: DocClass[] = ['id_proof', 'bank'];

const CLASS_SIGNALS: Record<Exclude<DocClass, 'other'>, RegExp[]> = {
  resume: [/\b(work )?experience\b/i, /\bskills?\b/i, /\beducation\b/i, /\bprofessional summary\b/i, /\bprojects?\b/i, /\bresponsibilities\b/i, /\bcurriculum vitae\b/i, /\bresume\b/i],
  contract: [/\bagreement\b/i, /\bhereinafter\b/i, /\bwhereas\b/i, /\bterminat(e|ion)\b/i, /\bindemnif/i, /\bgoverning law\b/i],
  offer_letter: [/\boffer letter\b/i, /pleased to offer/i, /date of joining/i, /\bcompensation\b/i, /\bannual ctc\b/i],
  timesheet: [/\btime ?sheet\b/i, /hours worked/i, /week ending/i, /\btotal hours\b/i],
  invoice: [/\btax invoice\b/i, /\binvoice (no|number|#)/i, /amount due/i, /\bgstin\b/i, /\bhsn|sac\b/i],
  id_proof: [/income tax department/i, /permanent account number/i, /\baadhaa?r\b/i, /\bpassport\b/i, /government of india/i, /unique identification/i],
  bank: [/\bifsc\b/i, /cancell?ed cheque/i, /bank statement/i, /account (no|number)/i],
  certificate: [/\bcertificate\b/i, /hereby certif/i, /successfully completed/i, /\bcredential id\b/i],
};

export function classifyDocument(text: string, filename = '', folderPath = ''): { docClass: DocClass; confidence: number } {
  const hint = `${filename} ${folderPath}`.toLowerCase();
  const scores: [DocClass, number][] = Object.entries(CLASS_SIGNALS).map(([k, pats]) => {
    let s = pats.reduce((acc, p) => acc + (p.test(text) ? 1 : 0), 0);
    if (k === 'resume' && /(resume|cv|profile)/.test(hint)) s += 2;
    if (k === 'contract' && /(contract|agreement|msa|sow)/.test(hint)) s += 2;
    if (k === 'offer_letter' && /offer/.test(hint)) s += 2;
    if (k === 'timesheet' && /timesheet/.test(hint)) s += 2;
    if (k === 'invoice' && /invoice/.test(hint)) s += 2;
    if (k === 'id_proof' && /(pan|aadhar|aadhaar|passport|\bid\b|kyc)/.test(hint)) s += 2;
    if (k === 'bank' && /(bank|cheque|ifsc)/.test(hint)) s += 2;
    return [k as DocClass, s];
  });
  scores.sort((a, b) => b[1] - a[1]);
  const [top, second] = scores;
  if (top[1] === 0) return { docClass: 'other', confidence: 0.3 };
  const confidence = Math.min(0.99, 0.5 + (top[1] - (second?.[1] ?? 0)) * 0.12 + top[1] * 0.04);
  return { docClass: top[0], confidence: Number(confidence.toFixed(2)) };
}

// ---------------------------------------------------------------- resume parsing
export interface ParsedEmployment {
  employer?: string; title?: string; start?: string; end?: string | null;
  location?: string; work_mode?: string; employment_type?: string; description?: string;
}
export interface ParsedResume {
  full_name?: string; email?: string; phone?: string; linkedin_url?: string;
  city?: string; state?: string; country?: string;
  headline?: string; summary?: string;
  total_exp_months?: number; stated_exp_months?: number;
  employment: ParsedEmployment[];
  skills: { skill: string; months: number; last_used?: string }[];
  certifications: string[]; education: { text: string }[];
  current_org?: string; current_designation?: string; current_start?: string;
  employment_type?: string; work_mode?: string; notice_days?: number;
  practice?: string; seniority?: string; primary_stack: string[];
  confidence: number; missing: string[]; method: 'heuristic' | 'llm';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE = `(?:${MON}\\s*['’]?\\s*\\d{2,4}|\\d{1,2}[\\/\\-.]\\d{2,4}|(?:19|20)\\d{2})`;
const RANGE_RE = new RegExp(`(${DATE})\\s*(?:-|–|—|to|till|until)\\s*(${DATE}|present|current|now|till date|to date|date|ongoing)`, 'i');

const ROLE_WORDS = /\b(engineer|developer|consultant|manager|analyst|architect|lead|specialist|administrator|admin|designer|intern|scientist|director|head|officer|tester|qa|programmer|associate|executive|devops|sre|owner|recruiter|coordinator|expert|trainee|member of technical staff|mts)\b/i;
const DEGREE_WORDS = /\b(b\.?\s?tech|b\.?e\b|bachelor|master|m\.?\s?tech|mba|m\.?sc|b\.?sc|bca|mca|ph\.?d|diploma|university|college|school|class (x|xii)|10th|12th|hsc|ssc|cgpa|gpa)\b/i;
const SECTION_RE = /^\s*(professional |work |employment |career )?(experience|employment history|work history|professional experience|career history|education|academic|qualifications?|skills|technical skills|key skills|core competencies|certifications?|projects|summary|profile|objective|achievements|awards|languages|personal details)\s*:?\s*$/i;

function parseDate(s: string, isEnd = false): string | null {
  const t = s.trim().toLowerCase();
  if (/present|current|now|date|ongoing/.test(t)) return null;
  let m = t.match(new RegExp(`^(${MON})\\s*['’]?\\s*(\\d{2,4})$`, 'i'));
  if (m) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    let y = Number(m[2]); if (y < 100) y += y > 50 ? 1900 : 2000;
    return `${y}-${String(mon).padStart(2, '0')}-01`;
  }
  m = t.match(/^(\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) {
    let y = Number(m[2]); if (y < 100) y += y > 50 ? 1900 : 2000;
    const mon = Math.min(12, Math.max(1, Number(m[1])));
    return `${y}-${String(mon).padStart(2, '0')}-01`;
  }
  m = t.match(/^((?:19|20)\d{2})$/);
  if (m) return `${m[1]}-${isEnd ? '12' : '01'}-01`;
  return null;
}

const monthsBetween = (a: string, b: string | null, today = new Date()) => {
  const s = new Date(a + 'T00:00:00Z');
  const e = b ? new Date(b + 'T00:00:00Z') : today;
  return Math.max(0, (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + (e.getUTCMonth() - s.getUTCMonth()) + 1);
};

/** Total months across possibly overlapping intervals (overlaps counted once). */
export function unionMonths(ranges: { start?: string; end?: string | null }[], today = new Date()): number {
  const iv = ranges.filter((r) => r.start).map((r) => {
    const s = new Date(r.start! + 'T00:00:00Z');
    const e = r.end ? new Date(r.end + 'T00:00:00Z') : today;
    return [s.getUTCFullYear() * 12 + s.getUTCMonth(), e.getUTCFullYear() * 12 + e.getUTCMonth() + 1] as [number, number];
  }).sort((a, b) => a[0] - b[0]);
  let total = 0, cur: [number, number] | null = null;
  for (const r of iv) {
    if (!cur || r[0] > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [...r] as [number, number]; }
    else cur[1] = Math.max(cur[1], r[1]);
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

import { CITIES } from './cities.js';
import { parseTimings, type Timings } from './timings.js';
import { bestName, isPlausibleName, tidyName } from './names.js';
export { CITIES };
const CITY_DISPLAY: Record<string, string> = { bangalore: 'Bengaluru', gurgaon: 'Gurugram', trivandrum: 'Thiruvananthapuram' };

function titleCase(s: string) { return s.replace(/\b\w/g, (c) => c.toUpperCase()); }

function splitTitleEmployer(header: string): { title?: string; employer?: string } {
  const h = header.replace(/\([^)]*\)?/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[\s•\-–*|,]+|[\s•\-–*|,:]+$/g, '').trim();
  if (!h) return {};
  const at = h.match(/^(.*?)\s+(?:at|@)\s+(.*)$/i);
  if (at) return { title: at[1].trim(), employer: at[2].trim() };
  const parts = h.split(/\s*(?:\||,|–|—|\s-\s)\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const ti = parts.findIndex((p) => ROLE_WORDS.test(p));
    if (ti >= 0) {
      const employer = parts.find((p, i) => i !== ti && !ROLE_WORDS.test(p) && !CITIES[p.toLowerCase()]);
      return { title: parts[ti], employer };
    }
    return { employer: parts[0], title: parts[1] };
  }
  return ROLE_WORDS.test(h) ? { title: h } : { employer: h };
}

function detectWorkMode(s: string): string | undefined {
  if (/\b(remote|work from home|wfh|fully remote)\b/i.test(s)) return 'remote';
  if (/\bhybrid\b/i.test(s)) return 'hybrid';
  if (/\b(on-?site|work from office|wfo|in-office|onsite)\b/i.test(s)) return 'onsite';
  return undefined;
}
function detectEmploymentType(s: string): string | undefined {
  if (/\bfreelanc/i.test(s)) return 'freelance';
  if (/\b(contract|contractor|c2h|contract-to-hire|third[- ]party payroll)\b/i.test(s)) return 'contract';
  if (/\bpart[- ]time\b/i.test(s)) return 'part_time';
  if (/\b(full[- ]time|permanent)\b/i.test(s)) return 'full_time';
  return undefined;
}

export function parseResumeHeuristic(raw: string, today = new Date()): ParsedResume {
  const text = raw.replace(/\r/g, '').replace(/[ \t]+/g, ' ');
  // blank lines are dropped: DOCX/PDF extraction inserts them between every paragraph
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const nonEmpty = lines;
  const out: ParsedResume = { employment: [], skills: [], certifications: [], education: [], primary_stack: [], confidence: 0, missing: [], method: 'heuristic' };

  out.email = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0]?.toLowerCase();
  const phone = text.match(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b|\+\d{1,3}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}/);
  if (phone) out.phone = normalisePhone(phone[0]);
  // LinkedIn "Save to PDF" exports wrap long profile URLs onto the next line: join them back first
  const liText = text.replace(/(linkedin\.com\/in\/[\w\-%]*-)\s*\n\s*([\w\-%]+)/gi, '$1$2');
  out.linkedin_url = liText.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w\-%]+/i)?.[0];

  // Name: scored across "Name:" labels, the top lines and the line above the contact details (never a heading or a sentence)
  out.full_name = bestName({ text, email: out.email })?.name;

  // Location
  const top = nonEmpty.slice(0, 15).join(' \n ').toLowerCase();
  const locLabel = text.match(/(?:location|address|based in|current location)\s*[:\-]\s*([^\n]+)/i)?.[1]?.toLowerCase();
  for (const scope of [locLabel, top, text.toLowerCase()]) {
    if (!scope) continue;
    const city = Object.keys(CITIES).sort((a, b) => b.length - a.length).find((c) => new RegExp(`\\b${c}\\b`).test(scope));
    if (city) { out.city = CITY_DISPLAY[city] ?? titleCase(city); [out.state, out.country] = CITIES[city]; break; }
  }

  // Sections
  const sectionAt: { name: string; idx: number }[] = [];
  lines.forEach((l, i) => { const m = l.match(SECTION_RE); if (m) sectionAt.push({ name: m[2].toLowerCase(), idx: i }); });
  const sectionOf = (i: number) => [...sectionAt].reverse().find((s) => s.idx <= i)?.name ?? '';
  const sectionLines = (re: RegExp) => {
    const s = sectionAt.find((x) => re.test(x.name)); if (!s) return [] as string[];
    const next = sectionAt.find((x) => x.idx > s.idx);
    return lines.slice(s.idx + 1, next ? next.idx : undefined).filter(Boolean);
  };

  const summaryLines = sectionLines(/summary|profile|objective/);
  if (summaryLines.length) out.summary = summaryLines.join(' ').slice(0, 700);

  // Employment: every date range outside education sections
  const rangeIdx = lines.map((l, i) => (RANGE_RE.test(l) ? i : -1)).filter((i) => i >= 0);
  const isBullet = (l?: string) => !!l && /^[•\-*–·▪➢✓]/.test(l);
  // Header lines directly above a date line (title / employer), never bullets or blank lines
  const headersFor = (i: number) => {
    const h: string[] = [];
    for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
      const l = lines[j];
      if (!l || isBullet(l) || RANGE_RE.test(l) || SECTION_RE.test(l) || l.length > 120) break;
      h.push(l);
    }
    return h;
  };
  const entries: ParsedEmployment[] = [];
  rangeIdx.forEach((i, k) => {
    const sec = sectionOf(i);
    const line = lines[i];
    if (/education|academic|qualification|certification/.test(sec)) return;
    const m = line.match(RANGE_RE)!;
    const headerSameLine = line.replace(m[0], '').replace(/[()\[\]]/g, ' ').trim();
    const prev = headersFor(i);
    const headerText = [headerSameLine, ...prev].filter(Boolean).join(' | ');
    if (DEGREE_WORDS.test(headerText) && !ROLE_WORDS.test(headerText)) return;
    const start = parseDate(m[1]); if (!start) return;
    const end = parseDate(m[2], true);
    const stop = rangeIdx[k + 1] !== undefined ? rangeIdx[k + 1] - headersFor(rangeIdx[k + 1]).length : lines.length;
    let descEnd = stop;
    for (let j = i + 1; j < stop; j++) if (SECTION_RE.test(lines[j])) { descEnd = j; break; }
    const description = lines.slice(i + 1, Math.max(i + 1, descEnd)).filter(Boolean).join('\n');
    const te = splitTitleEmployer(headerSameLine || prev[0] || '');
    if ((!te.title || !te.employer) && prev.length) {
      const alt = splitTitleEmployer(prev.join(' | '));
      te.title ??= alt.title; te.employer ??= alt.employer;
      if (te.title === te.employer) te.employer = undefined;
    }
    const cityHit = Object.keys(CITIES).find((c) => new RegExp(`\\b${c}\\b`, 'i').test(headerText));
    entries.push({
      ...te, start, end, description,
      location: cityHit ? (CITY_DISPLAY[cityHit] ?? titleCase(cityHit)) : undefined,
      work_mode: detectWorkMode(headerText + '\n' + description.slice(0, 300)),
      employment_type: detectEmploymentType(headerText),
    });
  });
  // the section-aware structurer knows project blocks ("Project #2 … Duration: Jan 2023 - Present") are not jobs: prefer its roles
  const sr = structureResume(raw, out.full_name);
  if (sr.experience.some((r) => r.start && (r.title || r.employer))) {
    entries.length = 0;
    for (const r of sr.experience) {
      if (!r.start) continue;
      const projText = r.projects.map((p) => [p.name && `Project: ${p.name}`, p.client && `Client: ${p.client}`, ...p.description, ...p.responsibilities, p.technologies.length ? `Environment: ${p.technologies.join(', ')}` : ''].filter(Boolean).join('\n'));
      const description = [...r.lines, r.technologies.length ? `Environment: ${r.technologies.join(', ')}` : '', ...projText].filter(Boolean).join('\n');
      entries.push({ title: r.title, employer: r.employer, start: r.start, end: r.end ?? null, description,
        location: r.location && CITIES[r.location.toLowerCase()] ? (CITY_DISPLAY[r.location.toLowerCase()] ?? r.location) : undefined,
        work_mode: detectWorkMode(r.header + '\n' + description.slice(0, 300)), employment_type: detectEmploymentType(r.header) });
    }
  }
  entries.sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''));
  out.employment = entries;

  const computed = unionMonths(entries, today);
  const stated = text.match(/(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years|yrs)(?:\s+of)?\s+(?:total\s+|overall\s+|professional\s+|it\s+|industry\s+)?(?:experience|exp)/i);
  if (stated) out.stated_exp_months = Math.round(Number(stated[1]) * 12);
  out.total_exp_months = out.stated_exp_months ?? (computed || undefined);

  const current = entries.find((e) => e.end === null) ?? entries[0];
  if (current) {
    out.current_org = current.employer; out.current_designation = current.title; out.current_start = current.start;
    out.work_mode = current.work_mode; out.employment_type = current.employment_type;
  }
  out.work_mode ??= detectWorkMode(text.match(/(?:work mode|preferred mode|working mode)\s*[:\-]\s*([^\n]+)/i)?.[1] ?? '');
  out.headline = nonEmpty.slice(1, 4).find((l) => l.length < 110 && ROLE_WORDS.test(l) && !RANGE_RE.test(l) && !l.includes('@')) ?? (current?.title && current?.employer ? `${current.title} at ${current.employer}` : current?.title);

  // Skills with months from the roles they appear in
  const skillMap = new Map<string, { months: number; last_used?: string }>();
  for (const e of entries) {
    const months = e.start ? monthsBetween(e.start, e.end ?? null, today) : 0;
    const lastUsed = e.end ?? today.toISOString().slice(0, 10);
    for (const s of findSkills(`${e.title ?? ''}\n${e.description ?? ''}`)) {
      const cur = skillMap.get(s) ?? { months: 0 };
      cur.months += months;
      if (!cur.last_used || lastUsed > cur.last_used) cur.last_used = lastUsed;
      skillMap.set(s, cur);
    }
  }
  for (const s of findSkills(text)) if (!skillMap.has(s)) skillMap.set(s, { months: 0 });
  out.skills = [...skillMap.entries()].map(([skill, v]) => ({ skill, months: Math.min(v.months, out.total_exp_months ?? v.months), last_used: v.last_used }));
  const recentCut = new Date(today.getTime() - 3 * 365 * 864e5).toISOString().slice(0, 10);
  out.primary_stack = [...out.skills]
    .sort((a, b) => (Number(b.last_used! >= recentCut) - Number(a.last_used! >= recentCut)) || b.months - a.months)
    .filter((s) => s.months > 0).slice(0, 6).map((s) => s.skill);
  if (!out.primary_stack.length) out.primary_stack = out.skills.slice(0, 6).map((s) => s.skill);

  out.certifications = sectionLines(/certification/).concat(
    nonEmpty.filter((l) => /\bcertified\b/i.test(l) && l.length < 120),
  ).map((l) => l.replace(/^[•\-*\s]+/, '')).filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 10);
  out.education = sectionLines(/education|academic|qualification/).filter((l) => DEGREE_WORDS.test(l)).slice(0, 5).map((t) => ({ text: t.replace(/^[•\-*\s]+/, '') }));

  const notice = text.match(/notice period\s*[:\-]?\s*(\d{1,3})\s*(days?|months?)/i);
  if (notice) out.notice_days = Number(notice[1]) * (/month/i.test(notice[2]) ? 30 : 1);
  else if (/immediate(ly)? (joiner|available)/i.test(text)) out.notice_days = 0;

  out.practice = practiceFromSkills(out.primary_stack.length ? out.primary_stack : out.skills.map((s) => s.skill));
  out.seniority = seniorityFromMonths(out.total_exp_months);
  return scoreConfidence(out);
}

function scoreConfidence(out: ParsedResume): ParsedResume {
  const checks: [string, boolean][] = [
    ['full_name', !!out.full_name], ['contact', !!(out.email || out.phone)], ['employment', out.employment.length > 0],
    ['skills', out.skills.length > 0], ['total_exp', out.total_exp_months != null], ['location', !!out.city],
  ];
  out.missing = checks.filter(([, ok]) => !ok).map(([k]) => k);
  out.confidence = Number((checks.filter(([, ok]) => ok).length / checks.length).toFixed(2));
  return out;
}

export function normalisePhone(p: string): string {
  const d = p.replace(/[^\d+]/g, '');
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  if (/^0[6-9]\d{9}$/.test(d)) return `+91${d.slice(1)}`;
  return d.startsWith('+') ? d : `+${d}`;
}

// ---------------------------------------------------------------- LLM-assisted parsing
const LLM_SCHEMA = `{
 "full_name": string|null, "email": string|null, "phone": string|null, "linkedin_url": string|null,
 "city": string|null, "state": string|null, "country": string|null, "headline": string|null, "summary": string|null,
 "stated_total_experience_years": number|null, "notice_days": number|null,
 "employment": [{"employer": string|null, "title": string|null, "start": "YYYY-MM-01"|null, "end": "YYYY-MM-01"|null (null = current),
   "location": string|null, "work_mode": "remote"|"hybrid"|"onsite"|null, "employment_type": "full_time"|"contract"|"freelance"|"part_time"|null,
   "skills_used": string[]}],
 "skills": string[], "certifications": string[], "education": string[]
}`;

/** Parse with the LLM when configured, validated against and merged with the heuristic result. */
export async function parseResume(text: string, today = new Date(), useAi?: boolean, feature = 'resume_parsing'): Promise<ParsedResume> {
  const base = parseResumeHeuristic(text, today);
  if (!(useAi ?? (await aiOnImport())) || text.length < 80) return base;
  try {
    const j: any = await llmJson(
      `Extract structured data from this resume. Use only facts written in it; use null when absent. Return JSON exactly matching:\n${LLM_SCHEMA}\n\nRESUME:\n${text.slice(0, 24000)}`, 4000, { feature },
    );
    const emp: ParsedEmployment[] = (j.employment ?? []).filter((e: any) => e && (e.employer || e.title)).map((e: any) => ({
      employer: e.employer ?? undefined, title: e.title ?? undefined,
      start: /^\d{4}-\d{2}-\d{2}$/.test(e.start ?? '') ? e.start : undefined,
      end: e.end === null ? null : (/^\d{4}-\d{2}-\d{2}$/.test(e.end ?? '') ? e.end : null),
      location: e.location ?? undefined, work_mode: e.work_mode ?? undefined, employment_type: e.employment_type ?? undefined,
      description: (e.skills_used ?? []).join(', '),
    }));
    // Guardrail: keep only skills that literally appear in the resume text
    const lowered = text.toLowerCase();
    const llmSkills = (j.skills ?? []).map((s: string) => canonicalSkill(s)).filter((s: string) => lowered.includes(s.toLowerCase()) || findSkills(text).includes(s));
    // what AI read as employers and titles, next to what the rules read: the learned rules use both
    void recordExample('resume_parse', null, 'ai', {
      ai: emp.map((e) => ({ employer: e.employer ?? null, title: e.title ?? null, start: e.start ?? null })),
      rules: base.employment.map((e) => ({ employer: e.employer ?? null, title: e.title ?? null, start: e.start ?? null })),
      skills_ai: (j.skills ?? []).slice(0, 40), name_ai: j.full_name ?? null, name_rules: base.full_name ?? null,
    });
    const merged: ParsedResume = {
      ...base,
      method: 'llm',
      full_name: j.full_name && isPlausibleName(tidyName(j.full_name)) ? tidyName(j.full_name) : base.full_name, email: j.email?.toLowerCase() ?? base.email,
      phone: j.phone ? normalisePhone(j.phone) : base.phone, linkedin_url: j.linkedin_url ?? base.linkedin_url,
      city: j.city ?? base.city, state: j.state ?? base.state, country: j.country ?? base.country,
      headline: j.headline ?? base.headline, summary: j.summary ?? base.summary,
      notice_days: j.notice_days ?? base.notice_days,
      employment: emp.length ? emp : base.employment,
      certifications: j.certifications?.length ? j.certifications : base.certifications,
      education: j.education?.length ? j.education.map((t: string) => ({ text: t })) : base.education,
    };
    const computed = unionMonths(merged.employment, today);
    merged.stated_exp_months = j.stated_total_experience_years ? Math.round(j.stated_total_experience_years * 12) : base.stated_exp_months;
    merged.total_exp_months = merged.stated_exp_months ?? (computed || base.total_exp_months);
    const extra = llmSkills.filter((s: string) => !merged.skills.some((x) => x.skill === s)).map((s: string) => ({ skill: s, months: 0 }));
    merged.skills = [...base.skills, ...extra];
    const cur = merged.employment.find((e) => e.end === null) ?? merged.employment[0];
    if (cur) Object.assign(merged, { current_org: cur.employer, current_designation: cur.title, current_start: cur.start, work_mode: cur.work_mode ?? base.work_mode, employment_type: cur.employment_type ?? base.employment_type });
    merged.seniority = seniorityFromMonths(merged.total_exp_months);
    return scoreConfidence(merged);
  } catch (e) {
    return base; // LLM failures never block an import
  }
}

// ---------------------------------------------------------------- JD parsing
export interface ParsedJD extends Timings { must_skills: string[]; nice_skills: string[]; exp_min?: number; exp_max?: number; work_mode?: string; locations: { city?: string; state?: string; country?: string }[]; title?: string }

export function parseJD(jd: string): ParsedJD {
  const text = jd.replace(/\r/g, '');
  const niceIdx = text.search(/(nice to have|good to have|preferred|desirable|bonus|plus:)/i);
  const mustPart = niceIdx > 0 ? text.slice(0, niceIdx) : text;
  const nicePart = niceIdx > 0 ? text.slice(niceIdx) : '';
  const must = findSkills(mustPart);
  const nice = findSkills(nicePart).filter((s) => !must.includes(s));
  const r = text.match(/(\d{1,2})\s*(?:\+\s*)?(?:-|–|to)\s*(\d{1,2})\s*(?:years|yrs)/i);
  const single = text.match(/(\d{1,2})\s*\+?\s*(?:years|yrs)/i);
  const locations: ParsedJD['locations'] = [];
  for (const c of Object.keys(CITIES)) if (new RegExp(`\\b${c}\\b`, 'i').test(text)) {
    const city = CITY_DISPLAY[c] ?? titleCase(c);
    if (!locations.some((l) => l.city === city)) locations.push({ city, state: CITIES[c][0], country: CITIES[c][1] });
  }
  const title = text.split('\n').map((l) => l.trim()).find((l) => l && l.length < 80 && ROLE_WORDS.test(l))?.replace(/^(job title|role|position)\s*[:\-]\s*/i, '');
  return {
    must_skills: must, nice_skills: nice,
    exp_min: r ? Number(r[1]) : single ? Number(single[1]) : undefined,
    exp_max: r ? Number(r[2]) : undefined,
    work_mode: detectWorkMode(text), locations, title, ...parseTimings(text),
  };
}
