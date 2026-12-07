import { q, one, insert, update, pool } from '../db/index.js';
import { extractTextFrom } from './extract.js';
import { classifyDocument, parseResume, SENSITIVE_CLASSES, type ParsedResume } from './parser.js';
import { saveFile, sha256, mimeFromName, encryptStoredFile } from './storage.js';
import { enqueue } from './jobs.js';

export interface IngestOptions {
  source: 'upload' | 'drive' | 'local' | 'email';
  sourceRef?: string;        // Drive file id, message id, local path
  sourcePath?: string;       // folder path hint (e.g. Clients/Acme/2024)
  importJobId?: number;
  ownerId?: number;
  sourceLabel?: string;      // referral, job board, walk-in, vendor partner...
  requirementId?: number;    // add straight to this requirement's pipeline
  personId?: number;         // attach to a known person
  sendConsent?: boolean;     // default true for new people
  autoApproveAt?: number;    // confidence threshold for auto-create without review (default 0.8)
  today?: Date;
}

export interface IngestResult {
  documentId: number;
  status: 'processed' | 'review' | 'failed' | 'duplicate';
  docClass?: string;
  personId?: number;
  created?: boolean;
  matchedBy?: string;
  possibleDuplicateOf?: number;
  confidence?: number;
  missing?: string[];
  error?: string;
}

export async function ingestFile(buf: Buffer, filename: string, opts: IngestOptions, mimeIn?: string): Promise<IngestResult> {
  const mime = mimeIn && mimeIn !== 'application/octet-stream' ? mimeIn : mimeFromName(filename);
  const hash = sha256(buf);

  // 1. Exact duplicate file -> link and skip
  const dup = await one('SELECT id, person_id FROM documents WHERE sha256 = $1 AND status <> $2 ORDER BY id LIMIT 1', [hash, 'duplicate']);
  if (dup) {
    const d = await insert('documents', {
      filename, mime, storage_path: '', sha256: hash, source: opts.source, source_ref: opts.sourceRef,
      source_path: opts.sourcePath, import_job_id: opts.importJobId, person_id: dup.person_id, status: 'duplicate',
    });
    if (opts.requirementId && dup.person_id) await addToRequirement(opts.requirementId, dup.person_id, opts.ownerId);
    return { documentId: d.id, status: 'duplicate', personId: dup.person_id ?? undefined };
  }

  const storagePath = await saveFile('documents', filename, buf);
  const doc = await insert('documents', {
    filename, mime, storage_path: storagePath, sha256: hash, source: opts.source, source_ref: opts.sourceRef,
    source_path: opts.sourcePath, import_job_id: opts.importJobId, status: 'pending',
  });

  try {
    // 2. Text extraction
    const ex = await extractTextFrom(buf, mime, filename);
    if (ex.needsOcr || !ex.text) {
      await update('documents', doc.id, { status: 'review', error: ex.needsOcr ? 'No text layer - needs OCR or manual entry' : `Unsupported file type (${mime})` });
      return { documentId: doc.id, status: 'review', error: 'needs_ocr' };
    }

    // 3. Classify
    const { docClass, confidence: classConf } = classifyDocument(ex.text, filename, opts.sourcePath);
    const sensitive = SENSITIVE_CLASSES.includes(docClass);
    if (sensitive) await encryptStoredFile(storagePath); // ID and bank documents are encrypted at rest
    await update('documents', doc.id, { doc_class: docClass, class_confidence: classConf, sensitive });

    if (docClass !== 'resume') {
      // Non-resume documents: attach to a person when one is identifiable; never keep text of sensitive docs
      const personId = opts.personId ?? (await findPersonForDocument(ex.text, sensitive));
      await update('documents', doc.id, {
        person_id: personId ?? null,
        status: personId ? 'processed' : 'review',
        extracted: sensitive ? { identifiers: extractIdentifiers(ex.text) } : { text_preview: ex.text.slice(0, 2000) },
        error: personId ? null : 'Could not match to a person',
      });
      return { documentId: doc.id, status: personId ? 'processed' : 'review', docClass, personId: personId ?? undefined };
    }

    // 4. Parse resume
    const parsed = await parseResume(ex.text, opts.today);
    const threshold = opts.autoApproveAt ?? 0.8;
    const confident = parsed.confidence >= threshold && !!parsed.full_name && !!(parsed.email || parsed.phone);

    // 5. Match person
    const match = opts.personId ? { id: opts.personId, by: 'explicit' } : await matchPerson(parsed);
    let personId: number; let created = false; let possibleDuplicateOf: number | undefined;
    const fields = personFields(parsed, ex.text, opts);
    if (match && match.by !== 'name') {
      personId = match.id;
      await mergeIntoPerson(personId, parsed, fields);
    } else {
      if (match?.by === 'name') possibleDuplicateOf = match.id;
      const p = await insert('persons', {
        ...fields,
        full_name: parsed.full_name ?? filename.replace(/\.[^.]+$/, '').replace(/[_\-]+/g, ' '),
        status: 'candidate', owner_id: opts.ownerId, source: opts.sourceLabel ?? opts.source,
        needs_review: !confident || !!possibleDuplicateOf,
      });
      personId = p.id; created = true;
      await replaceSkillsAndEmployment(personId, parsed);
    }
    await refreshTags(personId, opts.sourcePath);

    const status = confident && !possibleDuplicateOf ? 'processed' : 'review';
    await update('documents', doc.id, {
      person_id: personId, status,
      extracted: { ...parsed, possible_duplicate_of: possibleDuplicateOf },
      error: status === 'review' ? reviewReason(parsed, possibleDuplicateOf) : null,
    });

    if (created && opts.sendConsent !== false && (parsed.phone || parsed.email)) {
      await enqueue('consent_request', { personId }, new Date(), `consent:${personId}`);
    }
    if (opts.requirementId) await addToRequirement(opts.requirementId, personId, opts.ownerId);

    return { documentId: doc.id, status, docClass, personId, created, matchedBy: match?.by, possibleDuplicateOf, confidence: parsed.confidence, missing: parsed.missing };
  } catch (e: any) {
    await update('documents', doc.id, { status: 'failed', error: String(e?.message ?? e).slice(0, 500) });
    return { documentId: doc.id, status: 'failed', error: String(e?.message ?? e) };
  }
}

function reviewReason(p: ParsedResume, dupOf?: number) {
  const r: string[] = [];
  if (dupOf) r.push(`Possible duplicate of person #${dupOf} (same name)`);
  if (p.missing.length) r.push(`Missing: ${p.missing.join(', ')}`);
  return r.join('; ') || 'Low confidence';
}

function personFields(p: ParsedResume, text: string, opts: IngestOptions) {
  return {
    email: p.email, phone: p.phone, linkedin_url: p.linkedin_url,
    city: p.city, state: p.state, country: p.country,
    headline: p.headline, summary: p.summary,
    current_org: p.current_org, current_designation: p.current_designation, current_start: p.current_start,
    employment_type: p.employment_type, work_mode: p.work_mode,
    total_exp_months: p.total_exp_months, primary_stack: p.primary_stack,
    practice: p.practice, seniority: p.seniority, notice_days: p.notice_days,
    certifications: p.certifications, education: p.education,
    resume_text: text, extraction_confidence: p.confidence,
  };
}

/** Fill empty fields on an existing person; refresh resume-derived fields with the newer resume. */
async function mergeIntoPerson(personId: number, parsed: ParsedResume, fields: Record<string, any>) {
  const cur = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!cur) return;
  const patch: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    const empty = cur[k] === null || cur[k] === '' || (Array.isArray(cur[k]) && cur[k].length === 0);
    const resumeDerived = ['resume_text', 'total_exp_months', 'current_org', 'current_designation', 'current_start', 'primary_stack', 'seniority', 'headline', 'certifications', 'education', 'extraction_confidence'];
    // a verified work mode is never overwritten by a resume guess
    if (k === 'work_mode' && cur.work_mode_verified_at) continue;
    if (empty || resumeDerived.includes(k)) patch[k] = v;
  }
  patch.updated_at = new Date();
  await update('persons', personId, patch);
  await replaceSkillsAndEmployment(personId, parsed, true);
}

async function replaceSkillsAndEmployment(personId: number, p: ParsedResume, merge = false) {
  if (p.employment.length) {
    await q('DELETE FROM employment_entries WHERE person_id = $1', [personId]);
    for (const e of p.employment) {
      await insert('employment_entries', {
        person_id: personId, employer: e.employer, title: e.title, start_date: e.start, end_date: e.end ?? null,
        employment_type: e.employment_type, work_mode: e.work_mode, location: e.location, description: e.description,
      });
    }
  }
  for (const s of p.skills) {
    await q(
      `INSERT INTO person_skills (person_id, skill, months, last_used, source, confidence) VALUES ($1,$2,$3,$4,'resume',$5)
       ON CONFLICT (person_id, skill) DO UPDATE SET months = GREATEST(person_skills.months, EXCLUDED.months),
         last_used = GREATEST(person_skills.last_used, EXCLUDED.last_used)`,
      [personId, s.skill, s.months, s.last_used ?? null, s.months > 0 ? 0.85 : 0.6],
    );
  }
  void merge;
}

export async function matchPerson(p: Partial<ParsedResume> & { pan?: string }): Promise<{ id: number; by: string } | null> {
  if (p.email) { const r = await one('SELECT id FROM persons WHERE lower(email) = lower($1) LIMIT 1', [p.email]); if (r) return { id: r.id, by: 'email' }; }
  if (p.phone) { const r = await one('SELECT id FROM persons WHERE phone = $1 LIMIT 1', [p.phone]); if (r) return { id: r.id, by: 'phone' }; }
  if (p.pan) { const r = await one('SELECT id FROM persons WHERE upper(pan) = upper($1) LIMIT 1', [p.pan]); if (r) return { id: r.id, by: 'pan' }; }
  if (p.linkedin_url) {
    const slug = p.linkedin_url.split('/in/')[1]?.replace(/\/$/, '');
    if (slug) { const r = await one(`SELECT id FROM persons WHERE linkedin_url ILIKE $1 LIMIT 1`, [`%/in/${slug}%`]); if (r) return { id: r.id, by: 'linkedin' }; }
  }
  if (p.full_name) {
    const r = await one('SELECT id, current_org FROM persons WHERE lower(full_name) = lower($1) ORDER BY id LIMIT 1', [p.full_name]);
    if (r) {
      if (p.current_org && r.current_org && r.current_org.toLowerCase() === p.current_org.toLowerCase()) return { id: r.id, by: 'name+employer' };
      return { id: r.id, by: 'name' }; // uncertain -> review
    }
  }
  return null;
}

function extractIdentifiers(text: string) {
  return { pan: text.match(/\b[A-Z]{5}\d{4}[A-Z]\b/)?.[0] };
}

async function findPersonForDocument(text: string, sensitive: boolean): Promise<number | undefined> {
  if (sensitive) {
    const pan = extractIdentifiers(text).pan;
    if (pan) { const r = await one('SELECT id FROM persons WHERE upper(pan) = $1', [pan]); if (r) return r.id; }
  }
  const email = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0];
  if (email) { const r = await one('SELECT id FROM persons WHERE lower(email) = lower($1)', [email]); if (r) return r.id; }
  // name mention: only accept a single unambiguous hit
  const rows = await q<{ id: number }>(`SELECT id FROM persons WHERE length(full_name) > 5 AND position(lower(full_name) in lower($1)) > 0 LIMIT 2`, [text.slice(0, 20000)]);
  return rows.length === 1 ? rows[0].id : undefined;
}

/** Recompute meta tags for a person. */
export async function refreshTags(personId: number, sourcePath?: string) {
  const p = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!p) return;
  const keep = (p.tags as string[]).filter((t) => t.startsWith('client:') || t.startsWith('custom:'));
  const tags = new Set<string>(keep);
  if (p.practice) tags.add(`practice:${p.practice}`);
  if (p.seniority) tags.add(`seniority:${p.seniority}`);
  if (p.work_mode) tags.add(`mode:${p.work_mode}`);
  tags.add(`availability:${p.availability}`);
  if ((p.certifications ?? []).length) tags.add('quality:certified');
  if (p.needs_review) tags.add('quality:needs-review');
  if (!p.email && !p.phone) tags.add('quality:missing-contact');
  const lastJob = await one('SELECT max(coalesce(end_date, CURRENT_DATE)) AS last FROM employment_entries WHERE person_id = $1', [personId]);
  if (lastJob?.last && new Date(lastJob.last) < new Date(Date.now() - 2 * 365 * 864e5)) tags.add('quality:resume-older-than-2y');
  const m = sourcePath?.match(/clients?\/([^/]+)/i);
  if (m) tags.add(`client:${m[1]}`);
  await pool.query('UPDATE persons SET tags = $2 WHERE id = $1', [personId, [...tags]]);
}

export async function addToRequirement(requirementId: number, personId: number, ownerId?: number) {
  const { scoreMatch } = await import('./match.js');
  const req = await one('SELECT * FROM requirements WHERE id = $1', [requirementId]);
  if (!req) return;
  const s = await scoreMatch(req, personId);
  await q(
    `INSERT INTO submissions (requirement_id, person_id, stage, match_score, match_reasons, owner_id)
     VALUES ($1,$2,'sourced',$3,$4,$5) ON CONFLICT (requirement_id, person_id) DO NOTHING`,
    [requirementId, personId, s.score, JSON.stringify(s.reasons), ownerId ?? null],
  );
}
