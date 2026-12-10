import { q, one, update } from '../db/index.js';
import { processDocument, type IngestOptions } from './ingest.js';
import { withAiContext } from './aiUsage.js';
import { recordError } from './errlog.js';

/**
 * Bulk import processor. Files are staged quickly while the browser uploads them; this loop parses them in
 * the background, in batches, so a folder of thousands of resumes never blocks a request.
 */
const running = new Set<number>();

export async function jobCounts(jobId: number) {
  const rows = await q(`SELECT status, outcome, count(*)::int AS n FROM documents WHERE import_job_id = $1 GROUP BY status, outcome`, [jobId]);
  const c = { found: 0, pending: 0, processed: 0, review: 0, duplicate: 0, failed: 0, created: 0, merged: 0, attached: 0 };
  for (const r of rows) {
    c.found += r.n;
    if (r.status === 'pending' || r.status === 'processing') c.pending += r.n;
    else (c as any)[r.status] += r.n;
    if (r.outcome && r.outcome in c) (c as any)[r.outcome] += r.n;
  }
  return c;
}

function optsFor(job: any): IngestOptions {
  return {
    source: job.kind === 'drive' ? 'drive' : job.kind === 'local' ? 'local' : 'upload', importJobId: job.id,
    ownerId: job.options?.ownerId ?? job.created_by ?? undefined, sourceLabel: job.options?.sourceLabel,
    sendConsent: job.options?.sendConsent === true, requirementId: job.options?.requirementId ?? undefined,
    useAi: job.options?.useAi === true ? true : undefined,
  };
}

/** Process every pending document of a job. Safe to call repeatedly: one loop per job per process. */
export async function processImportJob(jobId: number) {
  if (running.has(jobId)) return;
  running.add(jobId);
  try {
    for (;;) {
      const job = await one('SELECT * FROM import_jobs WHERE id = $1', [jobId]);
      if (!job || job.status === 'cancelled') return;
      // claim a batch (SKIP LOCKED lets several API instances share the work)
      const batch = await q(`UPDATE documents SET status = 'processing', processing_started_at = now() WHERE id IN (
          SELECT id FROM documents WHERE import_job_id = $1 AND status = 'pending' ORDER BY (variant = 'repurposed') NULLS FIRST, id LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING id`, [jobId]);
      if (!batch.length) {
        const stillUploading = job.status === 'uploading' && !job.options?.uploadComplete;
        const inFlight = await one(`SELECT 1 FROM documents WHERE import_job_id = $1 AND status = 'processing' LIMIT 1`, [jobId]);
        if (!stillUploading && !inFlight) {
          await update('import_jobs', jobId, { status: 'done', counts: await jobCounts(jobId), finished_at: new Date() });
          // refresh planner statistics after a large load so searches stay fast straight away
          await q('ANALYZE persons'); await q('ANALYZE person_skills'); await q('ANALYZE documents');
          // look for duplicates among the people this import created or updated
          const { startTask } = await import('./tasks.js');
          await startTask('quality_scan', { importJobId: jobId, ai: job?.options?.useAi === true || await (await import('./llm.js')).aiOnImport() }).catch(() => undefined);
          await startTask('dedupe_scan', { importJobId: jobId, ai: job?.options?.useAi === true ? true : undefined }).catch(() => undefined);
        }
        else await update('import_jobs', jobId, { counts: await jobCounts(jobId) });
        return;
      }
      if (job.status !== 'uploading') await update('import_jobs', jobId, { status: 'running' });
      const opts = optsFor(job);
      for (const d of batch) {
        try { await withAiContext({ source: 'import', import_job_id: jobId }, () => processDocument(d.id, opts)); }
        catch (e: any) { // one unreadable file must not stop the import
          await q(`UPDATE documents SET status = 'failed', error = $2 WHERE id = $1`, [d.id, String(e?.message ?? e).slice(0, 300)]);
          void recordError(`import ${jobId} file ${d.id}`, e);
        }
        await new Promise((r) => setImmediate(r)); // keep the API responsive while a big import runs
      }
      await update('import_jobs', jobId, { counts: await jobCounts(jobId) });
    }
  } catch (e: any) {
    void recordError(`import ${jobId}`, e);
    await update('import_jobs', jobId, { error: String(e?.message ?? e).slice(0, 500) }).catch(() => undefined);
  } finally {
    running.delete(jobId);
  }
}

/** Worker tick: recover work after a restart and finish anything left pending. */
export async function resumeImports() {
  // an upload whose browser tab closed (or lost its connection) before saying "complete": finish it with what arrived
  await q(`UPDATE import_jobs j SET status = 'running', options = j.options || '{"uploadComplete": true, "autoCompleted": true}'::jsonb
    WHERE j.status = 'uploading' AND j.created_at < now() - interval '20 minutes'
      AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.import_job_id = j.id AND d.created_at > now() - interval '20 minutes')`);
  for (const j of await q(`SELECT id FROM import_jobs WHERE status = 'running' AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.import_job_id = import_jobs.id AND d.status IN ('pending','processing'))`)) void processImportJob(j.id);
  await q(`UPDATE documents SET status = 'pending' WHERE status = 'processing' AND processing_started_at < now() - interval '10 minutes'`);
  const jobs = await q(`SELECT DISTINCT d.import_job_id AS id FROM documents d JOIN import_jobs j ON j.id = d.import_job_id
    WHERE d.status = 'pending' AND j.status NOT IN ('cancelled','failed')`);
  for (const j of jobs) void processImportJob(j.id);
}
