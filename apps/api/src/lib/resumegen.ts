import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, BorderStyle } from 'docx';
import { q, one, insert } from '../db/index.js';
import { findSkills, findMention } from './skills.js';
import { saveFile } from './storage.js';
import { llmEnabled, llmJson } from './llm.js';
import { getSettings } from './settings.js';

export type Template = 'standard' | 'anonymised' | 'client_minimal';
export const TEMPLATES: { id: Template; label: string; description: string }[] = [
  { id: 'standard', label: 'Company branded', description: 'Your company header, full contact details' },
  { id: 'anonymised', label: 'Anonymised', description: 'Initials only, no contact details or current employer name' },
  { id: 'client_minimal', label: 'Client format (minimal)', description: 'Plain layout: summary, skills matrix, experience' },
];

export interface ResumeContent {
  header: { name: string; headline?: string; email?: string; phone?: string; location?: string; submittedBy?: string };
  summary: string;
  skills: { relevant: { skill: string; years?: number }[]; other: string[] };
  experience: { title?: string; employer?: string; start?: string; end?: string | null; location?: string; bullets: string[] }[];
  certifications: string[];
  education: string[];
  jd_coverage: { skill: string; present: boolean }[];
}

const fmtMonth = (d?: string | null) => {
  if (d === null) return 'Present';
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00Z');
  return dt.toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

export async function buildTailoredResume(personId: number, requirementId: number | null, template: Template, useLlm = true) {
  const person = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!person) throw new Error('person not found');
  const req = requirementId ? await one('SELECT r.*, c.name AS client_name FROM requirements r JOIN clients c ON c.id = r.client_id WHERE r.id = $1', [requirementId]) : null;
  const jobs = await q('SELECT * FROM employment_entries WHERE person_id = $1 ORDER BY start_date DESC NULLS LAST', [personId]);
  const skills = await q('SELECT skill, months FROM person_skills WHERE person_id = $1 ORDER BY months DESC', [personId]);
  const settings = await getSettings();

  const jdSkills: string[] = req ? [...req.must_skills, ...req.nice_skills] : [];
  const has = (s: string) => skills.some((x) => x.skill.toLowerCase() === s.toLowerCase());
  const changes: { section: string; change: string }[] = [];

  // Skills: JD-relevant first (in JD order), then the rest by experience
  const relevant = jdSkills.filter(has).map((s) => {
    const m = skills.find((x) => x.skill.toLowerCase() === s.toLowerCase())!.months;
    return { skill: s, years: m ? Number((m / 12).toFixed(1)) : undefined };
  });
  const other = skills.map((s) => s.skill).filter((s) => !relevant.some((r) => r.skill === s));
  if (relevant.length) changes.push({ section: 'skills', change: `Moved ${relevant.length} JD-relevant skills to the top: ${relevant.map((r) => r.skill).join(', ')}` });

  // Experience: keep chronology and facts; order bullets by JD relevance
  const relevanceOf = (line: string) => jdSkills.filter((s) => findMention(line, s)).length;
  const experience = jobs.map((j) => {
    const bullets = String(j.description ?? '').split('\n').map((l) => l.replace(/^[•\-*–·\s]+/, '').trim()).filter(Boolean);
    const sorted = [...bullets].sort((a, b) => relevanceOf(b) - relevanceOf(a));
    if (sorted.some((b, i) => b !== bullets[i])) changes.push({ section: 'experience', change: `Reordered bullets for ${j.title ?? 'role'} at ${j.employer ?? 'employer'} to lead with JD skills` });
    return { title: j.title, employer: j.employer, start: j.start_date, end: j.end_date, location: j.location, bullets: sorted };
  });

  // Summary built only from stored facts
  const years = person.total_exp_months ? Math.round(person.total_exp_months / 12) : null;
  const role = person.current_designation ?? person.headline ?? 'IT professional';
  const top = (relevant.length ? relevant.map((r) => r.skill) : person.primary_stack ?? []).slice(0, 5);
  let summary = `${role}${years ? ` with ${years} years of experience` : ''}${top.length ? `, with hands-on work in ${top.join(', ')}` : ''}.`;
  const firstSentence = person.summary ? String(person.summary).split(/(?<=\.)\s/)[0] : '';
  if (firstSentence && !/years? of (experience|exp)/i.test(firstSentence)) summary += ` ${firstSentence}`;
  changes.push({ section: 'summary', change: 'Summary rewritten from profile facts to lead with JD-relevant skills' });

  // Optional LLM polish with a guardrail: no new skills, employers or dates may appear
  if (useLlm && llmEnabled() && req) {
    try {
      const allowed = new Set(findSkills(person.resume_text ?? '').concat(skills.map((s) => s.skill)));
      const j: any = await llmJson(`Rewrite this candidate's summary and experience bullets to emphasise relevance to the job description.
RULES: do not add any skill, tool, employer, certification, number or date that is not in the source. You may reorder, shorten and rephrase.
Return JSON: {"summary": string, "experience": [{"index": number, "bullets": string[]}]}
JOB DESCRIPTION:\n${String(req.jd_text ?? '').slice(0, 6000)}
SOURCE SUMMARY: ${summary}
SOURCE EXPERIENCE: ${JSON.stringify(experience.map((e, index) => ({ index, title: e.title, employer: e.employer, bullets: e.bullets })))}`);
      const introduced = (t: string) => findSkills(t).filter((s) => !allowed.has(s));
      const bad = [introduced(j.summary ?? ''), ...(j.experience ?? []).map((e: any) => introduced((e.bullets ?? []).join('\n')))].flat();
      if (bad.length) changes.push({ section: 'guardrail', change: `AI rewrite rejected: it introduced skills not in the source (${[...new Set(bad)].join(', ')})` });
      else {
        if (j.summary) summary = j.summary;
        for (const e of j.experience ?? []) if (experience[e.index] && Array.isArray(e.bullets) && e.bullets.length) experience[e.index].bullets = e.bullets;
        changes.push({ section: 'ai', change: 'Summary and bullets rephrased by AI (validated: no new skills introduced)' });
      }
    } catch (e: any) {
      changes.push({ section: 'ai', change: `AI rewrite skipped: ${String(e.message ?? e).slice(0, 80)}` });
    }
  }

  const anonymised = template === 'anonymised';
  const initials = String(person.full_name).split(/\s+/).map((w: string) => w[0]?.toUpperCase() + '.').join(' ');
  const content: ResumeContent = {
    header: {
      name: anonymised ? `Candidate ${initials}` : person.full_name,
      headline: person.headline ?? undefined,
      email: anonymised || template === 'client_minimal' ? undefined : person.email ?? undefined,
      phone: anonymised || template === 'client_minimal' ? undefined : person.phone ?? undefined,
      location: [person.city, person.country].filter(Boolean).join(', ') || undefined,
      submittedBy: template === 'standard' ? settings.company_name : undefined,
    },
    summary,
    skills: { relevant, other },
    experience: anonymised ? experience.map((e, i) => (i === 0 && e.end === null ? { ...e, employer: 'Current employer (confidential)' } : e)) : experience,
    certifications: person.certifications ?? [],
    education: (Array.isArray(person.education) ? person.education : []).map((e: any) => e.text ?? String(e)),
    jd_coverage: jdSkills.map((s) => ({ skill: s, present: has(s) })),
  };
  if (anonymised) changes.push({ section: 'header', change: 'Name reduced to initials; contact details and current employer hidden' });

  const buf = await renderDocx(content, template);
  const safeName = `${content.header.name.replace(/[^\w ]+/g, '').replace(/\s+/g, '_')}_${req ? req.title.replace(/[^\w ]+/g, '').replace(/\s+/g, '_') : 'profile'}.docx`;
  const path = await saveFile('resumes', safeName, buf);
  const version = await insert('resume_versions', { person_id: personId, requirement_id: requirementId, template, content, changes, file_path: path });
  return { version, content, changes, filename: safeName };
}

export async function renderDocx(c: ResumeContent, template: Template): Promise<Buffer> {
  const H = (text: string) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 80 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '999999', space: 2 } } });
  const P = (text: string) => new Paragraph({ children: [new TextRun({ text, size: 21 })], spacing: { after: 60 } });
  const children: Paragraph[] = [];
  if (c.header.submittedBy) children.push(new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: `Submitted by ${c.header.submittedBy}`, size: 18, color: '666666' })] }));
  children.push(new Paragraph({ children: [new TextRun({ text: c.header.name, bold: true, size: 36 })] }));
  if (c.header.headline) children.push(new Paragraph({ children: [new TextRun({ text: c.header.headline, size: 24, color: '444444' })] }));
  const contact = [c.header.email, c.header.phone, c.header.location].filter(Boolean).join('  |  ');
  if (contact) children.push(new Paragraph({ children: [new TextRun({ text: contact, size: 20 })], spacing: { after: 120 } }));

  children.push(H('Professional summary'), P(c.summary));
  children.push(H(template === 'client_minimal' ? 'Skills matrix' : 'Key skills'));
  if (c.skills.relevant.length) {
    for (const s of c.skills.relevant) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: s.skill, bold: true, size: 21 }), new TextRun({ text: s.years ? ` – ${s.years} yrs` : '', size: 21 })] }));
  }
  if (c.skills.other.length) children.push(P(`${c.skills.relevant.length ? 'Also: ' : ''}${c.skills.other.join(', ')}`));

  children.push(H('Professional experience'));
  for (const e of c.experience) {
    children.push(new Paragraph({ spacing: { before: 120 }, children: [
      new TextRun({ text: [e.title, e.employer].filter(Boolean).join(' – '), bold: true, size: 22 }),
      new TextRun({ text: `   ${fmtMonth(e.start)} – ${fmtMonth(e.end)}${e.location ? `  |  ${e.location}` : ''}`, size: 19, color: '666666' }),
    ] }));
    for (const b of e.bullets) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: b, size: 21 })] }));
  }
  if (c.certifications.length) { children.push(H('Certifications')); for (const x of c.certifications) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun({ text: x, size: 21 })] })); }
  if (c.education.length) { children.push(H('Education')); for (const x of c.education) children.push(P(x)); }

  const doc = new Document({ styles: { default: { document: { run: { font: 'Calibri' } } } }, sections: [{ properties: { page: { margin: { top: 900, bottom: 900, left: 1000, right: 1000 } } }, children }] });
  return Packer.toBuffer(doc);
}
