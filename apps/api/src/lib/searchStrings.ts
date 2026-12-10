/**
 * Search strings for finding candidates by hand on LinkedIn (and Google X-ray), built from a requirement's JD.
 * LinkedIn keyword search understands quotes, AND, OR, NOT and parentheses (operators in capitals).
 */
import { SKILL_ALIASES, findMention } from './skills.js';
import { scoreRoles } from './roles.js';
import { llmEnabled, llmJson } from './llm.js';
import { recordExample, learnedSearchTitles } from './learned.js';

export interface SearchInputs { titles: string[]; skills: string[][]; optional: string[]; locations: string[]; exclude: string[]; expMin?: number | null; expMax?: number | null }
export interface SearchString { id: string; label: string; where: 'linkedin' | 'recruiter' | 'google'; text: string; note?: string; url?: string; field?: string }

const q = (t: string) => (/[\s/&+#.-]/.test(t) || /^(and|or|not)$/i.test(t) ? `"${t.replace(/"/g, '')}"` : t);
const or = (terms: string[]) => { const u = [...new Set(terms.filter(Boolean))]; return u.length > 1 ? `(${u.map(q).join(' OR ')})` : u.length ? q(u[0]) : ''; };
const and = (parts: string[]) => parts.filter(Boolean).join(' AND ');
const DEFAULT_EXCLUDE = ['recruiter', 'talent acquisition', 'intern', 'fresher', 'trainer'];

// spellings people actually write on profiles, beyond the taxonomy
const EXTRA: Record<string, string[]> = {
  'Azure Data Factory': ['ADF'], 'Kubernetes': ['K8s'], 'Amazon Web Services': ['AWS'], 'Google Cloud': ['GCP'], 'JavaScript': ['JS'], 'TypeScript': ['TS'],
  'Spring Boot': ['Springboot'], 'Machine Learning': ['ML'], 'Artificial Intelligence': ['AI'], 'Generative AI': ['GenAI', 'Gen AI'], 'Large Language Models': ['LLM'],
  'SAP FICO': ['FICO', 'SAP FI/CO'], 'SAP ABAP': ['ABAP'], 'Oracle Fusion': ['Fusion Cloud'], 'Adobe Experience Platform': ['AEP'], 'Adobe Journey Optimizer': ['AJO'],
  'Terraform': ['IaC'], 'CI/CD': ['Jenkins'], 'Power BI': ['PowerBI'],
};

/** A few spellings per skill: the name, common short forms and the most used aliases (LinkedIn keyword boxes are short). */
export function skillTerms(skill: string, max = 3) {
  const aliases = [...(EXTRA[skill] ?? []), ...(SKILL_ALIASES[skill] ?? [])].filter((a) => a.length > 1 && a.toLowerCase() !== skill.toLowerCase());
  // "spark sql" -> "Spark SQL", "t-sql" -> "T-SQL", "sap fi" -> "SAP FI"
  const STOP = /^(as|of|and|in|on|the|to|for|with)$/;
  const tidy = (a: string) => (/[A-Z]/.test(a) ? a : a.split(/(\s+|-)/).map((w, i) => (STOP.test(w) && i ? w
    : (w.length <= 3 && /^[a-z]+$/.test(w)) || /^[a-z]*\d[a-z\d]*$/.test(w) || /^[a-z]sql$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(''));
  const short = aliases.filter((a) => a.length <= 6).map(tidy);
  const long = aliases.filter((a) => a.length > 6).map(tidy);
  return [skill, ...short, ...long].filter((v, i, a) => a.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i).slice(0, max);
}

/** Job-title variants: the JD title cleaned up, Developer/Engineer swaps, and the closest technical role. */
export function titleVariants(title: string, skills: string[]) {
  const clean = title.replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[-–|,:].*$/, '').replace(/\b(contract|c2h|contract to hire|permanent|remote|hybrid|onsite|urgent|immediate joiner[s]?|req(uirement)?|position|role|opening|for|with|\d+\+?\s*(years?|yrs))\b.*$/i, '')
    .replace(/\b(sr\.?|senior|jr\.?|junior|lead|principal|staff|associate|asst\.?)\b/gi, ' ').replace(/\s{2,}/g, ' ').trim();
  const out = new Set<string>();
  if (clean) out.add(clean);
  if (/developer/i.test(clean)) out.add(clean.replace(/developer/i, 'Engineer'));
  if (/engineer/i.test(clean) && !/data engineer|devops|site reliability|platform/i.test(clean)) out.add(clean.replace(/engineer/i, 'Developer'));
  // "Azure Data Engineer" -> also "Data Engineer": many profiles drop the platform from the title (skills keep the search precise)
  const generic = clean.match(/\b((?:data|devops|cloud|software|backend|front ?end|full ?stack|qa|test|ml|machine learning|ai|platform|site reliability|integration)\s+(?:engineer|developer|architect|lead))$/i)?.[1];
  if (generic && generic.toLowerCase() !== clean.toLowerCase()) out.add(generic.replace(/\b\w/g, (c) => c.toUpperCase()));
  for (const r of scoreRoles({ titles: [title], skills: skills.map((s) => ({ skill: s, months: 12 })) }).slice(0, 2)) {
    const n = r.role.replace(/\s*\(.*\)$/, '');
    if (!n.includes('/')) out.add(n); else n.split('/').map((x) => x.trim()).filter((x) => x.split(' ').length > 1).forEach((x) => out.add(x));
  }
  return [...out].filter((t) => t.length >= 3).slice(0, 4);
}

/**
 * What the AI sourcer added, as built-in knowledge: the job titles people really use for each kind of role, and
 * words that pull in the wrong profiles for it.
 */
const TITLE_SYNONYMS: [RegExp, string[], string[]][] = [
  [/\bdata engineer/i, ['Data Engineer', 'Big Data Engineer', 'ETL Developer', 'Data Platform Engineer', 'Azure Data Engineer'], ['data entry']],
  [/\b(java|j2ee)\b.*(developer|engineer|lead|architect)/i, ['Java Developer', 'Java Engineer', 'Backend Developer', 'J2EE Developer', 'Software Engineer'], []],
  [/\b(python)\b.*(developer|engineer)/i, ['Python Developer', 'Python Engineer', 'Backend Developer', 'Django Developer'], []],
  [/\b(\.net|dotnet|c#)\b/i, ['.NET Developer', 'C# Developer', 'ASP.NET Developer', 'Dot Net Developer'], []],
  [/\b(react|angular|front ?end|ui) (developer|engineer)/i, ['Frontend Developer', 'UI Developer', 'React Developer', 'Front End Engineer'], []],
  [/\bfull ?stack/i, ['Full Stack Developer', 'Full Stack Engineer', 'MERN Stack Developer', 'Software Engineer'], []],
  [/\b(devops|site reliability|sre)\b/i, ['DevOps Engineer', 'Site Reliability Engineer', 'Cloud Engineer', 'Platform Engineer', 'Build and Release Engineer'], ['helpdesk']],
  [/\bcloud (engineer|architect)/i, ['Cloud Engineer', 'Cloud Architect', 'DevOps Engineer', 'Infrastructure Engineer'], ['helpdesk']],
  [/\b(qa|test|sdet|quality)\b/i, ['QA Engineer', 'SDET', 'Test Automation Engineer', 'Automation Tester', 'Quality Engineer'], ['manufacturing']],
  [/\bsap\b.*\b(fico|fi\/co|finance)/i, ['SAP FICO Consultant', 'SAP FI/CO Consultant', 'SAP Finance Consultant', 'SAP S/4HANA Finance Consultant'], []],
  [/\bsap\b.*\babap/i, ['SAP ABAP Consultant', 'SAP ABAP Developer', 'ABAP Developer', 'SAP Technical Consultant'], []],
  [/\bsap\b/i, ['SAP Consultant', 'SAP Functional Consultant', 'SAP Technical Consultant'], []],
  [/\boracle (fusion|ebs|erp|hcm|scm|cloud)/i, ['Oracle Fusion Consultant', 'Oracle Cloud Consultant', 'Oracle EBS Consultant', 'Oracle Functional Consultant'], []],
  [/\b(machine learning|ml|ai|genai|data scientist)\b/i, ['Machine Learning Engineer', 'Data Scientist', 'AI Engineer', 'ML Engineer', 'GenAI Engineer'], ['data entry', 'annotator']],
  [/\bsalesforce/i, ['Salesforce Developer', 'Salesforce Consultant', 'Salesforce Administrator', 'SFDC Developer'], ['sales executive', 'sales manager']],
  [/\b(security|soc|cyber)\b/i, ['Security Engineer', 'Cyber Security Analyst', 'SOC Analyst', 'Cloud Security Engineer', 'Information Security Analyst'], ['security guard', 'security officer']],
  [/\b(power bi|bi developer|tableau)\b/i, ['Power BI Developer', 'BI Developer', 'Business Intelligence Developer', 'Tableau Developer'], []],
  [/\b(adobe experience|aep|ajo|adobe journey)/i, ['Adobe Experience Platform Developer', 'AEP Consultant', 'Adobe Journey Optimizer Consultant', 'Adobe Campaign Developer'], ['graphic designer', 'photoshop']],
  [/\b(android|ios|mobile|flutter|react native)\b/i, ['Mobile Developer', 'Android Developer', 'iOS Developer', 'Flutter Developer'], ['mobile sales']],
  [/\b(business analyst)\b/i, ['Business Analyst', 'Business Systems Analyst', 'Functional Analyst'], ['data entry']],
  [/\b(project manager|scrum master|delivery manager)\b/i, ['Project Manager', 'Delivery Manager', 'Scrum Master', 'Program Manager'], ['construction', 'civil']],
];
export function synonymsFor(title: string) {
  const hit = TITLE_SYNONYMS.find(([re]) => re.test(title));
  return hit ? { titles: hit[1], exclude: hit[2] } : { titles: [], exclude: [] };
}

const GENERIC = new Set(['SQL', 'Python', 'Java', 'Azure', 'AWS', 'GCP', 'Git', 'Agile', 'Linux', 'JavaScript', 'HTML/CSS', 'REST APIs', 'Jira', 'Excel', 'Communication']);

/** Most telling skills first: drop broad ones covered by a specific one (Azure < Azure Data Factory, Apache Spark < PySpark),
 *  order by where the JD mentions them, generic skills last. */
export function rankSkills(skills: string[], jd = '') {
  const lower = (x: string) => x.toLowerCase();
  const kept = skills.filter((a) => !skills.some((b) => b !== a && (lower(b).startsWith(lower(a) + ' ') || (SKILL_ALIASES[a] ?? []).map(lower).includes(lower(b)))));
  const pos = (sk: string) => { const m = findMention(jd, sk) ?? (SKILL_ALIASES[sk] ?? []).map((al) => findMention(jd, al)).find(Boolean); return m ? m.index : 1e9; };
  return kept.sort((a, b) => Number(GENERIC.has(a)) - Number(GENERIC.has(b)) || pos(a) - pos(b));
}

export function defaultInputs(r: any): SearchInputs {
  const must: string[] = rankSkills(r.must_skills ?? [], r.jd_text ?? '');
  const syn = synonymsFor(`${r.title ?? ''}`);
  const titles = [...titleVariants(r.title ?? '', must), ...learnedSearchTitles(r.title ?? ''), ...syn.titles].filter((t, i, a) => a.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i).slice(0, 5);
  return {
    titles,
    skills: must.slice(0, 4).map((s) => skillTerms(s)),
    optional: (r.nice_skills ?? []).slice(0, 4),
    locations: (r.locations ?? []).map((l: any) => l.city).filter(Boolean).slice(0, 3),
    exclude: [...new Set([...DEFAULT_EXCLUDE, ...syn.exclude])].slice(0, 7), expMin: r.exp_min, expMax: r.exp_max,
  };
}

const li = (k: string) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(k)}&origin=GLOBAL_SEARCH_HEADER`;
const google = (k: string) => `https://www.google.com/search?q=${encodeURIComponent(k)}`;

export function buildStrings(i: SearchInputs): SearchString[] {
  const titles = or(i.titles);
  const groups = i.skills.filter((g) => g.length).map(or);
  const not = i.exclude.length ? ` NOT ${or(i.exclude)}` : '';
  const loc = i.locations.length ? or(i.locations) : '';
  const out: SearchString[] = [];
  const push = (s: SearchString) => { if (s.text.replace(/[()" ]|AND|OR|NOT/g, '').length) out.push(s); };
  const exp = i.expMin || i.expMax ? `${i.expMin ?? 0}–${i.expMax ?? '15+'} years` : null;

  push({ id: 'precise', label: 'Best match: title + the two key skills', where: 'linkedin', text: and([titles, ...groups.slice(0, 2)]) + not,
    note: 'Start here. Then narrow with LinkedIn filters: Locations' + (i.locations.length ? ` (${i.locations.join(', ')})` : '') + ', Current company, Past company.' });
  if (groups.length > 2) push({ id: 'all-skills', label: 'Title + every must-have skill (fewer, closer matches)', where: 'linkedin', text: and([titles, ...groups]) + not });
  push({ id: 'skills-any-title', label: 'Skills only, any job title (finds people with different titles)', where: 'linkedin', text: and(groups.slice(0, 3)) + not,
    note: 'Catches candidates whose title does not match, e.g. "Consultant" or "Software Engineer".' });
  push({ id: 'broad', label: 'Broad: title + any of the key skills', where: 'linkedin', text: and([titles, or(i.skills.slice(0, 3).map((g) => g[0]))]) + not, note: 'Use when the precise search returns too few people.' });
  if (loc) push({ id: 'local', label: `Local: best match in ${i.locations.join(' / ')}`, where: 'linkedin', text: and([titles, groups[0], loc]) + not,
    note: 'City in the keywords also finds people who list it in their profile text; the Locations filter is stricter.' });
  if (i.optional.length) push({ id: 'plus', label: 'Best match + a nice-to-have skill', where: 'linkedin', text: and([titles, groups[0], or(i.optional)]) + not });
  for (const s of out) s.url = li(s.text);

  // LinkedIn Recruiter / Recruiter Lite: separate boxes
  push({ id: 'rec-title', label: 'Recruiter: Job titles box', where: 'recruiter', field: 'Job titles', text: titles,
    note: `Set "Current" for the title, Years of experience ${exp ?? 'as per JD'}${i.locations.length ? `, Locations ${i.locations.join(', ')}` : ''}.` });
  push({ id: 'rec-keywords', label: 'Recruiter: Keywords box', where: 'recruiter', field: 'Keywords', text: and(groups) + not });
  if (i.skills.length) push({ id: 'rec-skills', label: 'Recruiter: Skills and assessments', where: 'recruiter', field: 'Skills', text: i.skills.map((g) => g[0]).join(', '), note: 'Add each as a skill filter; mark the first two as "must have".' });

  // Google X-ray of public profiles
  const gx = (core: string[]) => `site:linkedin.com/in ${core.filter(Boolean).join(' ')} -inurl:jobs -intitle:recruiter`;
  push({ id: 'google', label: 'Google X-ray: public LinkedIn profiles', where: 'google', text: gx([titles, ...groups.slice(0, 2), loc]), note: 'Google ignores NOT/AND; spaces mean AND, OR must be in capitals.' });
  push({ id: 'google-skills', label: 'Google X-ray: skills only', where: 'google', text: gx([...groups.slice(0, 3), loc]) });
  for (const s of out) if (s.where === 'google') { s.text = s.text.replace(/ AND /g, ' '); s.url = google(s.text); }
  return out;
}

/** AI: better title variants and the spellings candidates really use, from the full JD. */
export async function aiInputs(r: any, base: SearchInputs): Promise<SearchInputs> {
  if (!llmEnabled()) throw new Error('AI is not configured (ANTHROPIC_API_KEY)');
  const res: any = await llmJson(`You are a senior technical sourcer. From this job description, prepare inputs for LinkedIn boolean searches.
Return {"titles": [up to 5 job titles candidates actually use on LinkedIn for this role, most common first],
 "skills": [[up to 3 spellings for must-have skill 1], [... skill 2], ... up to 4 skills, most distinctive skill first, skip generic ones like "communication"],
 "optional": [up to 4 nice-to-have skills], "exclude": [up to 6 words that pull in wrong profiles, e.g. recruiter, intern, plus role-specific ones]}
Keep each term short (1-3 words); no operators inside terms.

Title: ${r.title}
Experience: ${r.exp_min ?? '?'}-${r.exp_max ?? '?'} years
JD:
${String(r.jd_text ?? '').slice(0, 5000)}`, 1200, { feature: 'search_strings', requirement_id: r.id });
  const clean = (a: any, n: number) => (Array.isArray(a) ? a.map((x) => String(x).replace(/["()]/g, '').trim()).filter((x) => x && x.length <= 40).slice(0, n) : []);
  const skills = Array.isArray(res.skills) ? res.skills.map((g: any) => clean(g, 3)).filter((g: string[]) => g.length).slice(0, 4) : [];
  if (clean(res.titles, 5).length) await recordExample('search_titles', null, 'ai', { title: r.title, titles: clean(res.titles, 5), exclude: clean(res.exclude, 6) });
  return {
    ...base,
    titles: clean(res.titles, 5).length ? clean(res.titles, 5) : base.titles,
    skills: skills.length ? skills : base.skills,
    optional: clean(res.optional, 4).length ? clean(res.optional, 4) : base.optional,
    exclude: clean(res.exclude, 6).length ? clean(res.exclude, 6) : base.exclude,
  };
}
