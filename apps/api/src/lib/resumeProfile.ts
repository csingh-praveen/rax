/**
 * The whole resume, organised like a LinkedIn profile: summary, experience (each role with its responsibilities and
 * the projects done there), projects, technical skills by category, education, certifications and every other section.
 * Nothing is dropped: lines that fit no known section are kept under their own heading. Rules only, no AI credits.
 */
import { findMention, findSkills, canonicalSkill } from './skills.js';
import { knownEmployer, knownTitle } from './learned.js';

export const PROFILE_VERSION = 1;

export interface ResumeProject {
  name?: string; client?: string; role?: string; duration?: string; team_size?: string; domain?: string;
  technologies: string[]; description: string[]; responsibilities: string[]; other: { label: string; value: string }[];
}
export interface ResumeRole {
  header: string; title?: string; employer?: string; range?: string; start?: string | null; end?: string | null;
  location?: string; technologies: string[]; lines: string[]; projects: ResumeProject[];
}
export interface ResumeProfile {
  v: number;
  top: string[];                                   // lines above the first heading that are not name / contact
  summary: string[];
  experience_intro: string[];
  experience: ResumeRole[];
  projects: ResumeProject[];
  skills: { category?: string; items: string[] }[];
  education: string[];
  certifications: string[];
  sections: { title: string; lines: string[] }[];  // achievements, trainings, languages, personal details …
}

type Kind = 'summary' | 'experience' | 'projects' | 'skills' | 'education' | 'certifications' | 'other' | 'drop';

const HEADINGS: Record<string, Kind> = {};
const add = (k: Kind, ...names: string[]) => names.forEach((n) => (HEADINGS[n] = k));
add('summary', 'summary', 'professional summary', 'profile summary', 'career summary', 'executive summary', 'profile', 'professional profile',
  'career objective', 'objective', 'objectives', 'about me', 'about', 'overview', 'synopsis', 'professional synopsis', 'career profile', 'experience summary',
  'summary of experience', 'key highlights', 'highlights', 'professional highlights', 'career highlights', 'summary of skills and experience', 'brief overview',
  'professional overview', 'career overview', 'profile overview', 'personal summary', 'introduction', 'carrier objective', 'career abstract', 'abstract', 'value proposition');
add('experience', 'experience', 'work experience', 'professional experience', 'employment history', 'work history', 'career history', 'employment details',
  'employment', 'organizational experience', 'organisational experience', 'experience details', 'career progression', 'work profile', 'professional experience details',
  'employment record', 'relevant experience', 'it experience', 'industry experience', 'professional background', 'experience history', 'employment summary',
  'work experience details', 'professional work experience', 'company experience', 'experience profile', 'career details', 'job history', 'organization details', 'organisation details');
add('projects', 'projects', 'project', 'project details', 'project experience', 'key projects', 'projects handled', 'project profile', 'projects undertaken',
  'academic projects', 'project summary', 'major projects', 'assignments', 'project experience details', 'projects summary', 'recent projects', 'notable projects',
  'professional projects', 'projects worked on', 'project work', 'projects and responsibilities', 'project history', 'projects details', 'key assignments', 'client projects');
add('skills', 'skills', 'technical skills', 'key skills', 'core skills', 'skill set', 'skillset', 'skill sets', 'technical expertise', 'areas of expertise', 'core competencies',
  'competencies', 'technical proficiency', 'technology stack', 'tech stack', 'technical summary', 'it skills', 'software skills', 'tools and technologies', 'technologies',
  'expertise', 'technical skill set', 'technical skillset', 'technical competencies', 'technical knowledge', 'skills and tools', 'primary skills', 'secondary skills',
  'functional skills', 'professional skills', 'computer skills', 'technical skills summary', 'skills summary', 'skill summary', 'technical profile', 'technical capabilities',
  'tools', 'software', 'technology', 'technical environment', 'environment', 'skills and expertise', 'technical and functional skills', 'technical exposure', 'it proficiency');
add('education', 'education', 'educational qualification', 'educational qualifications', 'academic qualification', 'academic qualifications', 'academics', 'academic details',
  'academic profile', 'qualification', 'qualifications', 'education details', 'scholastics', 'education and training', 'academic background', 'educational background',
  'educational details', 'education qualification', 'academic credentials', 'professional qualification', 'professional qualifications');
add('certifications', 'certifications', 'certification', 'certificates', 'licenses and certifications', 'licences and certifications', 'professional certifications',
  'certifications and trainings', 'certifications and training', 'certification and training', 'credentials', 'certifications and achievements', 'certifications and awards');
add('other', 'achievements', 'awards', 'awards and recognition', 'awards and recognitions', 'accomplishments', 'trainings', 'training', 'trainings attended', 'publications',
  'languages', 'languages known', 'personal details', 'personal information', 'personal profile', 'personal data', 'hobbies', 'interests', 'hobbies and interests',
  'strengths', 'key strengths', 'extra curricular activities', 'extracurricular activities', 'co curricular activities', 'references', 'internships', 'internship',
  'volunteer', 'volunteering', 'volunteer experience', 'patents', 'additional information', 'other information', 'achievements and awards', 'recognition',
  'professional affiliations', 'memberships', 'soft skills', 'contact', 'contact details', 'contact information', 'passport details', 'visa status', 'conferences', 'activities');
add('drop', 'declaration', 'curriculum vitae', 'resume', 'cv');

const norm = (s: string) => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
const BULLET = /^[•\-*–·▪➢✓►❖○●◦■□➤>⮚✔∙]+\s*/;
const stripBullet = (l: string) => l.replace(BULLET, '').trim();

/** A line that is only a section heading ("TECHNICAL SKILLS", "Professional Experience:", "1. PROJECTS"). */
export function headingOf(line: string): { kind: Kind; title: string; rest?: string } | null {
  const raw = line.replace(/^[\s#\d.)•\-*–:|]+/, '').trim();
  if (!raw || raw.length > 60) {
    // "Technical Skills: Java, Spring" — heading with the content on the same line
    const m = line.match(/^\s*([A-Za-z &/]{4,40}?)\s*[:\-–]\s+(.{2,})$/);
    if (m) { const k = HEADINGS[norm(m[1])]; if (k && ['skills', 'summary'].includes(k)) return { kind: k, title: m[1].trim(), rest: m[2].trim() }; }
    return null;
  }
  const n = norm(raw.replace(/[:\-–]+$/, ''));
  if (HEADINGS[n]) return { kind: HEADINGS[n], title: raw.replace(/[:\-–\s]+$/, '') };
  const m = raw.match(/^([A-Za-z &/]{4,40}?)\s*[:\-–]\s+(.{2,})$/);
  if (m) { const k = HEADINGS[norm(m[1])]; if (k && ['skills', 'summary'].includes(k)) return { kind: k, title: m[1].trim(), rest: m[2].trim() }; }
  // "SKILLS & TOOLS", "Work Experience (9 years)"
  const n2 = norm(raw.replace(/\(.*?\)/g, '').replace(/[:\-–]+$/, ''));
  if (HEADINGS[n2] && raw === raw.toUpperCase()) return { kind: HEADINGS[n2], title: raw };
  if (HEADINGS[n2] && /\(.*\)/.test(raw)) return { kind: HEADINGS[n2], title: raw };
  return null;
}

/** Join lines that a PDF wrapped mid-sentence back onto the line they belong to. */
export function joinWrapped(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    const cont = prev !== undefined && !BULLET.test(l) && !FIELD_RE.test(l) && (
      /^[a-z(&]/.test(l) || /[,\-–&/]$|\b(and|or|of|the|to|in|for|with|on|using|by|a|an)$/i.test(prev));
    if (cont) out[out.length - 1] = `${prev} ${l}`.replace(/\s+/g, ' ');
    else out.push(l);
  }
  return out;
}

// ---------------------------------------------------------------- dates
const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const DATE = `(?:${MON}\\s*['’]?\\s*\\d{2,4}|\\d{1,2}[\\/\\-.]\\d{2,4}|(?:19|20)\\d{2})`;
export const RANGE_RE = new RegExp(`(${DATE})\\s*(?:-|–|—|to|till|until)\\s*(${DATE}|present|current|now|till date|to date|date|ongoing)`, 'i');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function toDate(s: string): string | null {
  const t = s.trim().toLowerCase();
  if (/present|current|now|date|ongoing/.test(t)) return null;
  let m = t.match(new RegExp(`^(${MON})\\s*['’]?\\s*(\\d{2,4})$`, 'i'));
  if (m) { let y = Number(m[2]); if (y < 100) y += y > 50 ? 1900 : 2000; return `${y}-${String(MONTHS.indexOf(m[1].slice(0, 3)) + 1).padStart(2, '0')}-01`; }
  m = t.match(/^(\d{1,2})[\/\-.](\d{2,4})$/);
  if (m) { let y = Number(m[2]); if (y < 100) y += y > 50 ? 1900 : 2000; return `${y}-${String(Math.min(12, Math.max(1, Number(m[1])))).padStart(2, '0')}-01`; }
  m = t.match(/^((?:19|20)\d{2})$/);
  return m ? `${m[1]}-01-01` : null;
}

// ---------------------------------------------------------------- projects
const FIELD_RE = /^\s*(?:[•\-*–·▪➢✓►❖○●◦■]\s*)?(project\s*(?:name|title)?\s*#?\s*\d*|title|client(?:\s*name)?|customer|role|my role|designation|position|duration|period|tenure|team\s*size|environment|technologies(?:\s*used)?|technology(?:\s*used)?|tech(?:nical)?\s*stack|tools(?:\s*(?:and|&)\s*technologies)?(?:\s*used)?|skills\s*used|software\s*used|platform|operating system|languages?|databases?|domain|industry|location|description|project\s*description|project\s*summary|synopsis|overview|summary|scope|objective|responsibilities|roles?\s*(?:and|&)\s*responsibilities|responsibilit(?:y|ies)\s*(?:and|&)?\s*(?:role|contribution)?|contributions?|key\s*contributions?|key\s*responsibilities|achievements?|modules?|version)\s*[:\-–]\s*(.*)$/i;
const FIELD_KIND = (label: string): keyof ResumeProject | 'start' | null => {
  const l = norm(label);
  if (/^(project( name| title)?( \d+)?|project|title)$/.test(l)) return 'name';
  if (/^(client|client name|customer)$/.test(l)) return 'client';
  if (/^(role|my role|designation|position)$/.test(l)) return 'role';
  if (/^(duration|period|tenure)$/.test(l)) return 'duration';
  if (/^team ?size$/.test(l)) return 'team_size';
  if (/^(domain|industry)$/.test(l)) return 'domain';
  if (/^(environment|technolog|tech|tools|skills used|software used|platform|operating system|language|database)/.test(l)) return 'technologies';
  if (/^(description|project description|project summary|synopsis|overview|summary|scope|objective)$/.test(l)) return 'description';
  if (/(responsib|contribution)/.test(l)) return 'responsibilities';
  return null;
};
const splitList = (v: string) => v.split(/\s*[,;|]\s*|\s+\/\s+|\s+•\s+/).map((x) => x.replace(/^and\s+/i, '').replace(/[.]$/, '').trim()).filter((x) => x && x.length < 60);
const emptyProject = (): ResumeProject => ({ technologies: [], description: [], responsibilities: [], other: [] });
const hasContent = (p: ResumeProject) => !!(p.name || p.client || p.role || p.duration || p.description.length || p.responsibilities.length || p.technologies.length || p.other.length);
const isProjectStart = (l: string) => /^\s*(?:[•\-*–·▪➢✓►]\s*)?(?:#?\d+[.)]\s*)?project\s*(?:name|title)?\s*#?\s*\d*\s*[:\-–#.]?\s*/i.test(l) && !/^\s*project\s*(description|summary|details?)\b/i.test(l);

/** Split lines into projects using "Project:" / "Client:" / "Title:" markers and labelled fields. */
export function parseProjects(lines: string[], loose = false): { before: string[]; projects: ResumeProject[] } {
  const before: string[] = [];
  const projects: ResumeProject[] = [];
  let cur: ResumeProject | null = null;
  let mode: 'description' | 'responsibilities' | 'technologies' | 'other' = 'description';
  let descLabel = false; // "Description:" seen: bullets under it are description, otherwise bullets are responsibilities
  const startNew = () => { if (cur && hasContent(cur)) projects.push(cur); cur = emptyProject(); mode = 'description'; descLabel = false; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = line.match(FIELD_RE);
    const kind = f ? FIELD_KIND(f[1]) : null;
    const pm = !f && isProjectStart(line);
    if (pm) {
      // "Project 1", "Project #2 – Payments Hub", "1. Project: X"
      startNew();
      const name = line.replace(/^\s*(?:[•\-*–·▪➢✓►]\s*)?(?:#?\d+[.)]\s*)?project\s*(?:name|title)?\s*#?\s*\d*\s*[:\-–#.]?\s*/i, '').trim();
      if (name) cur!.name = name;
      continue;
    }
    if (f && kind) {
      const value = f[2].trim();
      const c = cur as ResumeProject | null;
      // role-level "Roles & Responsibilities:" / "Environment:" before any project belongs to the role itself
      if (!c && !['name', 'client'].includes(kind as string)) { before.push(line); continue; }
      const repeat = c && ((kind === 'name' && c.name) || (kind === 'client' && c.client && (c.description.length || c.responsibilities.length || c.name))
        || (kind === 'duration' && c.duration && (c.description.length || c.responsibilities.length)));
      if (!c || repeat) startNew();
      const p = cur as unknown as ResumeProject;
      if (kind === 'technologies') { p.technologies.push(...splitList(value)); mode = 'technologies'; if (!value) continue; mode = 'description'; }
      else if (kind === 'description') { if (value) p.description.push(value); mode = 'description'; descLabel = true; }
      else if (kind === 'responsibilities') { if (value) p.responsibilities.push(value); mode = 'responsibilities'; descLabel = false; }
      else if (kind === 'name' || kind === 'client' || kind === 'role' || kind === 'duration' || kind === 'team_size' || kind === 'domain') {
        if (value) (p as any)[kind] = value;
        if (kind === 'name' && !value && lines[i + 1] && !FIELD_RE.test(lines[i + 1])) { p.name = stripBullet(lines[++i]); }
      } else p.other.push({ label: f[1].trim(), value });
      continue;
    }
    if (f && !kind) {
      if (!cur) { before.push(line); continue; }
      (cur as ResumeProject).other.push({ label: f[1].trim(), value: f[2].trim() });
      mode = 'other';
      continue;
    }
    // loose mode (a Projects section without labels): a short non-bullet title line followed by details starts a project
    const next = lines[i + 1];
    const titleLike = !BULLET.test(line) && line.length < 90 && !/[.:]$/.test(line) && !!next && (BULLET.test(next) || FIELD_RE.test(next) || RANGE_RE.test(next) || next.length > 60);
    if (loose && titleLike && (!cur || hasContent(cur))) { startNew(); cur!.name = line.replace(/^\s*#?\d+[.)]\s*/, ''); continue; }
    if (!cur) { before.push(line); continue; }
    const p = cur as ResumeProject;
    if (!p.duration && RANGE_RE.test(line) && line.length < 60) { p.duration = line; continue; }
    if (mode === 'technologies') { p.technologies.push(...splitList(line)); continue; }
    const text = stripBullet(line);
    if (mode === 'other' && p.other.length) { const o = p.other[p.other.length - 1]; o.value = o.value ? `${o.value}\n${text}` : text; continue; }
    if (mode === 'responsibilities' || (BULLET.test(line) && !descLabel)) p.responsibilities.push(text);
    else p.description.push(text);
  }
  if (cur && hasContent(cur)) projects.push(cur);
  return { before, projects };
}

// ---------------------------------------------------------------- experience
const ROLE_WORDS = /\b(engineer|developer|consultant|manager|analyst|architect|lead|specialist|administrator|admin|designer|intern|scientist|director|head|officer|tester|qa|programmer|associate|executive|devops|sre|owner|recruiter|coordinator|expert|trainee|member of technical staff|mts|vp|president|partner|founder)\b/i;
const ORG_WORDS = /\b(ltd|limited|pvt|private|inc|llp|llc|corp|corporation|technologies|technology|solutions|services|systems|consulting|consultancy|software|labs|infotech|global|group|bank|india|tcs|infosys|wipro|accenture|cognizant|capgemini|ibm|deloitte|hcl|tech mahindra|mindtree|ltimindtree|oracle|microsoft|amazon|google)\b/i;

const TAGS = /\b(work from (?:office|home)|wfo|contract|contractual|hybrid|remote|onsite|on-site|wfh|full[- ]time|permanent|part[- ]time|freelance|c2h|third[- ]party|payroll)\b/i;
function splitHeader(h: string): { title?: string; employer?: string; location?: string } {
  const s = h.replace(/\(([^)]*)\)/g, (m, x) => (TAGS.test(x) ? ' ' : m)).replace(RANGE_RE, '').replace(/[()\[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[|,\-–:]+|[|,\-–:]+$/g, '').trim();
  if (!s) return {};
  const at = s.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
  if (at) return { title: at[1].trim(), employer: at[2].trim() };
  const parts = s.split(/\s*(?:\||–|—|\s-\s|,\s(?=[A-Z]))\s*/).map((x) => x.trim()).filter(Boolean);
  if (parts.length >= 2) {
    // employers and titles learned from the database (and from AI reads) settle which part is which
    const ki = parts.findIndex((x) => knownEmployer(x));
    const kt = parts.findIndex((x, i) => i !== ki && knownTitle(x));
    const ti = kt >= 0 ? kt : parts.findIndex((x, i) => i !== ki && ROLE_WORDS.test(x));
    const ei = ki >= 0 ? ki : parts.findIndex((x, i) => i !== ti && (ORG_WORDS.test(x) || !ROLE_WORDS.test(x)));
    return { title: ti >= 0 ? parts[ti] : parts[1], employer: ei >= 0 ? parts[ei] : parts[0], location: parts.length > 2 ? parts.find((x, i) => i !== ti && i !== ei) : undefined };
  }
  if (knownEmployer(s)) return { employer: s };
  if (knownTitle(s)) return { title: s };
  return ROLE_WORDS.test(s) && !ORG_WORDS.test(s) ? { title: s } : { employer: s };
}

/** Experience section → roles. A role starts at a date-range line; up to two short lines above it are its header. */
export function parseExperience(lines: string[]): { intro: string[]; roles: ResumeRole[] } {
  const dateIdx = lines.map((l, i) => (RANGE_RE.test(l) && l.length < 160 && !FIELD_RE.test(l) ? i : -1)).filter((i) => i >= 0);
  if (!dateIdx.length) return { intro: lines, roles: [] };
  const headerLines = (i: number, floor: number) => {
    const h: number[] = [];
    for (let j = i - 1; j >= Math.max(floor, i - 2); j--) {
      const l = lines[j];
      if (BULLET.test(l) || RANGE_RE.test(l) || l.length > 110 || /[.;]$/.test(l) || FIELD_RE.test(l)) break;
      h.unshift(j);
    }
    return h;
  };
  // date lines inside a project block ("Duration: Jan 2020 - Mar 2021", or a date right after "Project:") are not new roles
  const isProjectDate = (i: number) => {
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) if (isProjectStart(lines[j]) || /^\s*(client|title|project)\b/i.test(lines[j])) return true;
    return false;
  };
  const starts: { date: number; head: number[] }[] = [];
  let floor = 0;
  for (const i of dateIdx) {
    if (isProjectDate(i)) continue;
    const head = headerLines(i, floor);
    starts.push({ date: i, head });
    floor = i + 1;
  }
  if (!starts.length) return { intro: lines, roles: [] };
  const intro = lines.slice(0, starts[0].head[0] ?? starts[0].date);
  const roles: ResumeRole[] = starts.map((s, k) => {
    const from = s.head[0] ?? s.date;
    const nextFrom = k + 1 < starts.length ? (starts[k + 1].head[0] ?? starts[k + 1].date) : lines.length;
    const headerText = [...s.head.map((j) => lines[j]), lines[s.date]].join(' | ');
    const dateLine = lines[s.date];
    const m = dateLine.match(RANGE_RE)!;
    const sameLine = dateLine.replace(m[0], '').replace(/[()\[\]]/g, ' ').trim();
    const te = splitHeader([...s.head.map((j) => lines[j]), sameLine].filter(Boolean).join(' | '));
    const body = lines.slice(s.date + 1, nextFrom);
    const { before, projects } = parseProjects(body);
    const technologies: string[] = [];
    const rest: string[] = [];
    for (const l of before) {
      const f = l.match(FIELD_RE);
      if (f && FIELD_KIND(f[1]) === 'technologies') technologies.push(...splitList(f[2]));
      else if (!(f && FIELD_KIND(f[1]) === 'responsibilities' && !f[2].trim())) rest.push(f && FIELD_KIND(f[1]) === 'responsibilities' ? f[2].trim() : stripBullet(l));
    }
    void from;
    return { header: headerText.replace(/\s*\|\s*/g, ' | '), ...te, range: m[0], start: toDate(m[1]), end: toDate(m[2]), technologies, lines: rest, projects };
  });
  return { intro, roles };
}

// ---------------------------------------------------------------- skills
export function parseSkills(lines: string[]): { category?: string; items: string[] }[] {
  const groups: { category?: string; items: string[] }[] = [];
  let loose: string[] = [];
  const flush = () => { if (loose.length) groups.push({ items: [...new Set(loose)] }); loose = []; };
  for (const l of lines) {
    const t = stripBullet(l);
    const m = t.match(/^([A-Za-z][A-Za-z0-9 &/().+#-]{1,45}?)\s*(?::|\t|\s[-–|]\s|\s{2,})\s*(.+)$/);
    if (m && !/,/.test(m[1]) && m[1].split(' ').length <= 6) { flush(); groups.push({ category: m[1].trim(), items: splitList(m[2]) }); continue; }
    const items = splitList(t);
    if (items.length > 1 || t.length < 50) loose.push(...items);
    else loose.push(t);
  }
  flush();
  return groups.filter((g) => g.items.length);
}

// ---------------------------------------------------------------- whole resume
const FIELDISH = new Set(['environment', 'technical environment', 'tools', 'software', 'technology', 'technologies', 'tech stack', 'technology stack', 'summary', 'overview',
  'objective', 'objectives', 'synopsis', 'abstract', 'highlights', 'key highlights', 'achievements', 'accomplishments', 'project', 'projects', 'skills', 'expertise', 'description', 'profile']);
const CONTACT = /@|linkedin\.com|github\.com|(?:\+?\d[\d\s-]{8,}\d)|^(mobile|phone|email|e-mail|contact|address|location|dob|date of birth)\b/i;

export function structureResume(raw: string, name?: string | null): ResumeProfile {
  const text = String(raw ?? '').replace(/\r/g, '').replace(/[ \t ]+/g, ' ');
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^[_\-=*.·•\s]{3,}$/.test(l) && !/^page \d+( of \d+)?$/i.test(l));
  const out: ResumeProfile = { v: PROFILE_VERSION, top: [], summary: [], experience_intro: [], experience: [], projects: [], skills: [], education: [], certifications: [], sections: [] };
  type Block = { kind: Kind; title: string; lines: string[] };
  const blocks: Block[] = [];
  let cur: Block = { kind: 'other', title: '__top', lines: [] };
  for (const l of lines) {
    let h = headingOf(l);
    // inside a role or project, "Environment:", "Summary:", "Achievements:" are fields of that role, not new sections
    if (h && ['experience', 'projects'].includes(cur.kind)) {
      const n = norm(h.title.replace(/\(.*?\)/g, ''));
      if ((h.rest && h.kind === 'skills') || (FIELDISH.has(n) && /:\s*$/.test(l) && l.trim() !== l.trim().toUpperCase())) h = null;
    }
    if (h) {
      blocks.push(cur);
      cur = { kind: h.kind, title: h.title, lines: h.rest ? [h.rest] : [] };
    } else cur.lines.push(l);
  }
  blocks.push(cur);

  const nameKey = String(name ?? '').toLowerCase().replace(/[^a-z]/g, '');
  for (const b of blocks) {
    const ls = joinWrapped(b.lines);
    if (!ls.length) continue;
    if (b.title === '__top') {
      for (const l of ls) {
        const k = l.toLowerCase().replace(/[^a-z]/g, '');
        if (nameKey && k === nameKey) continue;
        if (CONTACT.test(l) && l.length < 160) continue;
        out.top.push(stripBullet(l));
      }
      continue;
    }
    switch (b.kind) {
      case 'summary': out.summary.push(...ls.map(stripBullet)); break;
      case 'experience': {
        const { intro, roles } = parseExperience(ls);
        out.experience_intro.push(...intro.map(stripBullet));
        out.experience.push(...roles);
        break;
      }
      case 'projects': {
        const { before, projects } = parseProjects(ls, true);
        if (before.length && !projects.length) out.projects.push({ ...emptyProject(), description: before.map(stripBullet) });
        else { if (before.length) out.sections.push({ title: b.title, lines: before.map(stripBullet) }); out.projects.push(...projects); }
        break;
      }
      case 'skills': out.skills.push(...parseSkills(ls)); break;
      case 'education': out.education.push(...ls.map(stripBullet)); break;
      case 'certifications': out.certifications.push(...ls.map(stripBullet)); break;
      case 'drop': break;
      default: out.sections.push({ title: titleCase(b.title), lines: ls.map(stripBullet) });
    }
  }
  // no "Summary" heading: the paragraph under the name is the summary
  if (!out.summary.length) {
    const para = out.top.filter((l) => l.length > 70);
    if (para.length) { out.summary = para; out.top = out.top.filter((l) => !para.includes(l)); }
  }
  return out;
}
const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()) : s);

// ---------------------------------------------------------------- where a keyword appears
export interface KeywordPlace { section: string; where: string; snippet: string }

/** Every place a term appears in the profile, in profile order, with a short highlighted snippet ("[[term]]"). */
export function locateTerm(term: string, prof: ResumeProfile | null, person: any, max = 4): { places: KeywordPlace[]; words: string[] } {
  const canon = canonicalSkill(term);
  const places: KeywordPlace[] = [];
  const words = new Set<string>();
  const seen = new Set<string>();
  const look = (s: string | undefined | null, section: string, where: string) => {
    if (!s || places.length >= max) return;
    const m = findMention(s, canon) ?? findMention(s, term) ?? (s.toLowerCase().includes(term.toLowerCase()) ? { index: s.toLowerCase().indexOf(term.toLowerCase()), length: term.length } : null);
    if (!m) return;
    const key = `${section}|${where}`;
    if (seen.has(key)) return;
    seen.add(key);
    words.add(s.slice(m.index, m.index + m.length));
    const a = Math.max(0, m.index - 70), b = Math.min(s.length, m.index + m.length + 70);
    places.push({ section, where, snippet: `${a > 0 ? '…' : ''}${s.slice(a, m.index)}[[${s.slice(m.index, m.index + m.length)}]]${s.slice(m.index + m.length, b)}${b < s.length ? '…' : ''}`.replace(/\s+/g, ' ') });
  };
  const roleName = (r: { title?: string; employer?: string; header?: string }) => [r.title, r.employer].filter(Boolean).join(' at ') || r.header || 'Role';
  look(person?.profile_headline ?? person?.headline, 'headline', 'Headline');
  if (prof) {
    for (const l of [...prof.summary, ...prof.top]) look(l, 'summary', 'Summary');
    for (const g of prof.skills) look(`${g.category ? `${g.category}: ` : ''}${g.items.join(', ')}`, 'skills', g.category ? `Skills · ${g.category}` : 'Skills');
    prof.experience.forEach((r, i) => {
      const sec = i === 0 && !r.end ? 'current role' : 'past roles';
      look(r.header, sec, `Experience · ${roleName(r)}`);
      for (const l of r.lines) look(l, sec, `Experience · ${roleName(r)}`);
      if (r.technologies.length) look(r.technologies.join(', '), sec, `Experience · ${roleName(r)} · Environment`);
      for (const p of r.projects) for (const l of projectLines(p)) look(l, 'projects', `Project · ${p.name ?? p.client ?? 'Project'}${r.employer ? ` (${r.employer})` : ''}`);
    });
    for (const l of prof.experience_intro) look(l, 'summary', 'Experience summary');
    for (const p of prof.projects) for (const l of projectLines(p)) look(l, 'projects', `Project · ${p.name ?? p.client ?? 'Project'}`);
    for (const c of prof.certifications) look(c, 'certifications', 'Certifications');
    for (const e of prof.education) look(e, 'education', 'Education');
    for (const s of prof.sections) for (const l of s.lines) look(l, 'other', s.title);
  } else {
    for (const c of person?.certifications ?? []) look(c, 'certifications', 'Certifications');
  }
  if (!places.length) look(person?.resume_text, 'resume', 'Resume');
  return { places, words: [...words] };
}
const projectLines = (p: ResumeProject) => [p.name, p.client && `Client: ${p.client}`, p.role && `Role: ${p.role}`, p.domain, ...p.description, ...p.responsibilities,
  p.technologies.length ? `Technologies: ${p.technologies.join(', ')}` : '', ...p.other.map((o) => `${o.label}: ${o.value}`)].filter(Boolean) as string[];

/** Skills mentioned per role and project, for chips on the profile. */
export function skillsIn(lines: string[]) { return findSkills(lines.join('\n')).slice(0, 14); }
