/**
 * Delete candidate profiles for good: the profile, work history, skills, pipeline entries, generated resumes, bank
 * details and the uploaded files (removed from storage too). People with assignments or payouts are never deleted
 * (accounting history depends on them): archive those instead. The message log keeps sent messages without the link
 * to the person. Each deletion is written to the audit log with the name and reason only.
 */
import { pool, q } from '../db/index.js';
import { deleteFile } from './storage.js';

export interface DeleteResult { deleted: number; kept: { id: number; name: string; why: string }[]; files_removed: number }

export async function deletePreview(ids: number[]): Promise<{ id: number; full_name: string; documents: number; pipeline: number; resumes: number; placements: number; payouts: number; blocked: string | null }[]> {
  const rows = await q(`SELECT p.id, p.full_name,
      (SELECT count(*)::int FROM documents d WHERE d.person_id = p.id) AS documents,
      (SELECT count(*)::int FROM submissions s WHERE s.person_id = p.id) AS pipeline,
      (SELECT count(*)::int FROM resume_versions r WHERE r.person_id = p.id) AS resumes,
      (SELECT count(*)::int FROM placements pl WHERE pl.person_id = p.id) AS placements,
      (SELECT count(*)::int FROM payouts po WHERE po.person_id = p.id) AS payouts
    FROM persons p WHERE p.id = ANY($1)`, [ids]);
  return rows.map((r: any) => ({ ...r, blocked: r.placements || r.payouts ? 'has assignments or payouts: archive instead' : null }));
}

export async function deletePersons(ids: number[], opts: { userId?: number; reason?: string; blockFiles?: boolean } = {}): Promise<DeleteResult> {
  const preview = await deletePreview(ids);
  const kept = preview.filter((p) => p.blocked).map((p) => ({ id: p.id, name: p.full_name, why: p.blocked! }));
  const ok = preview.filter((p) => !p.blocked);
  if (!ok.length) return { deleted: 0, kept, files_removed: 0 };
  const okIds = ok.map((p) => p.id);
  const docs = await q(`SELECT d.storage_path, d.sha256, d.filename, p.full_name FROM documents d JOIN persons p ON p.id = d.person_id WHERE d.person_id = ANY($1)`, [okIds]);
  // a candidate who asked to be removed: keep no name, not even the file name (it often carries the name)
  const anonymous = /asked to be removed/i.test(opts.reason ?? '');
  const versions = await q(`SELECT file_path FROM resume_versions WHERE person_id = ANY($1) AND file_path IS NOT NULL`, [okIds]);
  const kyc = await q(`SELECT storage_path FROM person_kyc_documents WHERE person_id = ANY($1)`, [okIds]); // ID proofs etc. go with the person
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (opts.blockFiles) for (const d of docs) if (d.sha256) await client.query(`INSERT INTO blocked_files (sha256, reason, filename, person_name, blocked_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (sha256) DO NOTHING`,
      [d.sha256, opts.reason ?? 'deleted profile', anonymous ? null : d.filename, anonymous ? null : d.full_name, opts.userId ?? null]);
    await client.query('DELETE FROM documents WHERE person_id = ANY($1)', [okIds]);
    await client.query('UPDATE ai_usage SET person_id = NULL WHERE person_id = ANY($1)', [okIds]);
    await client.query('DELETE FROM persons WHERE id = ANY($1)', [okIds]);   // work history, skills, pipeline, resumes, bank details, duplicate pairs go with it
    for (const p of ok) await client.query(`INSERT INTO audit_log (user_id, entity, entity_id, action, diff) VALUES ($1, 'person', $2, 'delete', $3)`,
      [opts.userId ?? null, p.id, JSON.stringify({ name: p.full_name, reason: opts.reason ?? null, documents: p.documents, files_blocked: !!opts.blockFiles })]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  // the files themselves, once the records are gone (a file shared with another document is kept)
  let removed = 0;
  for (const f of [...docs.map((d) => d.storage_path), ...versions.map((v) => v.file_path), ...kyc.map((k) => k.storage_path)]) {
    if (!f) continue;
    const still = await q(`SELECT 1 FROM documents WHERE storage_path = $1 UNION ALL SELECT 1 FROM resume_versions WHERE file_path = $1 LIMIT 1`, [f]);
    if (still.length) continue;
    try { await deleteFile(f); removed++; } catch { /* already gone */ }
  }
  return { deleted: okIds.length, kept, files_removed: removed };
}


// ---------------------------------------------------------------- overriding "don't import again"
/** Fingerprints blocked when profiles were deleted, with how often an import has run into each since. */
export async function listBlockedFiles() {
  return q(`SELECT b.sha256, b.reason, b.filename, b.person_name, b.created_at, u.name AS blocked_by,
      (SELECT count(*)::int FROM documents d WHERE d.sha256 = b.sha256 AND d.outcome = 'blocked') AS times_skipped,
      (SELECT max(d.created_at) FROM documents d WHERE d.sha256 = b.sha256 AND d.outcome = 'blocked') AS last_skipped
    FROM blocked_files b LEFT JOIN users u ON u.id = b.blocked_by ORDER BY b.created_at DESC`);
}

/** Let these files be imported again. The skipped import rows say so, so nobody wonders why they were skipped. */
export async function unblockFiles(shas: string[] | 'all', userId?: number) {
  const rows = shas === 'all' ? await q('DELETE FROM blocked_files RETURNING sha256') : await q('DELETE FROM blocked_files WHERE sha256 = ANY($1) RETURNING sha256', [shas]);
  const list = rows.map((r) => r.sha256);
  if (list.length) {
    await q(`UPDATE documents SET error = 'Allowed again after this import: upload the file again or re-run the import to bring it in' WHERE sha256 = ANY($1) AND outcome = 'blocked'`, [list]);
    await q(`INSERT INTO audit_log (user_id, entity, entity_id, action, diff) VALUES ($1, 'blocked_files', 0, 'unblock', $2)`, [userId ?? null, JSON.stringify({ count: list.length })]);
  }
  return { unblocked: list.length };
}
