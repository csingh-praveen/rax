import { classifyPerson } from './roles.js';
import { refreshProfile, buildResumeProfile } from './profile.js';
import { checkQuality } from './quality.js';
import { q, one, insert, update, pool } from '../db/index.js';
import { extractTextFrom, findLinkedInInFile } from './extract.js';
import { interpretPath, matchRepurposed } from './folders.js';
import { classifyDocument, parseResume, SENSITIVE_CLASSES, type ParsedResume } from './parser.js';
import { saveFile, readFile, sha256, mimeFromName, encryptStoredFile } from './storage.js';
import { roleFamilyOf } from './skills.js';
import { enqueue } from './jobs.js';

export interface IngestOptions {
  source: 'upload' | 'drive' | 'local' | 'email';
  useAi?: boolean;           // read these resumes with AI (credits); unset = the Settings switch decides
  sourceRef?: string;        // Drive file id, message id, local path
  sourcePath?: string;       // folder path hint (e.g. Clients/Acme/2024)
  importJobId?: number;
  ownerId?: number;
  sourceLabel?: string;      // referral, job board, walk-in, vendor partner...
  requirementId?: number;    // add straight to this requirement's pipeline
  personId?: number;         // attach to a known person
  sendConsent?: boolean;     // true: ask new people for consent by SMS/email. Default false: consent already held (existing contractors / contacts)
  allowBlocked?: boolean;    // import files blocked when their profile was deleted (admin override); unset = the import job's option decides
  skipDuplicateCheck?: boolean; // "import anyway": do not stop at a file or text that was imported before
  forceNew?: boolean;        // "import as a new profile": do not match or merge with anyone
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
  blocked?: boolean;          // skipped: its profile was deleted with "don't import again"
}

export interface StageResult { documentId: number; status: 'pending' | 'duplicate'; personId?: number; blocked?: boolean }

/**
 * Phase 1 (fast): hash, skip exact duplicate files, store the file and queue it.
 * Used directly by bulk folder uploads; parsing happens later in processDocument().
 */
export async function stageFile(buf: Buffer, filename: string, opts: IngestOptions, mimeIn?: string, fileModifiedAt?: Date): Promise<StageResult> {
  const mime = mimeIn && mimeIn !== 'application/octet-stream' ? mimeIn : mimeFromName(filename);
  const hash = sha256(buf);
  const fi = interpretPath(opts.sourcePath);
  const folder = { variant: fi.variant, role_folder: fi.roleFolder, role_name: fi.roleName };
  // a file whose profile was deleted with "don't import again"
  if (await one('SELECT 1 FROM blocked_files WHERE sha256 = $1', [hash])) {
    const allow = opts.allowBlocked ?? (opts.importJobId ? (await one('SELECT options FROM import_jobs WHERE id = $1', [opts.importJobId]))?.options?.allowBlocked === true : false);
    if (allow) await q('DELETE FROM blocked_files WHERE sha256 = $1', [hash]); // overridden: from now on it is an ordinary file
  }
  if (await one('SELECT 1 FROM blocked_files WHERE sha256 = $1', [hash])) {
    const d = await insert('documents', { filename, mime, storage_path: '', sha256: hash, source: opts.source, source_ref: opts.sourceRef, source_path: opts.sourcePath,
      import_job_id: opts.importJobId, status: 'duplicate', outcome: 'blocked', file_modified_at: fileModifiedAt, ...folder, error: 'This file belonged to a profile that was deleted; it is not imported again' });
    return { documentId: d.id, status: 'duplicate', blocked: true };
  }
  // an earlier copy that failed to read (or is gone) is not an original: read this one instead
  const dup = await one(`SELECT id, person_id FROM documents WHERE sha256 = $1 AND status NOT IN ('duplicate','failed') AND coalesce(storage_path, '') <> '' ORDER BY id LIMIT 1`, [hash]);
  if (dup) {
    const d = await insert('documents', {
      filename, mime, storage_path: '', sha256: hash, source: opts.source, source_ref: opts.sourceRef, source_path: opts.sourcePath,
      import_job_id: opts.importJobId, person_id: dup.person_id, status: 'duplicate', outcome: 'duplicate_file', file_modified_at: fileModifiedAt, ...folder,
      error: `Same file as document #${dup.id}`,
    });
    if (opts.requirementId && dup.person_id) await addToRequirement(opts.requirementId, dup.person_id, opts.ownerId);
    return { documentId: d.id, status: 'duplicate', personId: dup.person_id ?? undefined };
  }
  const storagePath = await saveFile('documents', filename, buf);
  const doc = await insert('documents', {
    filename, mime, storage_path: storagePath, sha256: hash, source: opts.source, source_ref: opts.sourceRef,
    source_path: opts.sourcePath, import_job_id: opts.importJobId, status: 'pending', file_modified_at: fileModifiedAt, ...folder,
  });
  return { documentId: doc.id, status: 'pending' };
}

/** Stage + process in one go (single uploads, Drive and folder imports). */
export async function ingestFile(buf: Buffer, filename: string, opts: IngestOptions, mimeIn?: string, fileModifiedAt?: Date): Promise<IngestResult> {
  const st = await stageFile(buf, filename, opts, mimeIn, fileModifiedAt);
  if (st.status === 'duplicate') return { documentId: st.documentId, status: 'duplicate', personId: st.personId, ...(st.blocked ? { blocked: true, error: 'Its profile was deleted with "don\'t import again"' } : {}) };
  return processDocument(st.documentId, opts, buf);
}

/** Same resume saved as PDF and DOCX, or re-saved with a new name: identical words -> same text hash. */
export const textHash = (t: string) => sha256(Buffer.from(t.toLowerCase().replace(/[^a-z0-9@+]+/g, ' ').trim()));

/** Phase 2: extract, classify, dedupe by text, parse, match/merge the person, tag. */
export async function processDocument(docId: number, opts: IngestOptions, bufIn?: Buffer): Promise<IngestResult> {
  const doc = await one('SELECT * FROM documents WHERE id = $1', [docId]);
  if (!doc) throw new Error(`document ${docId} not found`);
  const filename: string = doc.filename;
  const sourcePath: string | undefined = doc.source_path ?? opts.sourcePath;
  try {
    const buf = bufIn ?? (await readFile(doc.storage_path));
    // 1. Text extraction (OCR for scans when available)
    const ex = await extractTextFrom(buf, doc.mime ?? mimeFromName(filename), filename);
    if (ex.needsOcr || !ex.text) {
      await update('documents', docId, { status: 'review', error: ex.needsOcr ? 'Scanned file with no readable text: enter details manually' : `Unsupported file type (${doc.mime})` });
      return { documentId: docId, status: 'review', error: 'needs_ocr' };
    }

    // 2. Same text already imported (e.g. PDF and DOCX of one resume)
    const th = textHash(ex.text);
    const twin = await one(`SELECT id, person_id FROM documents WHERE text_hash = $1 AND id <> $2 AND status IN ('processed','review') ORDER BY id LIMIT 1`, [th, docId]);
    if (twin && !opts.skipDuplicateCheck) {
      await update('documents', docId, { text_hash: th, status: 'duplicate', person_id: twin.person_id, outcome: 'duplicate_text', error: `Same content as document #${twin.id}` });
      if (opts.requirementId && twin.person_id) await addToRequirement(opts.requirementId, twin.person_id, opts.ownerId);
      return { documentId: docId, status: 'duplicate', personId: twin.person_id ?? undefined };
    }

    // 3. Classify
    const { docClass, confidence: classConf } = classifyDocument(ex.text, filename, sourcePath);
    const sensitive = SENSITIVE_CLASSES.includes(docClass);
    if (sensitive && doc.storage_path) await encryptStoredFile(doc.storage_path); // ID and bank documents are encrypted at rest
    await update('documents', docId, { doc_class: docClass, class_confidence: classConf, sensitive, text_hash: th });

    if (docClass !== 'resume') {
      // Non-resume documents: attach to a person when one is identifiable; never keep text of sensitive docs
      const personId = opts.personId ?? (await findPersonForDocument(ex.text, sensitive));
      await update('documents', docId, {
        person_id: personId ?? null, status: personId ? 'processed' : 'review', outcome: personId ? 'attached' : null,
        extracted: sensitive ? { identifiers: extractIdentifiers(ex.text) } : { text_preview: ex.text.slice(0, 2000) },
        error: personId ? null : 'Could not match to a person',
      });
      return { documentId: docId, status: personId ? 'processed' : 'review', docClass, personId: personId ?? undefined };
    }

    // 4. Parse resume
    await (await import('./learned.js')).refreshLearned();
    const parsed = await parseResume(ex.text, opts.today, opts.useAi);
    // the candidate's name from every source (resume, file name, email), so headings and file names never become names
    { const { bestName } = await import('./names.js'); parsed.full_name = bestName({ text: ex.text, filename, email: parsed.email, parsed: parsed.full_name })?.name; }
    // the link is often only behind a clickable "LinkedIn" word in the file
    if (!parsed.linkedin_url) parsed.linkedin_url = (await findLinkedInInFile(buf, doc.mime ?? mimeFromName(filename), filename)) ?? undefined;
    const threshold = opts.autoApproveAt ?? 0.8;
    const confident = parsed.confidence >= threshold && !!parsed.full_name && !!(parsed.email || parsed.phone);
    const docDate: Date = doc.file_modified_at ? new Date(doc.file_modified_at) : new Date();

    // 5. Match the person and merge.
    //    Role-folder archives: an ORIGINAL resume (in "NN Role/Others/") is the source of truth; a REPURPOSED one
    //    (directly in "NN Role/", rewritten for the client JD, often with no contact details) joins the candidate whose
    //    original sits in the same role folder, and never overwrites their profile.
    const fi = doc.variant ? { variant: doc.variant, roleFolder: doc.role_folder } : (() => { const f = interpretPath(sourcePath); return { variant: f.variant, roleFolder: f.roleFolder }; })();
    if (fi.variant === 'repurposed') {
      // repurposed copies often carry the agency's contact block ("Submitted by ... hr@agency.com"): keep an email only
      // when it looks like the candidate's own (contains part of their name), and the phone only alongside it
      const { nameTokens } = await import('./dedupe.js');
      const local = String(parsed.email ?? '').split('@')[0].toLowerCase().replace(/[^a-z]/g, '');
      const own = !!parsed.email && nameTokens(parsed.full_name).some((t) => t.length >= 3 && local.includes(t));
      if (!own) { parsed.email = undefined; parsed.phone = undefined; }
    }
    let match = opts.personId ? { id: opts.personId, by: 'explicit' } : opts.forceNew ? null : await matchPerson(parsed);
    if (match && fi.variant === 'repurposed' && !opts.personId && ['email', 'phone'].includes(match.by)) {
      // repurposed resumes sometimes carry the agency's own email/phone: only trust it when the names agree
      const { nameSimilarity } = await import('./dedupe.js');
      const other = await one('SELECT full_name FROM persons WHERE id = $1', [match.id]);
      if (!parsed.full_name || nameSimilarity(parsed.full_name, other?.full_name ?? '') < 0.7) match = null;
    }
    if (fi.variant === 'repurposed' && !opts.personId && !opts.forceNew && (!match || match.by === 'name' || match.by === 'name+employer') && fi.roleFolder) {
      const monthIdx = (d?: string) => (d ? new Date(d).getUTCFullYear() * 12 + new Date(d).getUTCMonth() : null);
      const best = await matchRepurposed(fi.roleFolder, { name: parsed.full_name, filename, employers: parsed.employment.map((e) => e.employer ?? ''),
        starts: parsed.employment.map((e) => monthIdx(e.start)).filter((x): x is number => x != null) });
      if (best) match = { id: best.id, by: 'role-folder original' };
    }
    let personId: number; let created = false; let possibleDuplicateOf: number | undefined;
    const fields = personFields(parsed, ex.text, opts);
    if (match && match.by !== 'name') {
      personId = match.id;
      await mergeIntoPerson(personId, parsed, fields, docDate, fi.variant);
    } else {
      if (match?.by === 'name') possibleDuplicateOf = match.id;
      if (fi.variant === 'repurposed') {
        // an email or phone that already belongs to someone else is the agency's, not the candidate's
        if (fields.email && await one('SELECT 1 FROM persons WHERE lower(email) = lower($1)', [fields.email])) fields.email = undefined;
        if (fields.phone && await one(`SELECT 1 FROM persons WHERE right(regexp_replace(phone, '\\D', '', 'g'), 10) = right(regexp_replace($1, '\\D', '', 'g'), 10)`, [fields.phone])) fields.phone = undefined;
      }
      const p = await insert('persons', {
        ...fields,
        full_name: parsed.full_name ?? 'Name not found',
        status: 'candidate', owner_id: opts.ownerId, source: opts.sourceLabel ?? opts.source, resume_date: docDate,
        needs_review: (!confident && fi.variant !== 'repurposed') || !!possibleDuplicateOf || !parsed.full_name, profile_basis: fi.variant ?? null,
      });
      personId = p.id; created = true;
      await replaceSkillsAndEmployment(personId, parsed);
    }
    await refreshTags(personId, sourcePath);

    // a repurposed resume without contact details is normal here: it is not "missing" anything
    const status = (confident || (fi.variant === 'repurposed' && parsed.full_name)) && !possibleDuplicateOf ? 'processed' : 'review';
    await update('documents', docId, {
      person_id: personId, status, outcome: created ? 'created' : 'merged',
      extracted: { ...parsed, possible_duplicate_of: possibleDuplicateOf },
      error: status === 'review' ? reviewReason(parsed, possibleDuplicateOf) : null,
    });

    if (created && opts.sendConsent && (parsed.phone || parsed.email)) {
      await enqueue('consent_request', { personId }, new Date(), `consent:${personId}`);
    } else if (!opts.sendConsent) {
      // The uploader confirmed an existing relationship: record consent as held (never overrides a withdrawal)
      const rec = await q(`UPDATE persons SET consent_status = 'given', consent_at = coalesce(consent_at, now()) WHERE id = $1 AND consent_status = 'pending' RETURNING id`, [personId]);
      if (rec.length) await q(`INSERT INTO audit_log (user_id, entity, entity_id, action, diff) VALUES ($1, 'person', $2, 'consent_recorded', $3)`,
        [opts.ownerId ?? null, personId, JSON.stringify({ basis: 'existing relationship', via: opts.source })]);
    }
    if (opts.requirementId) await addToRequirement(opts.requirementId, personId, opts.ownerId);

    return { documentId: docId, status, docClass, personId, created, matchedBy: match?.by, possibleDuplicateOf, confidence: parsed.confidence, missing: parsed.missing };
  } catch (e: any) {
    await update('documents', docId, { status: 'failed', error: String(e?.message ?? e).slice(0, 500) });
    return { documentId: docId, status: 'failed', error: String(e?.message ?? e) };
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
    resume_text: text, extraction_confidence: p.confidence, parse_source: p.method === 'llm' ? 'ai' : 'rules',
    role_family: roleFamilyOf(p.current_designation, p.headline),
  };
}

/**
 * Merge a resume into an existing person. A newer resume (by file date) refreshes the profile and work history;
 * an older one only fills gaps. Skills are always merged (max months).
 */
async function mergeIntoPerson(personId: number, parsed: ParsedResume, fields: Record<string, any>, docDate: Date, variant?: string | null) {
  const cur = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!cur) return;
  if (variant === 'repurposed' && cur.profile_basis !== 'repurposed') {
    // a resume rewritten for a client JD only fills gaps; tailored skills are kept, marked as such, without inflating experience
    const patch: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null || k === 'resume_text') continue;
      const empty = cur[k] === null || cur[k] === '' || (Array.isArray(cur[k]) && cur[k].length === 0);
      if (empty) patch[k] = v;
    }
    patch.updated_at = new Date();
    await update('persons', personId, patch);
    for (const s of parsed.skills) await q(`INSERT INTO person_skills (person_id, skill, months, source, confidence) VALUES ($1,$2,0,'repurposed',0.5) ON CONFLICT (person_id, skill) DO NOTHING`, [personId, s.skill]);
    const has = await one('SELECT count(*)::int AS n FROM employment_entries WHERE person_id = $1', [personId]);
    if (!has?.n) await replaceSkillsAndEmployment(personId, { ...parsed, skills: [] });
    return;
  }
  // an original resume replaces a profile that was built from a repurposed one, whatever the file dates
  const newer = !cur.resume_date || docDate >= new Date(cur.resume_date) || (variant === 'original' && cur.profile_basis === 'repurposed');
  if (variant === 'original') fields.profile_basis = 'original';
  const resumeDerived = ['profile_basis', 'resume_text', 'total_exp_months', 'current_org', 'current_designation', 'current_start', 'primary_stack', 'seniority', 'headline', 'certifications', 'education', 'extraction_confidence', 'role_family', 'summary', 'employment_type'];
  const patch: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    const empty = cur[k] === null || cur[k] === '' || (Array.isArray(cur[k]) && cur[k].length === 0);
    if (k === 'work_mode' && cur.work_mode_verified_at) continue; // a verified work mode is never overwritten by a resume guess
    if (empty || (newer && resumeDerived.includes(k))) patch[k] = v;
  }
  if (newer) patch.resume_date = docDate;
  patch.updated_at = new Date();
  await update('persons', personId, patch);
  await replaceSkillsAndEmployment(personId, parsed, !newer);
}

async function replaceSkillsAndEmployment(personId: number, p: ParsedResume, olderResume = false) {
  const existing = await one('SELECT count(*)::int AS n FROM employment_entries WHERE person_id = $1', [personId]);
  if (p.employment.length && (!olderResume || !existing?.n)) {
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
}

export async function matchPerson(p: Partial<ParsedResume> & { pan?: string }): Promise<{ id: number; by: string } | null> {
  const { normEmail, phone10, linkedinSlug } = await import('./dedupe.js');
  const live = 'archived_at IS NULL';
  const email = normEmail(p.email);
  if (email) {
    // Gmail dots / +tags ignored; earlier addresses kept after a merge count too
    const r = await one(`SELECT id FROM persons WHERE ${live} AND (lower(email) = lower($1) OR lower($1) = ANY(SELECT lower(x) FROM unnest(alt_emails) x)
      OR (lower(email) LIKE '%@gmail.com' AND replace(split_part(split_part(lower(email), '@', 1), '+', 1), '.', '') || '@gmail.com' = $2)) ORDER BY id LIMIT 1`, [p.email, email]);
    if (r) return { id: r.id, by: 'email' };
  }
  const ph = phone10(p.phone);
  if (ph) {
    const r = await one(`SELECT id FROM persons WHERE ${live} AND (right(regexp_replace(phone, '\\D', '', 'g'), 10) = $1
      OR $1 = ANY(SELECT right(regexp_replace(x, '\\D', '', 'g'), 10) FROM unnest(alt_phones) x)) ORDER BY id LIMIT 1`, [ph]);
    if (r) return { id: r.id, by: 'phone' };
  }
  if (p.pan) { const r = await one(`SELECT id FROM persons WHERE ${live} AND upper(pan) = upper($1) LIMIT 1`, [p.pan]); if (r) return { id: r.id, by: 'pan' }; }
  const slug = linkedinSlug(p.linkedin_url);
  if (slug) { const r = await one(`SELECT id FROM persons WHERE ${live} AND lower(linkedin_url) LIKE $1 LIMIT 1`, [`%/in/${slug}%`]); if (r) return { id: r.id, by: 'linkedin' }; }
  if (p.full_name) {
    const rows = await q(`SELECT id, current_org, email, phone, linkedin_url FROM persons WHERE ${live} AND lower(full_name) = lower($1) ORDER BY id LIMIT 5`, [p.full_name]);
    let maybe: number | undefined;
    for (const r of rows) {
      // same name and employer is only "the same person" when no identifier says otherwise:
      // two Rahul Sharmas at Infosys with different emails and phones are two people (the duplicate check weighs them later)
      const conflict = (p.email && r.email && normEmail(r.email) !== email) || (ph && r.phone && phone10(r.phone) !== ph)
        || (slug && r.linkedin_url && linkedinSlug(r.linkedin_url) !== slug);
      if (!conflict && p.current_org && r.current_org && r.current_org.toLowerCase() === p.current_org.toLowerCase()) return { id: r.id, by: 'name+employer' };
      if (!conflict) maybe ??= r.id;
    }
    if (maybe) return { id: maybe, by: 'name' }; // uncertain -> new record, flagged for review and the duplicate check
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
  const keep = (p.tags as string[]).filter((t) => t.startsWith('client:') || t.startsWith('custom:') || t.startsWith('folder:'));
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
  // every folder the file sat in becomes a tag, so your existing folder structure is searchable
  for (const seg of (sourcePath ?? '').split('/').map((x) => x.trim()).filter(Boolean).slice(-5)) tags.add(`folder:${seg.slice(0, 60)}`);
  // role folders the candidate was selected for ("07 Azure Data Engineer - Acme" -> selected-for:Azure Data Engineer - Acme)
  for (const r of await q(`SELECT DISTINCT role_name FROM documents WHERE person_id = $1 AND role_name IS NOT NULL`, [personId])) tags.add(`selected-for:${String(r.role_name).slice(0, 80)}`);
  const family = p.role_family ?? roleFamilyOf(p.current_designation, p.headline);
  if (family) tags.add(`role:${family}`);
  if (family && !p.role_family) await pool.query('UPDATE persons SET role_family = $2 WHERE id = $1', [personId, family]);
  await pool.query('UPDATE persons SET tags = $2 WHERE id = $1', [personId, [...tags]]);
  // technical-role navigator and LinkedIn-style profile follow every profile change
  await classifyPerson(personId);
  await refreshProfile(personId);
  await buildResumeProfile(personId);
  await checkQuality([personId]);
  await pool.query(`UPDATE persons SET linkedin_status = 'from_resume' WHERE id = $1 AND linkedin_url IS NOT NULL AND linkedin_status IS NULL`, [personId]);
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

/**
 * Read one candidate's stored resume again with AI (on request, uses credits): work history, dates, skills and
 * education are replaced with what AI read; what AI and the rules read is also kept so the rules learn from it.
 */
export async function reparseWithAi(personId: number) {
  const p = await one('SELECT id, full_name, resume_text, current_org, current_designation FROM persons WHERE id = $1', [personId]);
  if (!p) throw new Error('Person not found');
  if (!String(p.resume_text ?? '').trim()) throw new Error('This profile has no stored resume text to read');
  const before = await q('SELECT employer, title, start_date, end_date FROM employment_entries WHERE person_id = $1 ORDER BY start_date DESC NULLS LAST', [personId]);
  const parsed = await parseResume(p.resume_text, new Date(), true, 'resume_reread');
  if (parsed.method !== 'llm') throw new Error('AI could not read this resume (no key, or the call failed): nothing was changed');
  await replaceSkillsAndEmployment(personId, parsed, false);
  const { isPlausibleName, tidyName } = await import('./names.js');
  const patch: Record<string, any> = {
    parse_source: 'ai', current_org: parsed.current_org ?? p.current_org, current_designation: parsed.current_designation ?? p.current_designation,
    current_start: parsed.current_start ?? null, total_exp_months: parsed.total_exp_months ?? null, updated_at: new Date(),
  };
  if (parsed.certifications?.length) patch.certifications = parsed.certifications;
  if (parsed.education?.length) patch.education = JSON.stringify(parsed.education);
  if (parsed.full_name && !isPlausibleName(tidyName(p.full_name ?? '')) && isPlausibleName(parsed.full_name)) patch.full_name = parsed.full_name;
  await update('persons', personId, patch);
  await refreshTags(personId);
  const after = await q('SELECT employer, title, start_date, end_date FROM employment_entries WHERE person_id = $1 ORDER BY start_date DESC NULLS LAST', [personId]);
  return { before, after, name_changed: !!patch.full_name };
}


// ---------------------------------------------------------------- duplicates: what they matched, and importing them anyway
/** For duplicate documents: the earlier document they matched and the profile it belongs to (archived or not), or why there is none. */
export async function describeDuplicates(docIds: number[]): Promise<Map<number, any>> {
  const out = new Map<number, any>();
  if (!docIds.length) return out;
  const rows = await q(`SELECT d.id, d.outcome, o.id AS orig_id, o.filename AS orig_filename, o.status AS orig_status, o.created_at AS orig_created_at,
      coalesce(o.person_id, d.person_id) AS person_id, p.full_name, p.archived_at, p.archived_reason, p.status AS person_status
    FROM documents d
    LEFT JOIN documents o ON o.id = nullif(substring(coalesce(d.error, '') from '#([0-9]+)'), '')::int
    LEFT JOIN persons p ON p.id = coalesce(o.person_id, d.person_id)
    WHERE d.id = ANY($1) AND d.status = 'duplicate'`, [docIds]);
  for (const r of rows) {
    const kind = r.outcome === 'blocked' ? 'blocked' : r.outcome === 'duplicate_text' ? 'same_text' : 'same_file';
    const where = r.outcome === 'blocked' ? 'Its profile was deleted with "don\'t import again"'
      : r.person_id && r.archived_at ? `${r.full_name}'s profile is archived in Junk clean-up${r.archived_reason ? ` (${r.archived_reason})` : ''}, so it is hidden from search`
      : r.person_id ? `Already in the database as ${r.full_name}`
      : !r.orig_id ? 'The earlier copy no longer exists, so there is no profile to show: import it as a new profile'
      : `The earlier copy (${r.orig_filename}) has no profile: it is ${r.orig_status === 'review' ? 'waiting in the review queue' : r.orig_status === 'pending' ? 'still being read' : `marked ${r.orig_status}`}`;
    out.set(r.id, { kind, original_document_id: r.orig_id, original_filename: r.orig_filename, person_id: r.person_id, person_name: r.full_name,
      archived: !!r.archived_at, person_status: r.person_status, explanation: where });
  }
  return out;
}

/**
 * Import a file that was skipped as a duplicate: as a new profile, or merged into a chosen profile.
 * The file itself is the same as the earlier copy (or is stored already), so nothing has to be uploaded again.
 */
export async function importDuplicateAnyway(docId: number, mode: 'new' | 'merge', personId?: number, userId?: number) {
  const doc = await one('SELECT * FROM documents WHERE id = $1', [docId]);
  if (!doc) throw new Error('document not found');
  if (doc.status !== 'duplicate') throw new Error('This file was not skipped as a duplicate');
  if (doc.outcome === 'blocked') throw new Error('This file is blocked: allow it again under Imports & review → Blocked files first');
  if (mode === 'merge') {
    if (!personId) throw new Error('Choose the profile to merge into');
    const p = await one('SELECT id, archived_at FROM persons WHERE id = $1', [personId]);
    if (!p) throw new Error('That profile no longer exists');
    if (p.archived_at) await q(`UPDATE persons SET archived_at = NULL, archived_reason = NULL, quality = 'verified', quality_source = 'manual' WHERE id = $1`, [personId]); // a real person after all
  }
  let buf: Buffer | null = null;
  if (doc.storage_path) { try { buf = await readFile(doc.storage_path); } catch { buf = null; } }
  if (!buf && doc.sha256) {
    const orig = await one(`SELECT storage_path FROM documents WHERE sha256 = $1 AND coalesce(storage_path, '') <> '' ORDER BY id LIMIT 1`, [doc.sha256]);
    if (orig) { try { buf = await readFile(orig.storage_path); } catch { buf = null; } }
  }
  if (!buf) throw new Error('The file is no longer stored. Upload it again (it will be read as a new file).');
  const storagePath = doc.storage_path || await saveFile('documents', doc.filename, buf); // its own copy, so deleting one profile never removes the other's file
  await update('documents', docId, { storage_path: storagePath, status: 'pending', outcome: null, error: null, person_id: null });
  const r = await processDocument(docId, { source: doc.source, sourceRef: doc.source_ref, sourcePath: doc.source_path ?? undefined, importJobId: doc.import_job_id ?? undefined,
    ownerId: userId, skipDuplicateCheck: true, forceNew: mode === 'new', personId: mode === 'merge' ? personId : undefined }, buf);
  if (doc.import_job_id) { const { jobCounts } = await import('./bulk.js'); await update('import_jobs', doc.import_job_id, { counts: await jobCounts(doc.import_job_id) }).catch(() => undefined); }
  await q(`INSERT INTO audit_log (user_id, entity, entity_id, action, diff) VALUES ($1, 'document', $2, 'import_duplicate', $3)`, [userId ?? null, docId, JSON.stringify({ mode, person_id: r.personId })]);
  return r;
}
