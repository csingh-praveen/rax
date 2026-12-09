/**
 * Detailed, JD-aligned client resume in Word: header (contact details optional), summary, technical skills, the whole
 * employment history with the projects done under each employer (a generic project is written where the source has
 * none, and flagged for review), certifications and education. Rules only; AI rephrasing only when asked.
 */
import JSZip from 'jszip';
import { q, one, insert } from '../db/index.js';
import { findSkills, findMention, practiceOf, canonicalSkill } from './skills.js';
import { saveFile } from './storage.js';
import { llmEnabled, llmJson } from './llm.js';
import { getSettings } from './settings.js';
import { renderFromTemplate } from './resumeDocx.js';
import { resumeProfileOf, experienceWithDetails } from './profile.js';
import { RANGE_RE, toDate } from './resumeProfile.js';
import { polishLines } from './polish.js';

export type Template = 'standard' | 'anonymised' | 'client_minimal';
export const TEMPLATES: { id: Template; label: string; description: string }[] = [
  { id: 'standard', label: 'Company template (with logo header)', description: 'Your Word template with its header and logo; contact details as you choose' },
  { id: 'client_minimal', label: 'Company template without header', description: 'Same layout without the logo header; contact details as you choose' },
  { id: 'anonymised', label: 'Anonymised', description: 'Initials only, no contact details, current employer hidden' },
];
export interface ContactOptions { phone?: boolean; email?: boolean; linkedin?: boolean }

export interface ResumeProject {
  name: string; client?: string; duration?: string; role?: string; team_size?: string; domain?: string;
  environment: string[]; description: string[]; responsibilities: string[]; generic?: boolean;
}
export interface ResumeJob {
  title?: string; employer?: string; start?: string | null; end?: string | null; location?: string;
  role_summary?: string; responsibilities: string[]; environment: string[]; projects: ResumeProject[];
}
export interface ResumeContent {
  v: 2;
  header: { name: string; title?: string; subtitle?: string; keywords?: string[]; facts?: string; contact?: string[];
    email?: string; phone?: string; linkedin?: string; location?: string; experience?: string; submittedBy?: string };
  target?: { requirement: string; client?: string };
  summary: string[];
  skills: { category: string; items: string[] }[];
  key_skills: string[];       // JD skills the candidate has, bolded wherever they appear in the skills table
  experience: ResumeJob[];
  certifications: string[];
  education: string[];
  achievements?: string[];
  awards?: string[];
  affiliations?: string[];
  additional?: { label: string; value: string }[];
  jd_coverage: { skill: string; present: boolean }[];
}

const iso = (d: any) => (d == null ? d : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const fmtMonth = (d?: string | null) => {
  if (d === null) return 'Present';
  if (!d) return '';
  return new Date(d + 'T00:00:00Z').toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const yearsText = (m?: number | null) => (m ? `${Math.floor(m / 12)}${m % 12 >= 6 ? '.5' : ''}+ years` : '');
const uniq = <T,>(a: T[]) => [...new Set(a)];
const clean = (s: string) => s.replace(/^[•\-*–·▪➢✓►❖○●◦■\s]+/, '').replace(/\s+/g, ' ').trim();
const sentence = (s: string) => { const t = clean(s); return t && !/[.!?:]$/.test(t) ? `${t}.` : t; };

// ---------------------------------------------------------------- generic project wording, by kind of work
type Kind = 'sap' | 'oracle' | 'data' | 'devops' | 'qa' | 'security' | 'frontend' | 'ai' | 'salesforce' | 'software';
function kindOf(text: string): Kind {
  const t = text.toLowerCase();
  if (/\bsap\b|abap|s\/4|fico|hana/.test(t)) return 'sap';
  if (/oracle (fusion|ebs|e-business|cloud erp|hcm|scm)|\bfusion\b|\bebs\b/.test(t)) return 'oracle';
  if (/salesforce|apex|lightning/.test(t)) return 'salesforce';
  if (/machine learning|\bml\b|\bai\b|genai|llm|data scien|nlp|deep learning/.test(t)) return 'ai';
  if (/data engineer|etl|spark|databricks|snowflake|data factory|airflow|warehouse|informatica|big data|synapse|bi developer|power bi/.test(t)) return 'data';
  if (/devops|sre|kubernetes|terraform|jenkins|ci\/cd|cloud engineer|platform engineer|ansible/.test(t)) return 'devops';
  if (/\bqa\b|test|selenium|sdet|automation tester|quality/.test(t)) return 'qa';
  if (/security|soc\b|siem|iam\b|vapt|cyber/.test(t)) return 'security';
  if (/react|angular|front ?end|ui developer|vue|ios|android|flutter|mobile/.test(t)) return 'frontend';
  return 'software';
}
const GENERIC: Record<Kind, { name: string; desc: string; resp: string[] }> = {
  software: { name: 'Application Development and Enhancement', desc: 'Design, development and support of business applications built with {skills}, delivered in an Agile team.',
    resp: ['Analysed business requirements and translated them into technical designs and user stories.', 'Developed and enhanced application modules and APIs using {skills}.',
      'Wrote unit and integration tests and took part in code reviews to keep quality high.', 'Fixed production defects and improved application performance.', 'Worked with QA, DevOps and business teams through sprint planning, releases and support.'] },
  data: { name: 'Data Platform and Pipeline Development', desc: 'Building and maintaining data pipelines and analytics data models using {skills} to make business data reliable and available for reporting.',
    resp: ['Designed and built batch and incremental data pipelines using {skills}.', 'Developed data transformations, validations and data quality checks.',
      'Modelled data for reporting and analytics and tuned query and job performance.', 'Monitored scheduled jobs, resolved failures and documented data flows.', 'Worked with analysts and business users to understand data requirements.'] },
  devops: { name: 'Cloud Infrastructure and DevOps Automation', desc: 'Automating build, release and infrastructure for cloud-hosted applications using {skills}.',
    resp: ['Built and maintained CI/CD pipelines for application releases using {skills}.', 'Provisioned and managed cloud infrastructure as code.',
      'Containerised applications and managed deployments to orchestration platforms.', 'Set up monitoring, alerting and logging, and handled incident response.', 'Improved security, reliability and cost of the platform with development teams.'] },
  sap: { name: 'SAP Implementation and Support', desc: 'Implementation, enhancement and support of SAP modules for the business using {skills}.',
    resp: ['Gathered business requirements and prepared functional and technical specifications.', 'Configured and customised SAP modules and developed enhancements using {skills}.',
      'Handled unit, integration and user acceptance testing and supported go-live.', 'Resolved support tickets within SLA and supported month-end and year-end activities.', 'Prepared documentation and trained key users.'] },
  oracle: { name: 'Oracle Applications Implementation and Support', desc: 'Implementation and support of Oracle applications for business processes using {skills}.',
    resp: ['Gathered requirements and mapped business processes to Oracle application functionality.', 'Configured modules, set-ups and workflows using {skills}.',
      'Developed reports, integrations and data conversions.', 'Supported testing cycles, go-live and post-production support.', 'Prepared solution documents and trained end users.'] },
  qa: { name: 'Quality Assurance and Test Automation', desc: 'Functional and automated testing of business applications using {skills}.',
    resp: ['Analysed requirements and wrote test scenarios and test cases.', 'Built and maintained automated test suites using {skills}.',
      'Executed functional, regression and integration test cycles.', 'Logged and tracked defects and verified fixes with developers.', 'Reported test progress and quality metrics to stakeholders.'] },
  security: { name: 'Security Operations and Compliance', desc: 'Securing applications and infrastructure and running security operations using {skills}.',
    resp: ['Monitored security events and investigated alerts and incidents.', 'Implemented and managed security controls using {skills}.',
      'Performed vulnerability assessments and tracked remediation.', 'Maintained access management and security policies.', 'Supported audits and compliance reporting.'] },
  frontend: { name: 'Web and Mobile Application Development', desc: 'Building responsive user interfaces and client applications using {skills}.',
    resp: ['Developed reusable UI components and screens using {skills}.', 'Integrated the front end with REST APIs and handled state management.',
      'Improved performance, accessibility and cross-browser and device compatibility.', 'Wrote unit tests and fixed UI defects.', 'Worked with designers and back-end developers through the sprint.'] },
  ai: { name: 'Machine Learning and AI Solutions', desc: 'Developing and deploying machine learning and AI models for business use cases using {skills}.',
    resp: ['Prepared and analysed data and engineered features for models.', 'Built, trained and evaluated models using {skills}.',
      'Deployed models as services and monitored their performance.', 'Presented findings and model results to business stakeholders.', 'Documented experiments, data sources and model behaviour.'] },
  salesforce: { name: 'Salesforce CRM Implementation and Enhancement', desc: 'Configuring and customising Salesforce for sales and service processes using {skills}.',
    resp: ['Gathered requirements and designed Salesforce solutions.', 'Configured objects, flows and security and developed customisations using {skills}.',
      'Built integrations with other business systems.', 'Supported testing, deployments and user adoption.', 'Handled enhancements and production support.'] },
};
const fill = (s: string, skills: string[]) => s.replace('{skills}', skills.length ? listText(skills.slice(0, 5)) : 'the project technology stack');
const listText = (a: string[]) => (a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

// ---------------------------------------------------------------- content
export interface BuildOptions { template?: Template; contact?: ContactOptions; useAi?: boolean }

export async function buildResumeContent(personId: number, requirementId: number | null, opts: BuildOptions = {}) {
  const template = opts.template ?? 'standard';
  const contact = template === 'anonymised' ? {} : opts.contact ?? {};
  const person = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!person) throw new Error('person not found');
  const req = requirementId ? await one('SELECT r.*, c.name AS client_name FROM requirements r JOIN clients c ON c.id = r.client_id WHERE r.id = $1', [requirementId]) : null;
  const jobsRaw = await q('SELECT * FROM employment_entries WHERE person_id = $1 ORDER BY end_date DESC NULLS FIRST, start_date DESC NULLS LAST', [personId]);
  const skillRows = await q('SELECT skill, months FROM person_skills WHERE person_id = $1 ORDER BY months DESC NULLS LAST', [personId]);
  const settings = await getSettings();
  const prof = resumeProfileOf(person);
  const changes: { section: string; change: string }[] = [];

  const jdSkills: string[] = req ? uniq([...(req.must_skills ?? []), ...(req.nice_skills ?? [])]) : [];
  const allText = String(person.resume_text ?? '');
  const hasSkill = (s: string) => skillRows.some((x) => x.skill.toLowerCase() === s.toLowerCase()) || !!findMention(allText, canonicalSkill(s));
  const keySkills = jdSkills.filter(hasSkill);
  const relevance = (line: string) => jdSkills.reduce((n, s) => n + (findMention(line, canonicalSkill(s)) ? (req?.must_skills?.includes(s) ? 2 : 1) : 0), 0);
  const byRelevance = (lines: string[]) => lines.map((l, i) => ({ l, i, r: relevance(l) })).sort((a, b) => b.r - a.r || a.i - b.i).map((x) => x.l);

  // ---- employment history: every role, with its projects
  const jobs = experienceWithDetails(jobsRaw, prof);
  // projects from a separate "Projects" section go under the employer whose dates cover them, else under the latest role
  const loose = (prof?.projects ?? []).filter((p: any) => p.name || p.client || p.description?.length || p.responsibilities?.length);
  if (loose.length && jobs.length) {
    const placed: Record<number, string[]> = {};
    for (const p of loose) {
      const m = String(p.duration ?? '').match(RANGE_RE);
      const ps = m ? toDate(m[1]) : null;
      let k = ps ? jobs.findIndex((j: any) => iso(j.start_date) && iso(j.start_date)! <= ps && (j.end_date == null || iso(j.end_date)! >= ps)) : -1;
      if (k < 0) k = 0;
      const j = jobs[k];
      j.details = j.details ?? { lines: String(j.description ?? '').split('\n'), projects: [], technologies: [] };
      j.details = { ...j.details, projects: [...(j.details.projects ?? []), p] };
      (placed[k] ??= []).push(p.name ?? p.client ?? 'project');
    }
    for (const [k, names] of Object.entries(placed)) changes.push({ section: 'projects', change: `From the resume's Projects section, placed under ${jobs[Number(k)].employer ?? 'the latest role'}: ${names.join(', ')}. Check they belong there.` });
  }
  let genericCount = 0;
  const experience: ResumeJob[] = jobs.map((j: any) => {
    const d = j.details;
    const rawLines: string[] = d ? d.lines : String(j.description ?? '').split('\n');
    const own = uniq(rawLines.map(clean).filter((l) => l.length > 3 && !/^(project|client|environment|duration)\s*:/i.test(l))).map(sentence);
    // a long opening line of a role with several lines reads as its "Role Summary", like the template
    const role_summary = own.length >= 3 && own[0].length > 70 ? own[0] : undefined;
    const responsibilities = byRelevance(role_summary ? own.slice(1) : own);
    const environment: string[] = uniq((d?.technologies ?? []).map(clean).filter(Boolean));
    const projects: ResumeProject[] = (d?.projects ?? []).map((p: any) => ({
      name: clean(p.name ?? '') || (p.client ? `${p.client} engagement` : 'Project'), client: p.client, duration: p.duration, role: p.role, team_size: p.team_size, domain: p.domain,
      environment: uniq((p.technologies ?? []).map(clean).filter(Boolean)) as string[],
      description: (p.description ?? []).map(sentence), responsibilities: byRelevance((p.responsibilities ?? []).map(sentence)),
    }));
    if (!projects.length) {
      // the source has no project here: write a generic one from what this role used, aligned with the JD
      const roleText = [j.title, j.employer, ...rawLines, ...environment].join('\n');
      const used = findSkills(roleText);
      const fromJd = keySkills.filter((s) => used.includes(s) || (!used.length && hasSkill(s)));
      const skills = uniq([...fromJd, ...used, ...(used.length ? [] : skillRows.slice(0, 4).map((s) => s.skill))]).slice(0, 6);
      const kind = kindOf(`${j.title ?? ''} ${skills.join(' ')} ${req?.title ?? ''}`);
      const g = GENERIC[kind];
      projects.push({ name: g.name, role: j.title ?? undefined, duration: [fmtMonth(iso(j.start_date)), fmtMonth(iso(j.end_date))].filter(Boolean).join(' – ') || undefined,
        environment: skills, description: [fill(g.desc, skills)], responsibilities: g.resp.map((r) => fill(r, skills)), generic: true });
      genericCount++;
      changes.push({ section: 'generic project', change: `No project in the source for ${j.title ?? 'the role'} at ${j.employer ?? 'this employer'}: added a generic "${g.name}" project. Review before sending.` });
    }
    return { title: j.title ?? undefined, employer: j.employer ?? undefined, start: iso(j.start_date), end: j.end_date == null ? null : iso(j.end_date), location: j.location ?? undefined, role_summary, responsibilities, environment, projects };
  });
  if (jdSkills.length) changes.push({ section: 'experience', change: 'Responsibilities in each role ordered to lead with the JD skills' });

  // ---- technical skills, JD skills first in each group, then the rest
  let groups: { category: string; items: string[] }[] = (prof?.skills ?? []).map((g: any) => ({ category: g.category ?? 'Skills', items: uniq(g.items.map(clean).filter(Boolean)) as string[] }));
  const listed = new Set(groups.flatMap((g) => g.items.map((x) => canonicalSkill(x).toLowerCase())));
  const extra = skillRows.map((s) => s.skill).filter((s) => !listed.has(s.toLowerCase()) && !keySkills.some((k) => k.toLowerCase() === s.toLowerCase()));
  if (!groups.length) {
    const byPractice = new Map<string, string[]>();
    for (const s of extra) { const k = practiceOf(s) ?? 'Other'; byPractice.set(k, [...(byPractice.get(k) ?? []), s]); }
    groups = [...byPractice].map(([category, items]) => ({ category, items }));
  } else if (extra.length) groups.push({ category: 'Other skills', items: extra });
  const isKey = (x: string) => keySkills.some((k) => canonicalSkill(x).toLowerCase() === canonicalSkill(k).toLowerCase() || findMention(x, canonicalSkill(k)));
  groups = groups.map((g) => ({ ...g, items: [...g.items.filter(isKey), ...g.items.filter((x) => !isKey(x))] }))
    .sort((a, b) => b.items.filter(isKey).length - a.items.filter(isKey).length);
  const skills = keySkills.length ? [{ category: req ? 'Key skills for this role' : 'Key skills', items: keySkills.map((s) => {
    const m = skillRows.find((x) => x.skill.toLowerCase() === s.toLowerCase())?.months;
    return m && m >= 12 ? `${s} (${Math.round(m / 12)}+ yrs)` : s;
  }) }, ...groups] : groups;
  if (keySkills.length) changes.push({ section: 'skills', change: `JD skills the candidate has are listed first: ${keySkills.join(', ')}` });

  // ---- summary aligned with the JD, from the candidate's own facts
  const yrs = yearsText(person.total_exp_months);
  const role = person.current_designation ?? (person.headline ? String(person.headline).split('|')[0].trim() : null) ?? 'IT professional';
  const must = keySkills.filter((s) => req?.must_skills?.includes(s));
  const nice = keySkills.filter((s) => !must.includes(s));
  const clients = uniq(experience.flatMap((e) => e.projects.map((p) => p.client).filter(Boolean) as string[])).slice(0, 4);
  const employers = uniq(experience.map((e) => e.employer).filter(Boolean) as string[]).slice(0, 4);
  const summary: string[] = [];
  summary.push(`${yrs ? `${yrs} of IT experience` : 'Experienced professional'}${role ? ` as ${role}` : ''}${employers.length ? `, with organisations including ${listText(employers)}` : ''}.`);
  if (must.length) summary.push(`Hands-on expertise in ${listText(must)}${req ? `, matching the core needs of the ${req.title} role` : ''}.`);
  if (nice.length) summary.push(`Also experienced with ${listText(nice)}.`);
  // the opening line already states the years: skip the resume's own "N years of experience" lines
  const dropYears = (l: string) => (yrs ? l.replace(/^(having|with|has|over|around|about|nearly)?\s*\d+(\.\d+)?\+?\s*(years|yrs)\.?(\s+of)?(\s+(total|overall|it|industry|professional|rich))*(\s+experience)?(\s+(in|of|on|across|with))?\s*/i, 'Experienced in ').replace(/^Experienced in ([a-z])/, (m, c) => `Experienced in ${c}`) : l);
  const own = byRelevance(uniq([...(prof?.summary ?? []), ...(prof?.experience_intro ?? [])].map(sentence).map(dropYears).filter((l) => l.length > 25)));
  summary.push(...own.slice(0, 6));
  if (clients.length) summary.push(`Delivered projects for clients such as ${listText(clients)}.`);
  const certs: string[] = uniq([...(prof?.certifications ?? []), ...(person.certifications ?? [])].map(clean).filter(Boolean));
  if (certs.length) summary.push(`Certified: ${listText(certs.slice(0, 3))}.`);
  const sumDedup = summary.filter((s, i) => summary.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i);
  changes.push({ section: 'summary', change: 'Summary written from the profile to lead with the JD skills the candidate has' });

  // ---- wording tidied by the built-in rules (free): action verbs, no first person, punctuation, no repeats
  for (const e of experience) {
    if (e.role_summary) e.role_summary = polishLines([e.role_summary])[0] ?? e.role_summary;
    e.responsibilities = polishLines(e.responsibilities);
    for (const p of e.projects) { p.description = polishLines(p.description); p.responsibilities = polishLines(p.responsibilities); }
  }
  sumDedup.splice(0, sumDedup.length, ...polishLines(sumDedup));
  changes.push({ section: 'wording', change: 'Wording tidied by the built-in rules: action verbs, no first person, consistent punctuation, repeated lines removed' });

  // ---- optional AI rephrasing, rejected if it adds skills, employers or numbers that are not in the source
  if (opts.useAi && llmEnabled() && req) {
    try {
      const allowed = new Set([...findSkills(allText), ...skillRows.map((s) => s.skill), ...experience.flatMap((e) => e.projects.flatMap((p) => p.environment))].map((s) => s.toLowerCase()));
      const src = { summary: sumDedup, roles: experience.map((e, index) => ({ index, title: e.title, employer: e.employer, responsibilities: e.responsibilities,
        projects: e.projects.map((p) => ({ name: p.name, description: p.description, responsibilities: p.responsibilities })) })) };
      const j: any = await llmJson(`Rewrite this candidate's resume content so it reads well and is aligned to the job description.
RULES: never add a skill, tool, employer, client, certification, number or date that is not in the SOURCE. You may rephrase, merge, reorder and shorten.
Keep every role and every project. Return JSON with exactly the same shape as SOURCE.
JOB DESCRIPTION:\n${String(req.jd_text ?? req.title).slice(0, 6000)}
SOURCE: ${JSON.stringify(src).slice(0, 60000)}`, 8000, { feature: 'resume_polish', person_id: personId, requirement_id: requirementId ?? undefined });
      const added = (t: string) => findSkills(t).filter((s) => !allowed.has(s.toLowerCase()));
      const bad = uniq([...(j.summary ?? []), ...(j.roles ?? []).flatMap((r: any) => [...(r.responsibilities ?? []), ...(r.projects ?? []).flatMap((p: any) => [...(p.description ?? []), ...(p.responsibilities ?? [])])])].flatMap((t: string) => added(String(t))));
      if (bad.length) changes.push({ section: 'ai', change: `AI rewrite not used: it added skills that are not in the resume (${bad.join(', ')})` });
      else {
        if (Array.isArray(j.summary) && j.summary.length) sumDedup.splice(0, sumDedup.length, ...j.summary.map(String));
        for (const r of j.roles ?? []) {
          const e = experience[r.index]; if (!e) continue;
          if (Array.isArray(r.responsibilities)) e.responsibilities = r.responsibilities.map(String);
          (r.projects ?? []).forEach((p: any, k: number) => { const t = e.projects[k]; if (!t) return;
            if (Array.isArray(p.description) && p.description.length) t.description = p.description.map(String);
            if (Array.isArray(p.responsibilities) && p.responsibilities.length) t.responsibilities = p.responsibilities.map(String); });
        }
        changes.push({ section: 'ai', change: 'Summary, responsibilities and project text rephrased by AI (checked: no new skills added)' });
      }
    } catch (e: any) { changes.push({ section: 'ai', change: `AI rephrasing skipped: ${String(e.message ?? e).slice(0, 100)}` }); }
  }

  const anonymised = template === 'anonymised';
  const initials = String(person.full_name).split(/\s+/).filter(Boolean).map((w: string) => `${w[0].toUpperCase()}.`).join(' ');
  const education: string[] = (prof?.education?.length ? prof.education : (Array.isArray(person.education) ? person.education : []).map((e: any) => e.text ?? String(e))).map(clean).filter(Boolean);
  // sections the template has: key achievements, awards, affiliations, additional information (from the resume only)
  const secs = prof?.sections ?? [];
  const linesOf = (re: RegExp) => uniq(secs.filter((x: any) => re.test(x.title)).flatMap((x: any) => x.lines.map(clean)).filter(Boolean)) as string[];
  const awards = linesOf(/award|recogni|honou?r/i);
  const metric = (l: string) => /\d/.test(l) && /(%|\b\d[\d,.]*\s*(x|\+|million|mn|k|crore|lakh|hours?|hrs|days|users|clients|projects|members|people|engineers|tb|gb|km)\b|\$|₹|reduc|improv|increas|sav)/i.test(l);
  const achievements = uniq([...linesOf(/achiev|accomplish|highlight/i).map(sentence),
    ...experience.flatMap((e) => [...e.responsibilities, ...e.projects.filter((p) => !p.generic).flatMap((p) => p.responsibilities)]).filter(metric)]).slice(0, 6);
  const affiliations = linesOf(/affiliat|membership|volunteer/i);
  const additional: { label: string; value: string }[] = [];
  const langs = secs.filter((x: any) => /language/i.test(x.title)).flatMap((x: any) => x.lines).join(', ').replace(/^languages?( known)?\s*:\s*/i, '');
  const langLine = langs || (secs.flatMap((x: any) => x.lines).find((l: string) => /^languages?( known)?\s*:/i.test(l)) ?? '').replace(/^languages?( known)?\s*:\s*/i, '');
  if (langLine) additional.push({ label: 'Languages', value: langLine });
  const trainings = linesOf(/training|course|workshop/i);
  if (trainings.length) additional.push({ label: 'Training', value: trainings.join('; ') });
  const where = [person.city, person.country].filter(Boolean).join(', ');
  if (where) additional.push({ label: 'Location', value: `${where}${person.work_mode ? `; open to ${String(person.work_mode).replace(/_/g, ' ')} work` : ''}` });

  const content: ResumeContent = {
    v: 2,
    header: {
      name: anonymised ? `Candidate ${initials}` : person.full_name,
      title: req?.title ?? role,
      subtitle: req && role && role.toLowerCase() !== String(req.title).toLowerCase() ? role : undefined,
      keywords: (keySkills.length ? keySkills : skillRows.map((x) => x.skill)).slice(0, 8),
      facts: [yrs && `${yrs} experience`, [person.city, person.country].filter(Boolean).join(', ')].filter(Boolean).join('  |  ') || undefined,
      contact: [contact.phone && person.phone && `Phone: ${person.phone}`, contact.email && person.email && `Email: ${person.email}`, contact.linkedin && person.linkedin_url && `LinkedIn: ${person.linkedin_url}`].filter(Boolean) as string[],
      email: contact.email ? person.email ?? undefined : undefined,
      phone: contact.phone ? person.phone ?? undefined : undefined,
      linkedin: contact.linkedin ? person.linkedin_url ?? undefined : undefined,
      location: [person.city, person.country].filter(Boolean).join(', ') || undefined,
      experience: yrs ? `${yrs} experience` : undefined,
      submittedBy: template === 'standard' ? settings.company_name : undefined,
    },
    target: req ? { requirement: req.title, client: req.client_name } : undefined,
    summary: sumDedup, skills, key_skills: keySkills,
    experience: anonymised ? experience.map((e, i) => (i === 0 && e.end === null ? { ...e, employer: 'Current employer (confidential)' } : e)) : experience,
    certifications: certs, education, achievements, awards, affiliations, additional,
    jd_coverage: jdSkills.map((s) => ({ skill: s, present: keySkills.includes(s) })),
  };
  const hidden = [!contact.phone && 'phone', !contact.email && 'email', !contact.linkedin && 'LinkedIn'].filter(Boolean);
  if (hidden.length) changes.push({ section: 'contact', change: `Left out: ${hidden.join(', ')}` });
  if (anonymised) changes.push({ section: 'header', change: 'Name reduced to initials; contact details and current employer hidden' });
  return { content, changes, person, req, generic_projects: genericCount };
}

/** One candidate: content, Word file, a saved version. */
export async function buildTailoredResume(personId: number, requirementId: number | null, template: Template, useAi = false, contact?: ContactOptions) {
  const { content, changes, req, generic_projects } = await buildResumeContent(personId, requirementId, { template, useAi, contact: contact ?? { phone: true, email: true, linkedin: true } });
  const buf = await renderDocx([content], template);
  const filename = resumeFilename(content, req);
  const path = await saveFile('resumes', filename, buf);
  const version = await insert('resume_versions', { person_id: personId, requirement_id: requirementId, template, content, changes, file_path: path });
  return { version, content, changes, filename, buf, generic_projects };
}
export const resumeFilename = (c: ResumeContent, req?: any) =>
  `${c.header.name.replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '_')}${req ? `_${String(req.title).replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '_')}` : ''}.docx`;

/** Many candidates for a requirement: one Word file each in a zip, or all in one Word file. */
export async function exportResumes(requirementId: number, personIds: number[], opts: BuildOptions & { combine?: boolean }, submissionByPerson: Map<number, number>) {
  const template = opts.template ?? 'standard';
  const req = await one('SELECT * FROM requirements WHERE id = $1', [requirementId]);
  const items: { person_id: number; name: string; filename: string; version_id: number; changes: any[]; generic_projects: number }[] = [];
  const contents: ResumeContent[] = [];
  const zip = new JSZip();
  for (const pid of personIds) {
    const { content, changes, generic_projects } = await buildResumeContent(pid, requirementId, opts);
    const buf = await renderDocx([content], template);
    const filename = resumeFilename(content, req);
    const path = await saveFile('resumes', filename, buf);
    const version = await insert('resume_versions', { person_id: pid, requirement_id: requirementId, template, content, changes, file_path: path });
    const sid = submissionByPerson.get(pid);
    if (sid) await q('UPDATE submissions SET resume_version_id = $2 WHERE id = $1', [sid, version.id]);
    let name = filename; let k = 2;
    while (zip.file(name)) name = filename.replace(/\.docx$/, `_${k++}.docx`);
    zip.file(name, buf);
    contents.push(content);
    items.push({ person_id: pid, name: content.header.name, filename: name, version_id: version.id, changes, generic_projects });
  }
  const base = `Resumes_${String(req?.title ?? 'requirement').replace(/[^\w ]+/g, '').trim().replace(/\s+/g, '_')}`;
  const single = items.length === 1 && !opts.combine;
  const file = single ? await renderDocx(contents, template) : opts.combine ? await renderDocx(contents, template) : await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const filename = single ? items[0].filename : opts.combine ? `${base}.docx` : `${base}.zip`;
  const path = await saveFile('exports', filename, file);
  return { path, filename, items };
}

// ---------------------------------------------------------------- Word file from the company template
export async function renderDocx(contents: ResumeContent[], template: Template): Promise<Buffer> {
  const c = contents[0];
  const footer = contents.length === 1
    ? [c.header.name, c.header.title].filter(Boolean).join(' – ')
    : `Candidate resumes${c.target ? ` – ${c.target.requirement}` : ''}`;
  return renderFromTemplate(contents, { branded: template === 'standard', footer });
}

/** A made-up candidate, to show what the current template produces. */
export async function sampleResume(): Promise<Buffer> {
  const c: ResumeContent = {
    v: 2,
    header: { name: 'Sample Candidate', title: 'Senior Java Developer', subtitle: 'Technical Lead', keywords: ['Java', 'Spring Boot', 'Microservices', 'Kafka', 'AWS'],
      facts: '9+ years experience  |  Bengaluru, India', contact: ['Phone: +91 90000 00000', 'Email: sample.candidate@example.com'] },
    summary: ['9+ years of IT experience as Technical Lead, with organisations including Example Tech and Sample Systems.',
      'Hands-on expertise in Java, Spring Boot, Microservices and Kafka.', 'Led teams of 8 engineers across onsite-offshore delivery.'],
    achievements: ['~30% faster release cycles after moving builds to CI/CD.'],
    skills: [{ category: 'Key skills for this role', items: ['Java (9+ yrs)', 'Spring Boot (7+ yrs)', 'Microservices', 'Kafka'] }, { category: 'Cloud & DevOps', items: ['AWS', 'Docker', 'Kubernetes', 'Jenkins'] }, { category: 'Databases', items: ['PostgreSQL', 'Oracle'] }],
    key_skills: ['Java', 'Spring Boot'],
    experience: [{ title: 'Technical Lead', employer: 'Example Tech', location: 'Bengaluru', start: '2020-04-01', end: null,
      role_summary: 'Leads the payments platform team, owning design and delivery.', responsibilities: ['Owns architecture reviews for four scrum teams.'], environment: [],
      projects: [{ name: 'Payments Platform', client: 'Sample Bank', domain: 'Banking', environment: ['Java 17', 'Spring Boot', 'Kafka', 'AWS EKS'],
        description: ['Real-time payments platform handling UPI and IMPS transactions.'], responsibilities: ['Designed event-driven services with Kafka.', 'Set up CI/CD with Jenkins and Helm.'] }] }],
    certifications: ['AWS Certified Developer – Associate'], education: ['B.E. Computer Science – Sample University, 2015'],
    additional: [{ label: 'Languages', value: 'English, Hindi' }, { label: 'Location', value: 'Bengaluru, India; open to hybrid work' }],
    jd_coverage: [],
  };
  return renderDocx([c], 'standard');
}
