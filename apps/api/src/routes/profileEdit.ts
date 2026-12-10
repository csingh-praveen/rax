/**
 * Edit every part of a candidate profile in the app: contact details and LinkedIn, current role and preferences,
 * headline and About, skills, the whole work history with responsibilities and projects, and the resume sections
 * (summary, technical skills, projects, education, certifications, other sections). Edits are kept when the
 * profile is rebuilt; search, roles, tags and duplicate checks use them straight away.
 */
import type { FastifyInstance } from 'fastify';
import { roles } from '../lib/auth.js';
import { q, one, update } from '../db/index.js';
import { canonicalSkill } from '../lib/skills.js';
import { refreshTags } from '../lib/ingest.js';
import { refreshProfile, resumeProfileOf, buildResumeProfile, experienceWithDetails } from '../lib/profile.js';
import { normaliseLinkedIn } from '../lib/linkedin.js';
import { structureResume, PROFILE_VERSION } from '../lib/resumeProfile.js';

const canEdit = roles('admin', 'recruiter', 'account_manager', 'hr_ops');
const str = (v: any, max = 500) => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const list = (v: any, max = 200) => (Array.isArray(v) ? v : String(v ?? '').split(/\n/)).map((x: any) => String(x ?? '').trim()).filter(Boolean).slice(0, max);
const date = (v: any) => { const s = String(v ?? '').trim(); if (!s) return null; const m = s.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/); return m ? `${m[1]}-${m[2]}-${m[3] ?? '01'}` : null; };
const num = (v: any) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const months = (d: string) => { const [y, m] = d.split('-').map(Number); return y * 12 + m - 1; };

/** Total experience from the work history: overlapping jobs counted once. */
export function experienceMonths(jobs: { start_date: string | null; end_date: string | null }[], today = new Date()) {
  const now = today.getFullYear() * 12 + today.getMonth();
  const spans = jobs.filter((j) => j.start_date).map((j) => [months(j.start_date!), j.end_date ? months(j.end_date) : now] as [number, number]).filter(([a, b]) => b >= a).sort((a, b) => a[0] - b[0]);
  let total = 0, cur: [number, number] | null = null;
  for (const s of spans) {
    if (!cur || s[0] > cur[1] + 1) { if (cur) total += cur[1] - cur[0] + 1; cur = [...s]; }
    else cur[1] = Math.max(cur[1], s[1]);
  }
  if (cur) total += cur[1] - cur[0] + 1;
  return total;
}

const project = (p: any) => ({
  name: str(p?.name, 200) ?? undefined, client: str(p?.client, 200) ?? undefined, role: str(p?.role, 200) ?? undefined, duration: str(p?.duration, 100) ?? undefined,
  team_size: str(p?.team_size, 40) ?? undefined, domain: str(p?.domain, 120) ?? undefined,
  description: list(p?.description, 40), responsibilities: list(p?.responsibilities, 60), technologies: list(Array.isArray(p?.technologies) ? p.technologies : String(p?.technologies ?? '').split(','), 60), other: [],
});

export default async function profileEditRoutes(app: FastifyInstance) {
  // everything the editor shows, in one go
  app.get('/persons/:id/edit', async (req, reply) => {
    const id = Number((req.params as any).id);
    const p = await one('SELECT * FROM persons WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'Not found' });
    const jobsRaw = await q('SELECT * FROM employment_entries WHERE person_id = $1 ORDER BY end_date DESC NULLS FIRST, start_date DESC NULLS LAST', [id]);
    const resume = resumeProfileOf(p);
    const jobs = experienceWithDetails(jobsRaw, resume).map((j: any) => ({
      id: typeof j.id === 'number' ? j.id : null, employer: j.employer, title: j.title, location: j.location, employment_type: j.employment_type, work_mode: j.work_mode,
      start_date: j.start_date ? new Date(j.start_date).toISOString().slice(0, 7) : '', end_date: j.end_date ? new Date(j.end_date).toISOString().slice(0, 7) : '',
      lines: j.details?.lines ?? String(j.description ?? '').split('\n').filter(Boolean), technologies: j.details?.technologies ?? [], projects: j.details?.projects ?? [],
    }));
    const skills = await q('SELECT skill, months, source FROM person_skills WHERE person_id = $1 ORDER BY months DESC NULLS LAST, skill', [id]);
    const { resume_text, resume_profile, ...person } = p;
    return {
      person, jobs, skills,
      resume: {
        summary: resume?.summary ?? (p.summary ? [p.summary] : []), skills: resume?.skills ?? [], projects: resume?.projects ?? [],
        education: resume?.education?.length ? resume.education : (p.education ?? []).map((e: any) => e.text ?? String(e)),
        certifications: [...new Set([...(resume?.certifications ?? []), ...(p.certifications ?? [])])], sections: resume?.sections ?? [], edited: !!resume_profile?.edited,
      },
      has_resume_text: !!String(resume_text ?? '').trim(),
    };
  });

  // contact details, LinkedIn, current role, preferences, headline and About
  app.put('/persons/:id/basics', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body ?? {}) as any;
    const before = await one('SELECT linkedin_url, profile_headline, profile_about FROM persons WHERE id = $1', [id]);
    if (!before) return reply.code(404).send({ error: 'Not found' });
    const name = str(b.full_name, 120);
    if (!name) return reply.code(400).send({ error: 'The name cannot be empty' });
    const patch: Record<string, any> = {
      full_name: name, email: str(b.email, 200)?.toLowerCase() ?? null, phone: str(b.phone, 40), pan: str(b.pan, 20)?.toUpperCase() ?? null,
      alt_emails: list(b.alt_emails, 20).map((e) => e.toLowerCase()), alt_phones: list(b.alt_phones, 20),
      city: str(b.city, 80), state: str(b.state, 80), country: str(b.country, 80),
      current_org: str(b.current_org, 200), current_designation: str(b.current_designation, 200), current_start: date(b.current_start),
      total_exp_months: b.total_exp_years === '' || b.total_exp_years == null ? null : Math.round(Number(b.total_exp_years) * 12),
      employment_type: str(b.employment_type, 30), work_mode: str(b.work_mode, 30), status: b.status ?? undefined, availability: str(b.availability, 30) ?? 'unknown',
      notice_days: num(b.notice_days), expected_ctc: num(b.expected_ctc), source: str(b.source, 80), owner_id: num(b.owner_id),
      consent_status: b.consent_status ?? undefined, whatsapp_opt_in: b.whatsapp_opt_in === true, updated_at: new Date(),
    };
    if (patch.consent_status === 'given') patch.consent_at = new Date();
    // LinkedIn: a link typed here counts as confirmed
    const li = str(b.linkedin_url, 300);
    if (!li) { if (before.linkedin_url) Object.assign(patch, { linkedin_url: null, linkedin_status: null }); }
    else {
      const url = normaliseLinkedIn(li);
      if (!url) return reply.code(400).send({ error: 'The LinkedIn link should look like linkedin.com/in/name' });
      if (url !== before.linkedin_url) Object.assign(patch, { linkedin_url: url, linkedin_status: 'confirmed', linkedin_checked_at: new Date() });
    }
    // headline and About typed here are kept (not rewritten from the resume)
    const head = str(b.profile_headline, 300), about = str(b.profile_about, 5000);
    if (head !== (before.profile_headline ?? null) || about !== (before.profile_about ?? null)) Object.assign(patch, { profile_headline: head, profile_about: about, profile_source: 'edited' });
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete patch[k];
    const tags = Array.isArray(b.custom_tags) ? b.custom_tags : null;
    await update('persons', id, patch);
    if (tags) {
      const cur = ((await one('SELECT tags FROM persons WHERE id = $1', [id]))?.tags ?? []) as string[];
      await q('UPDATE persons SET tags = $2 WHERE id = $1', [id, [...cur.filter((t) => !t.startsWith('custom:')), ...tags.map((t: string) => `custom:${String(t).replace(/^custom:/, '').trim()}`).filter((t: string) => t !== 'custom:')]]);
    }
    await refreshTags(id);
    return { ok: true };
  });

  // skills: exactly this list (what is left out is removed)
  app.put('/persons/:id/skills', { preHandler: canEdit }, async (req) => {
    const id = Number((req.params as any).id);
    const rows = ((req.body as any)?.skills ?? []).map((s: any) => ({ skill: canonicalSkill(String(s.skill ?? '').trim()), months: Math.max(0, Math.round(Number(s.years ?? 0) * 12 || Number(s.months ?? 0))) }))
      .filter((s: any) => s.skill);
    const seen = new Set<string>();
    await q('DELETE FROM person_skills WHERE person_id = $1', [id]);
    for (const s of rows) {
      if (seen.has(s.skill.toLowerCase())) continue; seen.add(s.skill.toLowerCase());
      await q(`INSERT INTO person_skills (person_id, skill, months, source, confidence) VALUES ($1,$2,$3,'manual',1)`, [id, s.skill, s.months]);
    }
    await q('UPDATE persons SET primary_stack = $2, updated_at = now() WHERE id = $1', [id, rows.slice().sort((a: any, b: any) => b.months - a.months).slice(0, 5).map((s: any) => s.skill)]);
    await refreshTags(id);
    return { ok: true, skills: seen.size };
  });

  // the whole work history: roles, dates, responsibilities, environment, projects
  app.put('/persons/:id/employment', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body ?? {}) as any;
    const jobs = (b.jobs ?? []).map((j: any) => ({
      employer: str(j.employer, 200), title: str(j.title, 200), location: str(j.location, 120), employment_type: str(j.employment_type, 30), work_mode: str(j.work_mode, 30),
      start_date: date(j.start_date), end_date: j.current ? null : date(j.end_date),
      details: { lines: list(j.lines, 80), technologies: list(Array.isArray(j.technologies) ? j.technologies : String(j.technologies ?? '').split(','), 60), projects: (j.projects ?? []).map(project).filter((p: any) => p.name || p.client || p.description.length || p.responsibilities.length) },
    })).filter((j: any) => j.employer || j.title);
    for (const j of jobs) if (j.start_date && j.end_date && j.end_date < j.start_date) return reply.code(400).send({ error: `${j.title ?? j.employer}: the end date is before the start date` });
    await q('DELETE FROM employment_entries WHERE person_id = $1', [id]);
    for (const j of jobs) await q(`INSERT INTO employment_entries (person_id, employer, title, start_date, end_date, location, employment_type, work_mode, description, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, j.employer, j.title, j.start_date, j.end_date, j.location, j.employment_type, j.work_mode, j.details.lines.join('\n'), JSON.stringify(j.details)]);
    // current role and total experience follow the history (they can still be changed on the first tab)
    if (b.recalc !== false && jobs.length) {
      const cur = jobs.filter((j: any) => !j.end_date && j.start_date).sort((a: any, c: any) => c.start_date.localeCompare(a.start_date))[0]
        ?? jobs.filter((j: any) => j.start_date).sort((a: any, c: any) => (c.end_date ?? '').localeCompare(a.end_date ?? ''))[0];
      await q(`UPDATE persons SET current_org = $2, current_designation = $3, current_start = $4, total_exp_months = $5, updated_at = now() WHERE id = $1`,
        [id, cur?.employer ?? null, cur?.title ?? null, cur && !cur.end_date ? cur.start_date : null, experienceMonths(jobs) || null]);
    }
    await refreshTags(id);
    await refreshProfile(id);
    return { ok: true, jobs: jobs.length };
  });

  // resume sections: summary, technical skills by category, projects, education, certifications, other sections
  app.put('/persons/:id/resume-sections', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const p = await one('SELECT id, full_name, resume_text, resume_profile FROM persons WHERE id = $1', [id]);
    if (!p) return reply.code(404).send({ error: 'Not found' });
    const b = (req.body ?? {}) as any;
    const base = resumeProfileOf(p) ?? { ...structureResume('', p.full_name) };
    const next = {
      ...base, v: PROFILE_VERSION, edited: true, edited_at: new Date().toISOString(),
      summary: list(b.summary, 40),
      skills: (b.skills ?? []).map((g: any) => ({ category: str(g.category, 80) ?? undefined, items: list(Array.isArray(g.items) ? g.items : String(g.items ?? '').split(','), 80) })).filter((g: any) => g.items.length),
      projects: (b.projects ?? []).map(project).filter((x: any) => x.name || x.description.length || x.responsibilities.length),
      education: list(b.education, 30), certifications: list(b.certifications, 50),
      sections: (b.sections ?? []).map((s: any) => ({ title: str(s.title, 80) ?? 'Other', lines: list(s.lines, 60) })).filter((s: any) => s.lines.length),
    };
    await q(`UPDATE persons SET resume_profile = $2, certifications = $3, education = $4, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(next), next.certifications, JSON.stringify(next.education.map((t: string) => ({ text: t })))]);
    await refreshTags(id);
    return { ok: true };
  });
  // undo section edits: rebuild them from the imported resume
  app.post('/persons/:id/resume-sections/reset', { preHandler: canEdit }, async (req) => {
    const id = Number((req.params as any).id);
    await q(`UPDATE persons SET resume_profile = NULL WHERE id = $1`, [id]);
    await buildResumeProfile(id);
    return { ok: true };
  });
  // undo work-history edits: take responsibilities and projects from the resume again
  app.post('/persons/:id/employment/reset-details', { preHandler: canEdit }, async (req) => {
    const id = Number((req.params as any).id);
    await q(`UPDATE employment_entries SET details = NULL WHERE person_id = $1`, [id]);
    return { ok: true };
  });
}
