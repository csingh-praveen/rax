import { listOffers } from '../lib/offerLetter.js';
import { protectBeforeMasterUpdate } from '../lib/invoiceEdit.js';
import type { FastifyInstance } from 'fastify';
import { q, one, insert, update } from '../db/index.js';
import { listBlockedFiles, unblockFiles } from '../lib/personDelete.js';
import { roles, RECRUITING } from '../lib/auth.js';
import { parseJD } from '../lib/parser.js';
import { searchPersons } from '../lib/search.js';
import { ingestFile, stageFile, refreshTags, addToRequirement, describeDuplicates, importDuplicateAnyway } from '../lib/ingest.js';
import { processImportJob, jobCounts } from '../lib/bulk.js';
import { runImportJob, queueImport, syncDriveJob } from '../lib/importer.js';
import { buildTailoredResume, TEMPLATES as RESUME_TEMPLATES } from '../lib/resumegen.js';
import { readFile, mimeFromName } from '../lib/storage.js';
import { scoreMatch } from '../lib/match.js';
import { canonicalSkill } from '../lib/skills.js';
import { getSettings } from '../lib/settings.js';
import { createInterview, updateInterview, setInterviewResult, interviewHistory } from '../lib/interviews.js';
import { encrypt, mask } from '../lib/crypto.js';

const pick = (b: any, keys: string[]) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k] === '' ? null : b[k]]));
const REQ_FIELDS = ['client_id', 'contact_id', 'contract_id', 'title', 'jd_text', 'positions', 'must_skills', 'nice_skills', 'exp_min', 'exp_max', 'locations', 'work_mode', 'bill_rate', 'rate_unit', 'start_date', 'duration_months', 'priority', 'status', 'recruiter_id', 'work_shift', 'work_start', 'work_end', 'work_timezone', 'work_days', 'work_timing_notes'];
const PERSON_FIELDS = ['full_name', 'email', 'phone', 'pan', 'linkedin_url', 'country', 'state', 'city', 'headline', 'summary', 'current_org', 'current_designation', 'current_start', 'employment_type', 'work_mode', 'total_exp_months', 'primary_stack', 'practice', 'seniority', 'status', 'availability', 'notice_days', 'expected_ctc', 'source', 'owner_id', 'tags', 'certifications', 'consent_status', 'whatsapp_opt_in', 'needs_review'];
const HOURS_PER_MONTH = 168;
const canRecruit = roles(...RECRUITING);

/** Margin of pay vs bill, converting hourly <-> monthly at 168 h/month. */
export function marginPct(bill?: number | null, billUnit?: string | null, pay?: number | null, payUnit?: string | null) {
  if (!bill || !pay) return null;
  const toMonth = (v: number, u?: string | null) => (u === 'hour' ? v * HOURS_PER_MONTH : v);
  const b = toMonth(bill, billUnit), p = toMonth(pay, payUnit ?? billUnit);
  return Math.round(((b - p) / b) * 1000) / 10;
}

const normSkills = (arr: any) => (Array.isArray(arr) ? arr : String(arr ?? '').split(',')).map((s: string) => canonicalSkill(String(s))).filter(Boolean);

export default async function recruitingRoutes(app: FastifyInstance) {
  // ---------------- Requirements
  app.post('/requirements/parse-jd', async (req) => parseJD(String((req.body as any)?.jd_text ?? '')));

  app.get('/requirements', async (req) => {
    const { status, client_id } = req.query as any;
    const p: any[] = []; const w: string[] = [];
    if (status) { p.push(status); w.push(`r.status = $${p.length}`); }
    if (client_id) { p.push(Number(client_id)); w.push(`r.client_id = $${p.length}`); }
    return q(`SELECT r.*, c.name AS client, ct.name AS spoc, u.name AS recruiter,
      (SELECT count(*) FROM submissions s WHERE s.requirement_id = r.id) AS pipeline,
      (SELECT count(*) FROM submissions s WHERE s.requirement_id = r.id AND s.stage NOT IN ('sourced','screened','shortlisted','dropped')) AS submitted
      FROM requirements r JOIN clients c ON c.id = r.client_id LEFT JOIN contacts ct ON ct.id = r.contact_id LEFT JOIN users u ON u.id = r.recruiter_id
      ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY CASE r.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, r.id DESC`, p);
  });

  app.get('/requirements/:id', async (req, reply) => {
    const id = Number((req.params as any).id);
    const r = await one(`SELECT r.*, c.name AS client, ct.name AS spoc, ct.email AS spoc_email FROM requirements r JOIN clients c ON c.id = r.client_id LEFT JOIN contacts ct ON ct.id = r.contact_id WHERE r.id = $1`, [id]);
    if (!r) return reply.code(404).send({ error: 'Requirement not found' });
    const pipeline = await q(`SELECT s.*, p.full_name, p.headline, p.current_org, p.total_exp_months, p.city, p.work_mode, p.phone, p.email,
      (SELECT json_build_object('id', o.id, 'ref_no', o.ref_no, 'status', o.status) FROM offer_letters o WHERE o.submission_id = s.id ORDER BY o.issued_at DESC LIMIT 1) AS offer,
        (SELECT json_agg(i ORDER BY i.start_at) FROM interviews i WHERE i.submission_id = s.id) AS interviews,
        (SELECT pl.id FROM placements pl WHERE pl.submission_id = s.id LIMIT 1) AS placement_id,
        (SELECT k.name FROM placements pl JOIN contracts k ON k.id = pl.contract_id WHERE pl.submission_id = s.id LIMIT 1) AS contract_name
      FROM submissions s JOIN persons p ON p.id = s.person_id WHERE s.requirement_id = $1 ORDER BY s.match_score DESC NULLS LAST`, [id]);
    return { requirement: r, pipeline };
  });

  // LinkedIn / Google search strings for sourcing by hand. POST with edited inputs (or ai: true) to rebuild them.
  const searchStrings = async (req: any, reply: any) => {
    const id = Number(req.params.id);
    const r = await one('SELECT * FROM requirements WHERE id = $1', [id]);
    if (!r) return reply.code(404).send({ error: 'Requirement not found' });
    const { defaultInputs, buildStrings, aiInputs } = await import('../lib/searchStrings.js');
    const { llmEnabled } = await import('../lib/llm.js');
    const b = (req.body ?? {}) as any;
    let inputs = { ...defaultInputs(r), ...(b.inputs ?? {}) };
    if (b.ai) { try { inputs = await aiInputs(r, inputs); } catch (e: any) { return reply.code(400).send({ error: e.message }); } }
    return { inputs, strings: buildStrings(inputs), ai_enabled: llmEnabled() };
  };
  app.get('/requirements/:id/search-strings', searchStrings);
  app.post('/requirements/:id/search-strings', searchStrings);

  app.post('/requirements', { preHandler: roles('recruiter', 'account_manager') }, async (req) => {
    const b = req.body as any;
    const parsed = b.jd_text ? parseJD(b.jd_text) : null;
    return insert('requirements', {
      ...pick(b, REQ_FIELDS),
      title: b.title || parsed?.title || 'Untitled requirement',
      must_skills: b.must_skills?.length ? normSkills(b.must_skills) : parsed?.must_skills ?? [],
      nice_skills: b.nice_skills?.length ? normSkills(b.nice_skills) : parsed?.nice_skills ?? [],
      exp_min: b.exp_min ?? parsed?.exp_min, exp_max: b.exp_max ?? parsed?.exp_max,
      work_mode: b.work_mode ?? parsed?.work_mode ?? 'any',
      locations: b.locations ?? parsed?.locations ?? [],
      work_shift: b.work_shift || parsed?.work_shift || null, work_start: b.work_start || parsed?.work_start || null, work_end: b.work_end || parsed?.work_end || null,
      work_timezone: b.work_timezone || parsed?.work_timezone || null, work_days: b.work_days || parsed?.work_days || null, work_timing_notes: b.work_timing_notes || parsed?.work_timing_notes || null,
      recruiter_id: b.recruiter_id ?? req.user?.id,
    });
  });
  app.patch('/requirements/:id', { preHandler: roles('recruiter', 'account_manager') }, async (req) => {
    const b = pick(req.body, REQ_FIELDS);
    if (b.must_skills) b.must_skills = normSkills(b.must_skills);
    if (b.nice_skills) b.nice_skills = normSkills(b.nice_skills);
    for (const k of ['work_shift', 'work_start', 'work_end', 'work_timezone', 'work_days', 'work_timing_notes']) if (b[k] === '') b[k] = null;
    return update('requirements', Number((req.params as any).id), b);
  });

  /** Requirements can be put on hold or deleted while nobody is placed on them and no contract is attached. */
  const holdProblem = async (id: number) => {
    const r = await one(`SELECT r.*, (SELECT count(*) FROM placements pl WHERE pl.requirement_id = r.id) AS placed FROM requirements r WHERE r.id = $1`, [id]);
    if (!r) return { r: null, problem: 'Requirement not found' };
    if (r.status === 'filled') return { r, problem: 'This requirement is filled' };
    if (Number(r.placed) > 0) return { r, problem: `${r.placed} contractor${Number(r.placed) === 1 ? ' is' : 's are'} placed on this requirement` };
    if (r.contract_id) return { r, problem: 'A contract is assigned to this requirement' };
    return { r, problem: null };
  };
  app.post('/requirements/:id/hold', { preHandler: roles('recruiter', 'account_manager') }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const on = (req.body as any)?.on !== false;
    const { r, problem } = await holdProblem(id);
    if (!r) return reply.code(404).send({ error: problem });
    if (on) {
      if (problem) return reply.code(400).send({ error: `${problem}, so it cannot be put on hold` });
      if (r.status === 'on_hold') return r;
      return update('requirements', id, { status: 'on_hold', status_before_hold: r.status });
    }
    if (r.status !== 'on_hold') return r;
    const back = r.status_before_hold && !['on_hold', 'filled', 'cancelled'].includes(r.status_before_hold) ? r.status_before_hold : 'open';
    return update('requirements', id, { status: back, status_before_hold: null });
  });
  app.delete('/requirements/:id', { preHandler: roles('recruiter', 'account_manager') }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const { r, problem } = await holdProblem(id);
    if (!r) return reply.code(404).send({ error: problem });
    if (problem) return reply.code(400).send({ error: `${problem}, so it cannot be deleted` });
    const n = await one('SELECT count(*)::int AS subs, (SELECT count(*)::int FROM interviews i JOIN submissions s ON s.id = i.submission_id WHERE s.requirement_id = $1) AS interviews FROM submissions WHERE requirement_id = $1', [id]);
    // the pipeline and its interviews go with it; the candidates' profiles stay
    await q('DELETE FROM requirements WHERE id = $1', [id]);
    return { deleted: r.title, submissions: n?.subs ?? 0, interviews: n?.interviews ?? 0 };
  });

  // Suggested candidates: an automatic search of the whole database against the JD, best matches first
  app.get('/requirements/:id/suggestions', async (req, reply) => {
    const id = Number((req.params as any).id);
    const { offset, limit, include_pipeline, hide_active, min_score } = req.query as any;
    const r = await one('SELECT * FROM requirements WHERE id = $1', [id]);
    if (!r) return reply.code(404).send({ error: 'Requirement not found' });
    const { scoreRoles } = await import('../lib/roles.js');
    const role = scoreRoles({ titles: [r.title ?? ''], skills: (r.must_skills ?? []).map((sk: string) => ({ skill: sk, months: 12 })) })[0]?.role ?? null;
    const pipeline = new Map((await q('SELECT person_id, stage, id FROM submissions WHERE requirement_id = $1', [id])).map((x) => [x.person_id, x]));
    // skills in ANY mode so partial matches are still ranked; the match score (skills, experience, location, work mode) orders them
    const res: any = await searchPersons({ skills: r.must_skills ?? [], skillMode: r.must_skills?.length ? 'any' : undefined, requirementId: id, limit: 500, offset: 0,
      statuses: hide_active === 'true' ? ['candidate', 'bench', 'alumni'] : undefined } as any); // people on a live assignment can be hidden
    const floor = Number(min_score ?? 35);
    let rows = (res.results as any[])
      .filter((p) => p.quality !== 'junk')
      .map((p) => {
        const sub = pipeline.get(p.id);
        let score = p.match_score ?? 0;
        const reasons = [...(p.match_reasons ?? [])];
        if (role && (p.tech_roles ?? []).includes(role)) { score = Math.min(100, score + 5); reasons.unshift(`placed under ${role}`); }
        return { ...p, match_score: Math.round(score), match_reasons: reasons, in_pipeline: !!sub, pipeline_stage: sub?.stage ?? null, submission_id: sub?.id ?? null };
      })
      .filter((p) => p.match_score >= floor && (include_pipeline === 'true' || !p.in_pipeline))
      .sort((a, b) => b.match_score - a.match_score);
    const total = rows.length;
    rows = rows.slice(Number(offset ?? 0), Number(offset ?? 0) + Math.min(Number(limit ?? 25), 100));
    return { role, total, results: rows, in_pipeline: pipeline.size };
  });

  // ---------------- Search
  app.post('/search', async (req) => searchPersons(req.body as any));

  // ---------------- Talent / contractor database
  app.get('/persons', async (req) => {
    const { status, needs_review, text, name, limit, offset, archived, sort } = req.query as any;
    return searchPersons({ statuses: status ? String(status).split(',') : undefined, text, name, sort: ['relevance', 'experience', 'recent', 'name'].includes(sort) ? sort : undefined, limit: Number(limit ?? 50), offset: Number(offset ?? 0), includeDoNotEngage: true, archivedOnly: archived === 'true' })
      .then(async (r) => needs_review === 'true' ? { ...r, results: r.results.filter((x: any) => x.needs_review) } : r);
  });

  /** Quick name lookup for pickers: every word must be in the name (or email); starts-with matches first. */
  app.get('/persons/lookup', async (req) => {
    const words = String((req.query as any).q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
    if (!words.length) return [];
    const params: any[] = []; const where = words.map((w) => { params.push(`%${w}%`); return `(p.full_name ILIKE $${params.length} OR p.email ILIKE $${params.length} OR p.phone ILIKE $${params.length})`; });
    params.push(`${words[0]}%`);
    return q(`SELECT p.id, p.full_name, p.email, p.phone, p.status, p.current_designation, p.current_org, p.city,
        (SELECT json_agg(json_build_object('id', pl.id, 'client', c.name, 'client_id', pl.client_id, 'contract_id', pl.contract_id, 'role_title', pl.role_title, 'status', pl.status) ORDER BY pl.start_date DESC)
           FROM placements pl JOIN clients c ON c.id = pl.client_id WHERE pl.person_id = p.id AND pl.status <> 'ended') AS placements
      FROM persons p WHERE ${where.join(' AND ')} AND p.archived_at IS NULL AND p.status <> 'do_not_engage'
      ORDER BY (lower(p.full_name) LIKE lower($${params.length})) DESC, lower(p.full_name) LIMIT 15`, params);
  });

  app.get('/persons/:id', async (req, reply) => {
    const id = Number((req.params as any).id);
    const person = await one('SELECT * FROM persons WHERE id = $1', [id]);
    if (!person) return reply.code(404).send({ error: 'Not found' });
    const [skills, employment, documents, submissions, placements, resumes, bank] = await Promise.all([
      q('SELECT * FROM person_skills WHERE person_id = $1 ORDER BY months DESC, skill', [id]),
      q('SELECT * FROM employment_entries WHERE person_id = $1 ORDER BY start_date DESC NULLS LAST', [id]),
      q('SELECT id, filename, mime, doc_class, class_confidence, sensitive, source, source_path, status, error, created_at, (storage_path IS NOT NULL) AS has_file FROM documents WHERE person_id = $1 ORDER BY id DESC', [id]),
      q('SELECT s.*, r.title, c.name AS client FROM submissions s JOIN requirements r ON r.id = s.requirement_id JOIN clients c ON c.id = r.client_id WHERE s.person_id = $1 ORDER BY s.id DESC', [id]),
      q(`SELECT pl.*, c.name AS client, c.code AS client_code, k.name AS contract_name, k.po_number, k.start_date AS contract_start, k.end_date AS contract_end, k.billing_model,
          coalesce((SELECT json_agg(json_build_object('effective_from', rc.effective_from, 'old_bill_rate', rc.old_bill_rate, 'old_pay_rate', rc.old_pay_rate, 'new_bill_rate', rc.new_bill_rate,
            'new_pay_rate', rc.new_pay_rate, 'rate_unit', rc.new_rate_unit, 'changed_at', rc.changed_at) ORDER BY rc.effective_from DESC) FROM placement_rate_changes rc WHERE rc.placement_id = pl.id), '[]') AS rate_changes
        FROM placements pl JOIN clients c ON c.id = pl.client_id LEFT JOIN contracts k ON k.id = pl.contract_id WHERE pl.person_id = $1 ORDER BY pl.start_date DESC`, [id]),
      q('SELECT id, requirement_id, template, changes, created_at, approved_at FROM resume_versions WHERE person_id = $1 ORDER BY id DESC', [id]),
      one('SELECT account_name, account_last4, ifsc, bank_name FROM contractor_bank_accounts WHERE person_id = $1', [id]),
    ]);
    const canSeeFinance = ['admin', 'finance', 'hr_ops'].includes(req.user!.role);
    return {
      person: { ...person, pan: canSeeFinance ? person.pan : mask(person.pan) },
      skills, employment, submissions, placements, resumes,
      documents: documents.filter((d) => !d.sensitive || canSeeFinance),
      bank: canSeeFinance && bank ? { ...bank, account: `••••${bank.account_last4}` } : null,
      // offer letters, for the roles that issue or pay them
      offers: ['admin', 'recruiter', 'account_manager', 'hr_ops', 'finance'].includes(req.user!.role) ? await listOffers({ person_id: id }) : null,
    };
  });

  app.post('/persons', { preHandler: canRecruit }, async (req) => {
    const p = await insert('persons', { ...pick(req.body, PERSON_FIELDS), owner_id: req.user!.id, quality: 'verified', quality_source: 'manual' });
    await refreshTags(p.id); return p;
  });
  app.patch('/persons/:id', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id);
    const b = req.body as any;
    const patch: any = { ...pick(b, PERSON_FIELDS), updated_at: new Date() };
    if (b.work_mode_verified) patch.work_mode_verified_at = new Date();
    if (b.consent_status === 'given') patch.consent_at = new Date();
    if ('full_name' in patch) await protectBeforeMasterUpdate('person', id, { full_name: patch.full_name }); // issued invoices keep the name they were sent with
    const p = await update('persons', id, patch);
    if (Array.isArray(b.skills)) {
      for (const s of b.skills) await q(`INSERT INTO person_skills (person_id, skill, months, source, confidence) VALUES ($1,$2,$3,'manual',1)
        ON CONFLICT (person_id, skill) DO UPDATE SET months = EXCLUDED.months, source = 'manual', confidence = 1`, [id, canonicalSkill(s.skill), Number(s.months ?? 0)]);
    }
    await refreshTags(id);
    return p;
  });
  app.post('/persons/:id/approve-review', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id);
    await update('persons', id, { needs_review: false });
    await q(`UPDATE documents SET status = 'processed', error = NULL WHERE person_id = $1 AND status = 'review'`, [id]);
    await refreshTags(id); return { ok: true };
  });
  app.post('/persons/:id/merge-into/:target', { preHandler: canRecruit }, async (req) => mergePersons(Number((req.params as any).id), Number((req.params as any).target), req.user?.id));
  // Likely duplicate people: same phone or email, or same name with the same city or employer
  app.get('/persons/duplicates', async () => {
    const groups = await q(`
      WITH pairs AS (
        SELECT a.id AS a, b.id AS b, 'same phone' AS reason FROM persons a JOIN persons b ON b.id > a.id AND a.phone IS NOT NULL AND right(a.phone, 10) = right(b.phone, 10)
        UNION SELECT a.id, b.id, 'same email' FROM persons a JOIN persons b ON b.id > a.id AND a.email IS NOT NULL AND lower(a.email) = lower(b.email)
        UNION SELECT a.id, b.id, 'same name and city' FROM persons a JOIN persons b ON b.id > a.id AND lower(a.full_name) = lower(b.full_name) AND lower(coalesce(a.city,'')) = lower(coalesce(b.city,''))
        UNION SELECT a.id, b.id, 'same name and employer' FROM persons a JOIN persons b ON b.id > a.id AND lower(a.full_name) = lower(b.full_name) AND a.current_org IS NOT NULL AND lower(a.current_org) = lower(b.current_org)
        UNION SELECT a.id, b.id, 'similar name, same city and employer' FROM persons a JOIN persons b ON b.id > a.id AND a.full_name % b.full_name AND similarity(a.full_name, b.full_name) > 0.6
          AND lower(coalesce(a.city,'-')) = lower(coalesce(b.city,'--')) AND lower(coalesce(a.current_org,'-')) = lower(coalesce(b.current_org,'--'))
      )
      SELECT pr.a, pr.b, string_agg(DISTINCT pr.reason, ', ') AS reasons FROM pairs pr GROUP BY pr.a, pr.b ORDER BY pr.a LIMIT 500`);
    const ids = [...new Set(groups.flatMap((g) => [g.a, g.b]))];
    const people = ids.length ? await q(`SELECT p.id, p.full_name, p.email, p.phone, p.city, p.current_org, p.current_designation, p.total_exp_months, p.resume_date, p.status, p.updated_at,
      (SELECT count(*)::int FROM documents d WHERE d.person_id = p.id) AS documents FROM persons p WHERE p.id = ANY($1)`, [ids]) : [];
    const byId = new Map(people.map((p) => [p.id, p]));
    return groups.map((g) => ({ reasons: g.reasons, a: byId.get(g.a), b: byId.get(g.b) }));
  });
  // DPDP erasure: removes the person, their documents and derived data
  app.delete('/persons/:id', { preHandler: roles() }, async (req) => {
    const id = Number((req.params as any).id);
    const active = await one(`SELECT 1 FROM placements WHERE person_id = $1 AND status <> 'ended'`, [id]);
    if (active) return { ok: false, error: 'Person has an active placement; end it first' };
    await q('DELETE FROM documents WHERE person_id = $1', [id]);
    await q('DELETE FROM persons WHERE id = $1', [id]);
    return { ok: true };
  });
  app.put('/persons/:id/bank', { preHandler: roles('finance', 'hr_ops') }, async (req) => {
    const id = Number((req.params as any).id); const b = req.body as any;
    const acct = String(b.account_number ?? '').replace(/\s/g, '');
    if (!/^\d{6,20}$/.test(acct) || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(b.ifsc ?? '').toUpperCase())) return { ok: false, error: 'Check the account number and IFSC' };
    await q(`INSERT INTO contractor_bank_accounts (person_id, account_name, account_number_enc, account_last4, ifsc, bank_name) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (person_id) DO UPDATE SET account_name = $2, account_number_enc = $3, account_last4 = $4, ifsc = $5, bank_name = $6, updated_at = now()`,
      [id, b.account_name, encrypt(acct), acct.slice(-4), String(b.ifsc).toUpperCase(), b.bank_name ?? null]);
    return { ok: true };
  });

  // ---------------- Documents: manual upload (single or bulk) + review queue
  app.post('/uploads/resumes', { preHandler: canRecruit }, async (req) => {
    const fields: Record<string, string> = {};
    const files: { buf: Buffer; name: string; mime: string }[] = [];
    for await (const part of req.parts()) {
      if (part.type === 'file') files.push({ buf: await part.toBuffer(), name: part.filename, mime: part.mimetype });
      else fields[part.fieldname] = String(part.value);
    }
    // ZIP archives are expanded server-side
    const expanded: typeof files = [];
    for (const f of files) {
      if (/\.zip$/i.test(f.name)) {
        const { default: JSZip } = await import('jszip');
        const zip = await JSZip.loadAsync(f.buf);
        for (const entry of Object.values(zip.files)) if (!entry.dir && !entry.name.startsWith('__MACOSX')) expanded.push({ buf: await entry.async('nodebuffer'), name: entry.name.split('/').pop()!, mime: '' });
      } else expanded.push(f);
    }
    const allowBlocked = fields.allow_blocked === 'true' && req.user!.role === 'admin';
    const job = await insert('import_jobs', { kind: 'upload', status: 'running', created_by: req.user!.id, options: { sourceLabel: fields.source, ...(allowBlocked ? { allowBlocked: true } : {}) } });
    const results = [];
    for (const f of expanded) {
      results.push({ filename: f.name, ...(await ingestFile(f.buf, f.name, {
        source: 'upload', importJobId: job.id, ownerId: Number(fields.owner_id || req.user!.id), sourceLabel: fields.source || 'upload',
        requirementId: fields.requirement_id ? Number(fields.requirement_id) : undefined,
        personId: fields.person_id ? Number(fields.person_id) : undefined,
        sendConsent: fields.send_consent === 'true', useAi: fields.use_ai === 'true' ? true : undefined, allowBlocked,
      }, f.mime)) });
    }
    const counts = { found: results.length, processed: results.filter((r) => r.status === 'processed').length, review: results.filter((r) => r.status === 'review').length,
      duplicate: results.filter((r) => r.status === 'duplicate').length, failed: results.filter((r) => r.status === 'failed').length, created: results.filter((r) => r.created).length };
    await update('import_jobs', job.id, { status: 'done', counts, finished_at: new Date() });
    const dups = await describeDuplicates(results.filter((r) => r.status === 'duplicate').map((r) => r.documentId));
    return { importJobId: job.id, counts, results: results.map((r) => (dups.has(r.documentId) ? { ...r, duplicate: dups.get(r.documentId) } : r)) };
  });

  // ---------------- Bulk folder upload: create a session, send files in chunks, parse in the background
  app.post('/imports/upload-session', { preHandler: canRecruit }, async (req) => {
    const b = req.body as any;
    return insert('import_jobs', { kind: 'upload', status: 'uploading', folder_ref: b.folder_name ?? null, created_by: req.user!.id,
      options: { sourceLabel: b.source || 'bulk_upload', sendConsent: b.send_consent === true, ownerId: b.owner_id ? Number(b.owner_id) : req.user!.id,
        requirementId: b.requirement_id ? Number(b.requirement_id) : null, totalFiles: Number(b.total_files ?? 0), uploadComplete: false, useAi: b.use_ai === true,
        ...(b.allow_blocked === true && req.user!.role === 'admin' ? { allowBlocked: true } : {}) } });
  });
  // multipart: a 'meta' field (JSON array of {path, lastModified} in file order) followed by the files
  app.post('/imports/:id/files', { preHandler: canRecruit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const job = await one('SELECT * FROM import_jobs WHERE id = $1', [id]);
    if (!job || !['uploading', 'running'].includes(job.status)) return reply.code(400).send({ error: 'This import is not accepting files' });
    let meta: { path?: string; lastModified?: number }[] = [];
    const results: any[] = [];
    let i = 0;
    for await (const part of req.parts()) {
      if (part.type === 'field') { if (part.fieldname === 'meta') meta = JSON.parse(String(part.value)); continue; }
      const m = meta[i++] ?? {};
      const rel = String(m.path ?? part.filename).replace(/^\/+/, '');
      const folder = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      const name = rel.split('/').pop() || part.filename;
      try {
        const buf = await part.toBuffer();
        const when = m.lastModified ? new Date(m.lastModified) : undefined;
        const clean = (x: string) => x.replace(/[\u0000-\u001f]/g, '').slice(-250);
        if (/\.zip$/i.test(name)) { // a zip inside the folder: its files join the import, tagged with the zip's name
          const { default: JSZip } = await import('jszip');
          const zip = await JSZip.loadAsync(buf);
          for (const entry of Object.values(zip.files)) {
            if (entry.dir || entry.name.startsWith('__MACOSX') || /(^|\/)\./.test(entry.name)) continue;
            const inner = entry.name.split('/');
            const st = await stageFile(await entry.async('nodebuffer'), clean(inner.pop()!), { source: 'upload', importJobId: id, sourcePath: clean([folder, name.replace(/\.zip$/i, ''), ...inner].filter(Boolean).join('/')), sourceRef: clean(`${rel}/${entry.name}`) }, undefined, when);
            results.push({ path: `${rel}/${entry.name}`, ...st });
          }
        } else {
          const st = await stageFile(buf, clean(name), { source: 'upload', importJobId: id, sourcePath: clean(folder), sourceRef: clean(rel) }, part.mimetype, when);
          results.push({ path: rel, ...st });
        }
      } catch (e: any) {
        results.push({ path: rel, status: 'failed', error: e?.code === 'FST_REQ_FILE_TOO_LARGE' ? 'File is larger than 60 MB' : String(e?.message ?? e) });
        if (e?.code === 'FST_REQ_FILE_TOO_LARGE') continue;
        throw e;
      }
    }
    setImmediate(() => processImportJob(id));
    return { staged: results.filter((r) => r.status === 'pending').length, duplicates: results.filter((r) => r.status === 'duplicate').length, failed: results.filter((r) => r.status === 'failed') };
  });
  app.post('/imports/:id/complete', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id);
    const job = await one('SELECT * FROM import_jobs WHERE id = $1', [id]);
    await update('import_jobs', id, { status: job?.status === 'uploading' ? 'running' : job?.status, options: { ...(job?.options ?? {}), uploadComplete: true } });
    setImmediate(() => processImportJob(id));
    return { ok: true };
  });
  app.get('/imports/:id', async (req) => {
    const id = Number((req.params as any).id);
    const job = await one('SELECT * FROM import_jobs WHERE id = $1', [id]);
    return { ...job, counts: await jobCounts(id) };
  });
  app.post('/imports/:id/cancel', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id);
    await q(`UPDATE documents SET status = 'failed', error = 'Import cancelled' WHERE import_job_id = $1 AND status = 'pending'`, [id]);
    return update('import_jobs', id, { status: 'cancelled', finished_at: new Date(), counts: await jobCounts(id) });
  });
  app.post('/imports/:id/retry-failed', { preHandler: canRecruit }, async (req) => {
    const id = Number((req.params as any).id);
    const r = await q(`UPDATE documents SET status = 'pending', error = NULL WHERE import_job_id = $1 AND status = 'failed' AND storage_path <> '' RETURNING id`, [id]);
    await update('import_jobs', id, { status: 'running' });
    setImmediate(() => processImportJob(id));
    return { retried: r.length };
  });
  // Re-run extraction on every resume in an import (after parser or taxonomy improvements). Merges into the same people.
  app.post('/imports/:id/reprocess', { preHandler: roles() }, async (req) => {
    const id = Number((req.params as any).id);
    const r = await q(`UPDATE documents SET status = 'pending', text_hash = NULL WHERE import_job_id = $1 AND status IN ('processed','review') AND doc_class = 'resume' RETURNING id`, [id]);
    await update('import_jobs', id, { status: 'running' });
    setImmediate(() => processImportJob(id));
    return { reprocessing: r.length };
  });

  app.get('/documents', async (req) => {
    const { status, import_job_id } = req.query as any;
    const p: any[] = []; const w: string[] = [];
    if (status) { p.push(status); w.push(`d.status = $${p.length}`); }
    if (import_job_id) { p.push(Number(import_job_id)); w.push(`d.import_job_id = $${p.length}`); }
    const rows = await q(`SELECT d.id, d.filename, d.doc_class, d.class_confidence, d.sensitive, d.source, d.source_path, d.status, d.outcome, d.error, d.created_at, d.person_id, d.import_job_id,
        p.full_name, p.extraction_confidence, d.extracted->'possible_duplicate_of' AS possible_duplicate_of, d.extracted->'missing' AS missing
      FROM documents d LEFT JOIN persons p ON p.id = d.person_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY d.id DESC LIMIT 500`, p);
    const dups = await describeDuplicates(rows.filter((r) => r.status === 'duplicate').map((r) => r.id));
    return rows.map((r) => (dups.has(r.id) ? { ...r, duplicate: dups.get(r.id) } : r));
  });
  /** A file skipped as a duplicate: import it as a new profile, or merge it into a chosen one. */
  app.post('/documents/:id/import-anyway', { preHandler: canRecruit }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    if (!['new', 'merge'].includes(b.mode)) return reply.code(400).send({ error: 'Choose to import as a new profile or merge' });
    try { return await importDuplicateAnyway(Number((req.params as any).id), b.mode, b.person_id ? Number(b.person_id) : undefined, req.user!.id); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/documents/:id/file', async (req, reply) => {
    const d = await one('SELECT * FROM documents WHERE id = $1', [Number((req.params as any).id)]);
    if (!d || !d.storage_path) return reply.code(404).send({ error: 'Not found' });
    if (d.sensitive && !['admin', 'finance', 'hr_ops'].includes(req.user!.role)) return reply.code(403).send({ error: 'Restricted document' });
    // ?download=1 saves the original file as uploaded; otherwise the browser shows it where it can
    const how = (req.query as any)?.download ? 'attachment' : 'inline';
    const name = String(d.filename ?? `document-${d.id}`).replace(/[\r\n"]/g, '');
    const ascii = name.replace(/[^\x20-\x7e]/g, '_');
    reply.header('content-type', d.mime ?? mimeFromName(name)).header('content-disposition', `${how}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    return reply.send(await readFile(d.storage_path));
  });

  // ---------------- Imports (Google Drive / server folder)
  app.get('/imports', async () => q(`SELECT j.*, u.name AS created_by_name,
      (SELECT count(*)::int FROM documents d WHERE d.import_job_id = j.id AND d.outcome = 'blocked' AND EXISTS (SELECT 1 FROM blocked_files b WHERE b.sha256 = d.sha256)) AS blocked_files
    FROM import_jobs j LEFT JOIN users u ON u.id = j.created_by ORDER BY j.id DESC LIMIT 100`));
  app.post('/imports', { preHandler: canRecruit }, async (req) => {
    const b = req.body as any;
    if (!['drive', 'local'].includes(b.kind)) return { error: 'kind must be drive or local' };
    const job = await insert('import_jobs', { kind: b.kind, folder_ref: b.folder_ref, created_by: req.user!.id, options: { sendConsent: b.send_consent === true, useAi: b.use_ai === true, sourceLabel: b.source ?? (b.kind === 'drive' ? 'google_drive' : 'folder_import'), ...(b.allow_blocked === true && req.user!.role === 'admin' ? { allowBlocked: true } : {}) } });
    // run in the background; progress is visible via GET /imports
    void queueImport(job.id);
    return job;
  });
  app.post('/imports/:id/rerun', { preHandler: canRecruit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body ?? {}) as any;
    if (b.allow_blocked === true) {
      if (req.user!.role !== 'admin') return reply.code(403).send({ error: 'Only an admin can import files that were blocked when their profiles were deleted' });
      await q(`UPDATE import_jobs SET options = options || '{"allowBlocked": true}'::jsonb WHERE id = $1`, [id]);
    }
    void queueImport(id); return { ok: true };
  });

  // ---------------- Files blocked when their profiles were deleted ("don't import again"), and the admin override
  app.get('/blocked-files', { preHandler: roles() }, async () => listBlockedFiles());
  app.post('/blocked-files/unblock', { preHandler: roles() }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    if (b.all === true) return unblockFiles('all', req.user!.id);
    const shas = (Array.isArray(b.sha256) ? b.sha256 : [b.sha256]).filter((x: any) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x));
    if (!shas.length) return reply.code(400).send({ error: 'Choose the files to allow again' });
    return unblockFiles(shas, req.user!.id);
  });
  /** From an import result that was skipped because of the block. */
  app.post('/documents/:id/unblock', { preHandler: roles() }, async (req, reply) => {
    const d = await one(`SELECT sha256 FROM documents WHERE id = $1 AND outcome = 'blocked'`, [Number((req.params as any).id)]);
    if (!d?.sha256) return reply.code(404).send({ error: 'This file was not blocked' });
    return unblockFiles([d.sha256], req.user!.id);
  });
  app.post('/imports/:id/sync', { preHandler: canRecruit }, async (req) => { await syncDriveJob(Number((req.params as any).id)); return one('SELECT * FROM import_jobs WHERE id = $1', [Number((req.params as any).id)]); });

  // ---------------- Submissions (pipeline / shortlist)
  app.post('/submissions', { preHandler: canRecruit }, async (req) => {
    const b = req.body as any;
    await addToRequirement(Number(b.requirement_id), Number(b.person_id), req.user!.id);
    const sub = await one('SELECT * FROM submissions WHERE requirement_id = $1 AND person_id = $2', [b.requirement_id, b.person_id]);
    if (b.stage || b.offered_pay || b.bill_rate) return patchSubmission(sub!.id, b, req.user!);
    return sub;
  });
  app.patch('/submissions/:id', { preHandler: canRecruit }, async (req, reply) => {
    const out = await patchSubmission(Number((req.params as any).id), req.body as any, req.user!);
    if ((out as any)?.error) return reply.code(400).send(out);
    return out;
  });
  app.get('/submissions/:id', async (req, reply) => {
    const s = await one(`SELECT s.*, p.full_name FROM submissions s JOIN persons p ON p.id = s.person_id WHERE s.id = $1`, [Number((req.params as any).id)]);
    if (!s) return reply.code(404).send({ error: 'Submission not found' });
    const requirement = await one('SELECT * FROM requirements WHERE id = $1', [s.requirement_id]);
    const contacts = await q('SELECT * FROM contacts WHERE client_id = $1 ORDER BY name', [requirement!.client_id]);
    return { submission: s, requirement, contacts };
  });
  app.post('/submissions/:id/approve-margin', { preHandler: roles('account_manager') }, async (req) => update('submissions', Number((req.params as any).id), { margin_approved_by: req.user!.id }));
  app.post('/submissions/:id/rescore', async (req) => {
    const s = await one('SELECT * FROM submissions WHERE id = $1', [Number((req.params as any).id)]);
    const r = await one('SELECT * FROM requirements WHERE id = $1', [s!.requirement_id]);
    const m = await scoreMatch(r, s!.person_id);
    return update('submissions', s!.id, { match_score: m.score, match_reasons: m.reasons });
  });

  // ---------------- JD-aligned resume generation
  app.get('/resume-templates', async () => RESUME_TEMPLATES);
  app.post('/resumes/generate', { preHandler: canRecruit }, async (req) => {
    const b = req.body as any;
    let personId = Number(b.person_id);
    if (b.document_id) { const d = await one('SELECT person_id FROM documents WHERE id = $1', [Number(b.document_id)]); personId = d?.person_id ?? personId; }
    const contact = b.contact ?? { phone: true, email: true, linkedin: true };
    const out = await buildTailoredResume(personId, b.requirement_id ? Number(b.requirement_id) : null, b.template ?? 'standard', b.use_ai === true, contact);
    if (b.submission_id) await update('submissions', Number(b.submission_id), { resume_version_id: out.version.id });
    return { id: out.version.id, content: out.content, changes: out.changes, filename: out.filename, generic_projects: out.generic_projects };
  });
  // Export the detailed, JD-aligned Word resumes of chosen (by default: shortlisted) candidates of a requirement
  app.post('/requirements/:id/export-resumes', { preHandler: canRecruit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body ?? {}) as any;
    const r = await one('SELECT id FROM requirements WHERE id = $1', [id]);
    if (!r) return reply.code(404).send({ error: 'Requirement not found' });
    const subs = b.submission_ids?.length
      ? await q('SELECT id, person_id FROM submissions WHERE requirement_id = $1 AND id = ANY($2::int[]) ORDER BY match_score DESC NULLS LAST', [id, b.submission_ids.map(Number)])
      : await q('SELECT id, person_id FROM submissions WHERE requirement_id = $1 AND stage = ANY($2::text[]) ORDER BY match_score DESC NULLS LAST', [id, b.stages ?? ['shortlisted']]);
    if (!subs.length) return reply.code(400).send({ error: 'No shortlisted candidates to export. Shortlist candidates first, or pick them in the list.' });
    if (subs.length > 200) return reply.code(400).send({ error: 'Export at most 200 resumes at a time.' });
    const { exportResumes } = await import('../lib/resumegen.js');
    const out = await exportResumes(id, subs.map((s) => s.person_id), {
      template: b.template ?? 'standard', useAi: b.use_ai === true, combine: b.combine === true,
      contact: { phone: !!b.contact?.phone, email: !!b.contact?.email, linkedin: !!b.contact?.linkedin },
    }, new Map(subs.map((s) => [s.person_id, s.id])));
    const ex = await insert('resume_exports', { requirement_id: id, file_path: out.path, filename: out.filename, created_by: req.user!.id,
      options: { template: b.template ?? 'standard', contact: b.contact ?? {}, use_ai: b.use_ai === true, combine: b.combine === true, count: out.items.length } });
    return { id: ex.id, filename: out.filename, items: out.items.map((i) => ({ ...i, changes: i.changes.filter((c: any) => ['generic project', 'projects', 'ai'].includes(c.section)) })) };
  });
  // ---------------- the company Word template used for exported resumes
  app.get('/resume-template', async () => {
    const row = (await q(`SELECT value FROM settings WHERE key = 'resume_template'`))[0]?.value;
    return row?.storage_path ? { custom: true, filename: row.filename, uploaded_at: row.uploaded_at } : { custom: false, filename: 'Vermis resume template (built in)' };
  });
  app.get('/resume-template/file', async (req, reply) => {
    const { resumeTemplateBuffer } = await import('../lib/resumeDocx.js');
    const t = await resumeTemplateBuffer();
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').header('content-disposition', `attachment; filename="${t.name}"`);
    return reply.send(t.buf);
  });
  app.get('/resume-template/sample', async (req, reply) => {
    const { sampleResume } = await import('../lib/resumegen.js');
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').header('content-disposition', 'attachment; filename="Sample resume.docx"');
    return reply.send(await sampleResume());
  });
  app.post('/resume-template', { preHandler: roles('admin', 'recruiter', 'account_manager') }, async (req, reply) => {
    let filename = '', buf: Buffer | null = null;
    for await (const part of req.parts()) if (part.type === 'file') { filename = part.filename; buf = await part.toBuffer(); }
    if (!buf || !/\.docx$/i.test(filename)) return reply.code(400).send({ error: 'Choose a Word (.docx) file' });
    const JSZip = (await import('jszip')).default;
    try {
      const z = await JSZip.loadAsync(buf);
      const d = await z.file('word/document.xml')?.async('string');
      if (!d || !d.includes('<w:body>')) throw new Error('bad');
    } catch { return reply.code(400).send({ error: 'That file is not a Word .docx document' }); }
    const { saveFile } = await import('../lib/storage.js');
    const storage_path = await saveFile('templates', filename, buf);
    const value = { storage_path, filename, uploaded_at: new Date().toISOString(), uploaded_by: req.user?.id };
    await q(`INSERT INTO settings (key, value) VALUES ('resume_template', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(value)]);
    return { custom: true, filename };
  });
  app.delete('/resume-template', { preHandler: roles('admin', 'recruiter', 'account_manager') }, async () => {
    await q(`DELETE FROM settings WHERE key = 'resume_template'`);
    return { custom: false };
  });
  app.get('/resume-exports/:id/file', async (req, reply) => {
    const ex = await one('SELECT * FROM resume_exports WHERE id = $1', [Number((req.params as any).id)]);
    if (!ex) return reply.code(404).send({ error: 'Not found' });
    const type = ex.filename.endsWith('.zip') ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    reply.header('content-type', type).header('content-disposition', `attachment; filename="${ex.filename}"`);
    return reply.send(await readFile(ex.file_path));
  });
  app.post('/resumes/:id/approve', { preHandler: canRecruit }, async (req) => update('resume_versions', Number((req.params as any).id), { approved_by: req.user!.id, approved_at: new Date() }));
  app.get('/resumes/:id/file', async (req, reply) => {
    const v = await one('SELECT rv.*, p.full_name FROM resume_versions rv JOIN persons p ON p.id = rv.person_id WHERE rv.id = $1', [Number((req.params as any).id)]);
    if (!v) return reply.code(404).send({ error: 'Not found' });
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .header('content-disposition', `attachment; filename="${v.file_path.split('/').pop()!.replace(/^\d+-\w+-/, '')}"`);
    return reply.send(await readFile(v.file_path));
  });

  // ---------------- Interviews
  app.get('/interviews', async (req) => {
    const { from, to } = req.query as any;
    return q(`SELECT i.*, p.full_name, p.phone, r.title, c.name AS client, s.requirement_id, s.person_id, s.stage AS submission_stage, ou.name AS outcome_by_name FROM interviews i
      LEFT JOIN users ou ON ou.id = i.outcome_by
      JOIN submissions s ON s.id = i.submission_id JOIN persons p ON p.id = s.person_id JOIN requirements r ON r.id = s.requirement_id JOIN clients c ON c.id = r.client_id
      WHERE i.start_at >= coalesce($1::timestamptz, now() - interval '30 days') AND i.start_at <= coalesce($2::timestamptz, now() + interval '60 days') ORDER BY i.start_at`, [from ?? null, to ?? null]);
  });
  app.post('/interviews', { preHandler: roles('recruiter', 'account_manager') }, async (req) => {
    const b = req.body as any;
    const start = new Date(b.start_at);
    const end = b.end_at ? new Date(b.end_at) : new Date(start.getTime() + Number(b.duration_minutes ?? 60) * 60e3);
    return createInterview({ submission_id: b.submission_id, round: b.round ?? 'L1', panel: b.panel, start_at: start, end_at: end, timezone: b.timezone ?? 'Asia/Kolkata', mode: b.mode ?? 'video', link: b.link, location: b.location, reminder_channels: b.reminder_channels ?? ['whatsapp', 'sms', 'email'] });
  });
  app.patch('/interviews/:id', { preHandler: roles('recruiter', 'account_manager') }, async (req, reply) => {
    try { return await updateInterview(Number((req.params as any).id), req.body as any, new Date(), req.user?.id); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  /** Record the result of an interview or correct its status: { status, outcome, rating, feedback, stage } */
  app.post('/interviews/:id/result', { preHandler: roles('recruiter', 'account_manager') }, async (req, reply) => {
    try { return await setInterviewResult(Number((req.params as any).id), (req.body ?? {}) as any, req.user?.id); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.get('/interviews/:id/history', async (req) => interviewHistory(Number((req.params as any).id)));
}

export async function patchSubmission(id: number, b: any, user: { id: number; role: string }) {
  const s = await one(`SELECT s.*, r.bill_rate AS requirement_bill_rate, r.rate_unit FROM submissions s JOIN requirements r ON r.id = s.requirement_id WHERE s.id = $1`, [id]);
  if (!s) return { error: 'Submission not found' };
  const settings = await getSettings();
  const patch: any = pick(b, ['stage', 'expected_ctc', 'offered_pay', 'pay_unit', 'notice_days', 'available_from', 'notes', 'resume_version_id', 'bill_rate']);
  // the rate bid to the client for this candidate; the requirement's rate when not set (or set back to it)
  if ('bill_rate' in patch) {
    const v = patch.bill_rate === '' || patch.bill_rate == null ? null : Number(patch.bill_rate);
    if (v !== null && (!Number.isFinite(v) || v <= 0)) return { error: 'The bill rate must be more than 0' };
    patch.bill_rate = v !== null && s.requirement_bill_rate != null && v === Number(s.requirement_bill_rate) ? null : v;
  }
  const billRate = 'bill_rate' in patch ? patch.bill_rate ?? s.requirement_bill_rate : s.bill_rate ?? s.requirement_bill_rate;
  const pay = patch.offered_pay ?? s.offered_pay, unit = patch.pay_unit ?? s.pay_unit ?? s.rate_unit;
  const margin = marginPct(billRate, s.rate_unit, pay, unit);
  if (margin !== null) patch.margin_pct = margin;
  // Guardrail: an offer below the minimum margin needs an account manager's approval
  if (patch.stage === 'offered' && margin !== null && margin < settings.min_margin_pct && !s.margin_approved_by && !['admin', 'account_manager'].includes(user.role)) {
    return { error: `Margin ${margin}% is below the ${settings.min_margin_pct}% minimum. Ask an account manager to approve it first.` };
  }
  if (patch.stage === 'submitted' && !s.submitted_at) {
    patch.submitted_at = new Date();
    await q(`UPDATE requirements SET first_submission_at = coalesce(first_submission_at, now()), status = CASE WHEN status IN ('open','sourcing') THEN 'submitted' ELSE status END WHERE id = $1`, [s.requirement_id]);
  }
  if (patch.stage && ['sourced', 'screened', 'shortlisted'].includes(patch.stage)) await q(`UPDATE requirements SET status = 'sourcing' WHERE id = $1 AND status = 'open'`, [s.requirement_id]);
  const out = await update('submissions', id, patch);
  return { ...out, margin_warning: margin !== null && margin < settings.min_margin_pct ? `Margin ${margin}% is below the ${settings.min_margin_pct}% target` : null };
}

/** Merge person `fromId` into `toId` (kept for the API; the dedupe engine does the work). */
export async function mergePersons(fromId: number, toId: number, userId?: number) {
  if (fromId === toId) return { ok: false, error: 'Same person' };
  const { mergeCluster } = await import('../lib/dedupe.js');
  try { return await mergeCluster(toId, [fromId], { userId }); } catch (e: any) { return { ok: false, error: e.message }; }
}
