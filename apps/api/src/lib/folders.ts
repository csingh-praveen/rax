/**
 * Your candidate archive is organised by role:
 *
 *   07 Azure Data Engineer - Acme/                 <- role folder (number prefix + role / client JD)
 *       Rahul Sharma - Azure DE.docx               <- REPURPOSED resume (rewritten for the client JD, often without phone/email/LinkedIn)
 *       Others/                                    <- the ORIGINAL resumes of the selected candidates
 *           Rahul_Sharma_CV.pdf
 *
 * Rules that follow from this:
 *  - the original resume is the source of truth for the profile (contact details, LinkedIn, real titles, dates, skills);
 *  - a repurposed resume never overwrites the profile; it is kept as "submitted for <role>" on the person;
 *  - a repurposed resume belongs to the candidate whose original sits in the same role folder's Others folder,
 *    matched on name (file name and resume), employers and dates, not on contact details it doesn't have.
 */
import { q, one } from '../db/index.js';
import { nameSimilarity, nameTokens, normOrg } from './dedupe.js';

export type Variant = 'original' | 'repurposed' | null;
export interface FolderInfo { variant: Variant; roleFolder: string | null; roleNumber: string | null; roleName: string | null }

const ROLE_DIR = /^\s*(\d{1,4})(?:\s+|\s*[.\-_)\]:]+\s*)([A-Za-z.#+(][^]*?)\s*$/; // "07 Azure Data Engineer", "12. SAP FICO", "3_Java", "05 .NET Lead"
const NOT_A_ROLE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$/i;      // "2024 Jan" is a date folder, not a role
export const ORIGINALS_DIR = /^(others?|originals?|original resumes?|raw|source|old)$/i;

/** Where a file sits in the role-folder structure. `folderPath` is the folder part ("Archive/07 Azure DE/Others/"). */
export function interpretPath(folderPath?: string | null): FolderInfo {
  const segs = String(folderPath ?? '').split('/').map((s) => s.trim()).filter(Boolean);
  let idx = -1;
  for (let i = segs.length - 1; i >= 0; i--) {
    const m = segs[i].match(ROLE_DIR);
    if (m && !ORIGINALS_DIR.test(segs[i]) && !NOT_A_ROLE.test(m[2])) { idx = i; break; }
  }
  if (idx < 0) return { variant: null, roleFolder: null, roleNumber: null, roleName: null };
  const m = segs[idx].match(ROLE_DIR)!;
  const below = segs.slice(idx + 1);
  return {
    variant: below.some((s) => ORIGINALS_DIR.test(s)) ? 'original' : 'repurposed',
    roleFolder: segs.slice(0, idx + 1).join('/'), roleNumber: m[1], roleName: m[2].replace(/[_]+/g, ' ').replace(/\s{2,}/g, ' ').trim(),
  };
}

/** Name-ish tokens from a file name: "Rahul_Sharma_Azure_DE_v2.docx" -> rahul sharma azure de v2 */
export const fileTokens = (filename: string) => nameTokens(String(filename).replace(/\.[^.]+$/, '').replace(/[_\-.()[\]]+/g, ' '));

/** How likely a repurposed resume and an original belong to the same person (0..100). */
export function pairScore(rep: { name?: string | null; filename: string; employers: string[]; starts: number[] },
  orig: { name: string; filename: string; employers: string[]; starts: number[] }) {
  const why: string[] = [];
  let s = 0;
  const ns = rep.name ? nameSimilarity(rep.name, orig.name) : 0;
  if (ns >= 0.95) { s += 50; why.push('same name'); } else if (ns >= 0.75) { s += 35; why.push('similar name'); }
  // the person's name inside the repurposed file's name ("Rahul Sharma - Azure DE.docx")
  const ft = fileTokens(rep.filename), on = nameTokens(orig.name);
  const inFile = on.length && on.filter((t) => t.length > 1).every((t) => ft.includes(t));
  if (inFile) { s += ns >= 0.75 ? 10 : 40; why.push('name in file name'); }
  const ot = fileTokens(orig.filename);
  const shared = ft.filter((t) => t.length > 2 && ot.includes(t) && !/^(resume|cv|profile|updated|final|new|doc)$/.test(t));
  if (shared.length >= 2 && !inFile) { s += 15; why.push('similar file names'); }
  const ea = new Set(rep.employers.map(normOrg).filter(Boolean)), eb = new Set(orig.employers.map(normOrg).filter(Boolean));
  const common = [...ea].filter((e) => eb.has(e)).length;
  if (common >= 2) { s += 30; why.push(`${common} same employers`); } else if (common === 1) { s += 15; why.push('same employer'); }
  else if (ea.size >= 2 && eb.size >= 2) { s -= 25; why.push('no employer in common'); }
  const sameStarts = rep.starts.filter((a) => orig.starts.some((b) => Math.abs(a - b) <= 2)).length;
  if (sameStarts) { s += Math.min(15, sameStarts * 5); why.push('same joining dates'); }
  if (rep.name && ns < 0.5 && !inFile) s -= 40;
  return { score: Math.max(0, Math.min(100, s)), why };
}

const monthIdx = (d: any) => (d ? new Date(d).getUTCFullYear() * 12 + new Date(d).getUTCMonth() : null);

/** Originals (people) in the same role folder, to attach a repurposed resume to. */
export async function originalsInFolder(roleFolder: string) {
  const rows = await q(`SELECT DISTINCT ON (p.id) p.id, p.full_name, d.filename FROM documents d JOIN persons p ON p.id = d.person_id
    WHERE d.role_folder = $1 AND d.variant = 'original' AND p.archived_at IS NULL ORDER BY p.id, d.id`, [roleFolder]);
  if (!rows.length) return [];
  const jobs = await q(`SELECT person_id, employer, start_date FROM employment_entries WHERE person_id = ANY($1)`, [rows.map((r) => r.id)]);
  return rows.map((r) => ({ id: r.id, name: r.full_name, filename: r.filename,
    employers: jobs.filter((j) => j.person_id === r.id).map((j) => j.employer ?? ''),
    starts: jobs.filter((j) => j.person_id === r.id).map((j) => monthIdx(j.start_date)).filter((x): x is number => x != null) }));
}

/** Best original for a repurposed resume; needs a clear winner. */
export async function matchRepurposed(roleFolder: string, rep: { name?: string | null; filename: string; employers: string[]; starts: number[] }, exclude?: number) {
  const cands = (await originalsInFolder(roleFolder)).filter((c) => c.id !== exclude);
  const scored = cands.map((c) => ({ id: c.id, ...pairScore(rep, c) })).sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (!best || best.score < 50) return null;
  if (second && second.score >= best.score - 10) return null; // two originals fit equally well: leave it to the duplicate review
  return best;
}

/**
 * After an import (or for everything already imported): attach repurposed-only people to the original in their role folder.
 * Returns how many were linked. The merge keeps the original's details and moves the repurposed documents across.
 */
export async function linkRoleFolders(opts: { importJobId?: number } = {}) {
  const { mergeCluster } = await import('./dedupe.js');
  // people whose only resumes are repurposed ones
  const reps = await q(`SELECT p.id, p.full_name, d.role_folder, d.filename FROM persons p
      JOIN documents d ON d.person_id = p.id AND d.variant = 'repurposed' AND d.role_folder IS NOT NULL
      ${opts.importJobId ? 'AND d.import_job_id = $1' : ''}
    WHERE p.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM documents o WHERE o.person_id = p.id AND o.variant = 'original')`, opts.importJobId ? [opts.importJobId] : []);
  let linked = 0, unmatched = 0;
  const done = new Set<number>();
  for (const r of reps) {
    if (done.has(r.id)) continue;
    const jobs = await q(`SELECT employer, start_date FROM employment_entries WHERE person_id = $1`, [r.id]);
    const best = await matchRepurposed(r.role_folder, { name: r.full_name, filename: r.filename, employers: jobs.map((j) => j.employer ?? ''), starts: jobs.map((j) => monthIdx(j.start_date)).filter((x): x is number => x != null) }, r.id);
    if (!best) { unmatched++; continue; }
    try { await mergeCluster(best.id, [r.id], { choices: {} }); linked++; done.add(r.id); } catch { unmatched++; }
  }
  return { checked: reps.length, linked, unmatched };
}

/** Backfill folder info for documents imported before this was understood. */
export async function backfillFolderInfo() {
  const docs = await q(`SELECT id, source_path FROM documents WHERE variant IS NULL AND source_path IS NOT NULL AND source_path <> ''`);
  let n = 0;
  for (const d of docs) {
    const f = interpretPath(d.source_path);
    if (!f.variant) continue;
    await q(`UPDATE documents SET variant = $2, role_folder = $3, role_name = $4 WHERE id = $1`, [d.id, f.variant, f.roleFolder, f.roleName]);
    n++;
  }
  // a profile built from a repurposed resume is rebuilt from the original when one is attached
  await q(`UPDATE persons p SET profile_basis = 'original' WHERE profile_basis IS NULL AND EXISTS (SELECT 1 FROM documents d WHERE d.person_id = p.id AND d.variant = 'original')`);
  await q(`UPDATE persons p SET profile_basis = 'repurposed' WHERE profile_basis IS NULL AND EXISTS (SELECT 1 FROM documents d WHERE d.person_id = p.id AND d.variant = 'repurposed')`);
  return { documents: n };
}

/** Roles a person was put forward for (from role folders), for the profile and the role navigator. */
export async function submittedRoles(personId: number) {
  // a file copied into several role folders is stored once: link to the stored copy
  return q(`SELECT role_name, role_folder, max(coalesce(file_modified_at, created_at)) AS at,
      json_agg(json_build_object('id', CASE WHEN coalesce(storage_path, '') <> '' THEN id ELSE (SELECT o.id FROM documents o WHERE o.sha256 = d.sha256 AND coalesce(o.storage_path, '') <> '' ORDER BY o.id LIMIT 1) END,
        'filename', filename, 'variant', variant) ORDER BY variant DESC, id) AS documents
    FROM documents d WHERE person_id = $1 AND role_folder IS NOT NULL GROUP BY role_name, role_folder ORDER BY max(coalesce(file_modified_at, created_at)) DESC`, [personId]);
}
