/**
 * Word resume from the company template (templates/resume-template.docx, or one uploaded in Settings).
 * The template supplies the page set-up, header (logo, company name), styles and fonts; the body is written in the
 * template's own formatting: centred name and title, key-skill line, section headings with a rule, a two-column
 * skills table, employer / role lines, projects with Client, Domain, Project Summary, Roles & Responsibilities and
 * Tools & Technologies. The footer is rewritten for each candidate ("Name – Title | Page n").
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile as fsRead } from 'node:fs/promises';
import JSZip from 'jszip';
import { q } from '../db/index.js';
import { readFile } from './storage.js';
import type { ResumeContent } from './resumegen.js';

export const BUILTIN_RESUME_TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates/resume-template.docx');

export async function resumeTemplateBuffer(): Promise<{ buf: Buffer; custom: boolean; name: string }> {
  const row = (await q(`SELECT value FROM settings WHERE key = 'resume_template'`))[0]?.value;
  if (row?.storage_path) {
    try { return { buf: await readFile(row.storage_path), custom: true, name: row.filename ?? 'resume-template.docx' }; } catch { /* fall back to the built-in one */ }
  }
  return { buf: await fsRead(BUILTIN_RESUME_TEMPLATE), custom: false, name: 'resume-template.docx' };
}

// ---------------------------------------------------------------- WordprocessingML pieces (the template's formatting)
const NAVY = '1F3864', BLUE = '2E5597', GREY = '555555';
const NUM_ID = 901, ABSTRACT_ID = 901;
const esc = (s: string) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
type R = { t: string; b?: boolean; i?: boolean; color?: string; sz?: number; tab?: boolean };
const run = (r: R) => {
  const pr = [r.b && '<w:b/><w:bCs/>', r.i && '<w:i/><w:iCs/>', r.color && `<w:color w:val="${r.color}"/>`, r.sz && `<w:sz w:val="${r.sz}"/><w:szCs w:val="${r.sz}"/>`].filter(Boolean).join('');
  return `<w:r>${pr ? `<w:rPr>${pr}</w:rPr>` : ''}${r.tab ? '<w:tab/>' : ''}<w:t xml:space="preserve">${esc(r.t)}</w:t></w:r>`;
};
const p = (runs: R[], ppr = '') => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${runs.map(run).join('')}</w:p>`;
const sp = (before?: number, after?: number) => `<w:spacing${before != null ? ` w:before="${before}"` : ''}${after != null ? ` w:after="${after}"` : ''}/>`;
const center = '<w:jc w:val="center"/>';

const nameLine = (t: string) => p([{ t: t.toUpperCase(), b: true, color: NAVY, sz: 40 }], `${sp(undefined, 40)}${center}`);
const titleLine = (t: string) => p([{ t, b: true, color: BLUE, sz: 24 }], `${sp(undefined, 60)}${center}`);
const greyLine = (t: string, after = 120) => p([{ t, color: GREY, sz: 19 }], `${sp(undefined, after)}${center}`);
const heading = (t: string) => p([{ t: t.toUpperCase(), b: true, color: NAVY, sz: 24 }],
  `<w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="2" w:color="${NAVY}"/></w:pBdr>${sp(240, 100)}`);
const bullet = (runs: R[]) => p(runs, `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${NUM_ID}"/></w:numPr>${sp(undefined, 40)}`);
const labelled = (label: string, text: string, ppr = `<w:keepNext/>${sp(undefined, 40)}`) => p([{ t: `${label}: `, b: true }, { t: text }], ppr);
/** "Master of Science – Andhra University": the part before the first dash or comma in bold, like the template */
const boldLead = (s: string): R[] => {
  const m = s.match(/^(.{3,90}?)(\s+[–—-]\s+|,\s+|\s+\|\s+)(.+)$/);
  return m ? [{ t: m[1], b: true }, { t: `${m[2].includes('|') ? '  |  ' : ' – '}${m[3]}` }] : [{ t: s, b: true }];
};
/** "~35% productivity improvement …": the leading figure in bold, like the template's Key Achievements */
const boldFigure = (s: string): R[] => {
  const m = s.match(/(~|over |about |nearly |more than )?\d[\d,.]*\s*(%|\+|x\b|million\+?|mn\b|crore|lakh|k\b)?/i);
  if (!m || m.index == null) return [{ t: s }];
  const fig = m[0];
  if (/^(19|20)\d{2}$/.test(fig.trim()) || !(m[2] || m[1])) {
    // a plain number counts only with a unit word after it ("8,000 linear km", "2 hours")
    if (!/^\s*(linear\s+)?(km|hours?|hrs|days|users|clients|projects|members|people|engineers|tb|gb|countries|sites|models|applications|apps|systems|servers|transactions)\b/i.test(s.slice(m.index + fig.length))) return [{ t: s }];
  }
  // the figure and up to two following words, stopping at a preposition
  const rest = s.slice(m.index + fig.length);
  const tail = rest.match(/^(\s+(?!(?:by|across|for|in|through|with|using|on|at|to|of|from|and|while)\b)[\w\-/]+){0,2}/i)?.[0] ?? '';
  const a = m.index, b = m.index + fig.length + tail.length;
  return [a > 0 && { t: s.slice(0, a) }, { t: s.slice(a, b).trim(), b: true }, b < s.length && { t: s.slice(b) }].filter(Boolean) as R[];
};

function skillsTable(rows: { category: string; items: string[] }[]) {
  const cellMar = '<w:tcMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tcMar>';
  const b = '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>';
  return `<w:tbl><w:tblPr><w:tblW w:w="10466" w:type="dxa"/><w:tblBorders>${b}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="10" w:type="dxa"/><w:right w:w="10" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr>`
    + `<w:tblGrid><w:gridCol w:w="2700"/><w:gridCol w:w="7766"/></w:tblGrid>`
    + rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>`
      + `<w:tc><w:tcPr><w:tcW w:w="2700" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="DCE6F2"/>${cellMar}</w:tcPr>${p([{ t: r.category, b: true, sz: 20 }])}</w:tc>`
      + `<w:tc><w:tcPr><w:tcW w:w="7766" w:type="dxa"/>${cellMar}</w:tcPr>${p([{ t: r.items.join(', '), sz: 20 }])}</w:tc></w:tr>`).join('')
    + `</w:tbl>`;
}

const fmtMonth = (d?: string | null) => {
  if (d === null) return 'Present';
  if (!d) return '';
  return new Date(d + 'T00:00:00Z').toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** The body of one candidate's resume. */
export function resumeBodyXml(c: ResumeContent): string {
  const out: string[] = [];
  out.push(nameLine(c.header.name));
  if (c.header.title) out.push(titleLine([c.header.title, c.header.subtitle].filter(Boolean).join('  |  ')));
  if (c.header.keywords?.length) out.push(greyLine(c.header.keywords.join('  •  '), c.header.contact?.length || c.header.facts ? 40 : 120));
  if (c.header.facts) out.push(greyLine(c.header.facts, c.header.contact?.length ? 40 : 120));
  if (c.header.contact?.length) out.push(greyLine(c.header.contact.join('  |  ')));

  out.push(heading('Professional Summary'));
  for (const s of c.summary) out.push(bullet([{ t: s }]));

  if (c.achievements?.length) { out.push(heading('Key Achievements')); for (const s of c.achievements) out.push(bullet(boldFigure(s))); }

  if (c.skills.length) { out.push(heading('Technical Skills')); out.push(skillsTable(c.skills)); }

  out.push(heading('Professional Experience'));
  for (const e of c.experience) {
    out.push(p([{ t: e.employer ?? 'Employer', b: true, color: NAVY, sz: 23 }, ...(e.location ? [{ t: `  |  ${e.location}`, color: GREY }] : [])], `<w:keepNext/>${sp(200, 20)}`));
    const dates = [fmtMonth(e.start), fmtMonth(e.end)].filter(Boolean).join(' – ');
    out.push(p([{ t: e.title ?? '', b: true, i: true }, { t: dates, b: true, tab: true }], `<w:keepNext/><w:tabs><w:tab w:val="right" w:pos="10466"/></w:tabs>${sp(undefined, 80)}`));
    if (e.role_summary) out.push(labelled('Role Summary', e.role_summary));
    for (const r of e.responsibilities) out.push(bullet([{ t: r }]));
    if (e.environment.length && !e.projects.length) out.push(p([{ t: 'Tools & Technologies: ', b: true }, { t: e.environment.join(', '), i: true }], sp(40, 80)));
    e.projects.forEach((pr, k) => {
      out.push(p([{ t: `${e.projects.length > 1 ? `Project ${k + 1}` : 'Project'}: ${pr.name}`, b: true, color: BLUE }], `<w:keepNext/>${sp(120, 30)}`));
      const meta: R[] = [];
      const add = (label: string, v?: string) => { if (!v) return; if (meta.length) meta.push({ t: '   |   ' }); meta.push({ t: `${label}: `, b: true }, { t: v }); };
      add('Client', pr.client); add('Domain', pr.domain); add('Duration', pr.duration); add('Role', pr.role); add('Team Size', pr.team_size);
      if (meta.length) out.push(p(meta, `<w:keepNext/>${sp(undefined, 30)}`));
      if (pr.description.length) out.push(labelled('Project Summary', pr.description.join(' ')));
      if (pr.responsibilities.length) {
        out.push(p([{ t: 'Roles & Responsibilities:', b: true }], `<w:keepNext/>${sp(undefined, 30)}`));
        for (const r of pr.responsibilities) out.push(bullet([{ t: r }]));
      }
      if (pr.environment.length) out.push(p([{ t: 'Tools & Technologies: ', b: true }, { t: pr.environment.join(', '), i: true }], sp(40, 80)));
    });
  }

  if (c.education.length) { out.push(heading('Education')); for (const s of c.education) out.push(bullet(boldLead(s))); }
  if (c.certifications.length) { out.push(heading('Certifications')); for (const s of c.certifications) out.push(bullet(boldLead(s))); }
  if (c.awards?.length) { out.push(heading('Awards & Recognition')); for (const s of c.awards) out.push(bullet([{ t: s }])); }
  if (c.affiliations?.length) { out.push(heading('Professional Affiliations')); for (const s of c.affiliations) out.push(bullet([{ t: s }])); }
  if (c.additional?.length) { out.push(heading('Additional Information')); for (const a of c.additional) out.push(bullet([{ t: `${a.label}:`, b: true }, { t: ` ${a.value}` }])); }
  return out.join('');
}

const footerXml = (text: string, ns: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr ${ns}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>`
  + `${run({ t: `${text}  |  Page `, color: '777777', sz: 16 })}`
  + `<w:r><w:rPr><w:color w:val="777777"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>`
  + `<w:r><w:rPr><w:color w:val="777777"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>`
  + `<w:r><w:rPr><w:color w:val="777777"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>`
  + `<w:r><w:rPr><w:color w:val="777777"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>1</w:t></w:r>`
  + `<w:r><w:rPr><w:color w:val="777777"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;

const BULLET_ABSTRACT = `<w:abstractNum w:abstractNumId="${ABSTRACT_ID}"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="260"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:hint="default"/></w:rPr></w:lvl></w:abstractNum>`;
const BULLET_NUM = `<w:num w:numId="${NUM_ID}"><w:abstractNumId w:val="${ABSTRACT_ID}"/></w:num>`;
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/**
 * Fill the template with one or more resumes (several are separated by page breaks).
 * branded=false removes the template's header (logo / company name) for a plain client copy.
 */
export async function renderFromTemplate(contents: ResumeContent[], opts: { branded: boolean; footer: string }): Promise<Buffer> {
  const { buf } = await resumeTemplateBuffer();
  const zip = await JSZip.loadAsync(buf);
  const docPath = 'word/document.xml';
  let doc = await zip.file(docPath)!.async('string');
  const bodyStart = doc.indexOf('<w:body>');
  const bodyEnd = doc.lastIndexOf('</w:body>');
  if (bodyStart < 0 || bodyEnd < 0) throw new Error('The resume template is not a valid Word document');
  const inner = doc.slice(bodyStart + 8, bodyEnd);
  let sect = inner.match(/<w:sectPr[\s\S]*<\/w:sectPr>\s*$/)?.[0] ?? '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="900" w:right="720" w:bottom="800" w:left="720" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
  if (!opts.branded) sect = sect.replace(/<w:headerReference[^>]*\/>/g, '');

  // footer: rewrite the file the section points at, or add one
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  const fRef = sect.match(/<w:footerReference[^>]*w:type="default"[^>]*r:id="([^"]+)"/)?.[1] ?? sect.match(/<w:footerReference[^>]*r:id="([^"]+)"/)?.[1];
  const fTarget = fRef ? rels.match(new RegExp(`Id="${fRef}"[^>]*Target="([^"]+)"`))?.[1] ?? rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${fRef}"`))?.[1] : null;
  if (fTarget) zip.file(`word/${fTarget.replace(/^\/?word\//, '')}`, footerXml(opts.footer, W_NS));
  else {
    zip.file('word/footer-rax.xml', footerXml(opts.footer, W_NS));
    zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rIdRaxFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer-rax.xml"/></Relationships>'));
    const ct = await zip.file('[Content_Types].xml')!.async('string');
    if (!ct.includes('/word/footer-rax.xml')) zip.file('[Content_Types].xml', ct.replace('</Types>', '<Override PartName="/word/footer-rax.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'));
    sect = sect.replace(/(<w:sectPr[^>]*>)/, '$1<w:footerReference w:type="default" r:id="rIdRaxFooter"/>');
  }

  // our bullet list definition, so bullets look the same whatever the template defines
  const numPath = 'word/numbering.xml';
  let num = zip.file(numPath) ? await zip.file(numPath)!.async('string') : null;
  if (num) {
    if (!num.includes(`w:abstractNumId="${ABSTRACT_ID}"`)) {
      const firstNum = num.indexOf('<w:num ');
      num = firstNum >= 0 ? num.slice(0, firstNum) + BULLET_ABSTRACT + num.slice(firstNum) : num.replace('</w:numbering>', `${BULLET_ABSTRACT}</w:numbering>`);
      num = num.replace('</w:numbering>', `${BULLET_NUM}</w:numbering>`);
    }
  } else {
    num = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering ${W_NS}>${BULLET_ABSTRACT}${BULLET_NUM}</w:numbering>`;
    const r2 = (await zip.file('word/_rels/document.xml.rels')!.async('string'));
    zip.file('word/_rels/document.xml.rels', r2.replace('</Relationships>', '<Relationship Id="rIdRaxNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'));
    const ct = await zip.file('[Content_Types].xml')!.async('string');
    zip.file('[Content_Types].xml', ct.replace('</Types>', '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'));
  }
  zip.file(numPath, num);

  const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const body = contents.map(resumeBodyXml).join(pageBreak);
  doc = doc.slice(0, bodyStart + 8) + body + sect + doc.slice(bodyEnd);
  zip.file(docPath, doc);
  // no folder entries: some cloud services refuse to open a .docx that has them
  for (const k of Object.keys(zip.files)) if (zip.files[k].dir) delete (zip.files as any)[k];
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
