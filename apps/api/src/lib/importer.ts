import fs from 'node:fs/promises';
import path from 'node:path';
import { drive as driveApi, type drive_v3 } from '@googleapis/drive';
import { GoogleAuth } from 'google-auth-library';
import { config } from '../config.js';
import { one, update, q } from '../db/index.js';
import { ingestFile, type IngestResult } from './ingest.js';
import { withAiContext } from './aiUsage.js';
import { mimeFromName } from './storage.js';

const SUPPORTED = /\.(pdf|docx?|txt|rtf|png|jpe?g)$/i;
const GOOGLE_DOC = 'application/vnd.google-apps.document';
const FOLDER = 'application/vnd.google-apps.folder';

type Counts = Record<'found' | 'processed' | 'created' | 'merged' | 'review' | 'duplicate' | 'failed' | 'skipped', number>;
const emptyCounts = (): Counts => ({ found: 0, processed: 0, created: 0, merged: 0, review: 0, duplicate: 0, failed: 0, skipped: 0 });

function tally(c: Counts, r: IngestResult) {
  if (r.status === 'duplicate') c.duplicate++;
  else if (r.status === 'failed') c.failed++;
  else if (r.status === 'review') c.review++;
  else c.processed++;
  if (r.created) c.created++;
  else if (r.personId && r.status !== 'duplicate') c.merged++;
}

export function driveClient(): drive_v3.Drive {
  const scopes = ['https://www.googleapis.com/auth/drive.readonly'];
  let auth: GoogleAuth;
  if (config.google.serviceAccountJson) auth = new GoogleAuth({ credentials: JSON.parse(config.google.serviceAccountJson), scopes });
  else if (config.google.serviceAccountFile) auth = new GoogleAuth({ keyFile: config.google.serviceAccountFile, scopes });
  else throw new Error('Google Drive is not configured: set GOOGLE_DRIVE_KEY_JSON or GOOGLE_SERVICE_ACCOUNT_FILE and share the folder with the service account email');
  return driveApi({ version: 'v3', auth });
}

/** Accepts a folder id or a full Drive folder URL. */
export const folderIdFrom = (ref: string) => ref.match(/folders\/([\w-]+)/)?.[1] ?? ref.trim();

async function* walkDrive(drive: drive_v3.Drive, folderId: string, prefix = ''): AsyncGenerator<{ file: drive_v3.Schema$File; path: string; folderIds: string[] }> {
  let pageToken: string | undefined;
  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`, pageSize: 200, pageToken,
      fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, size)', supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    const { ORIGINALS_DIR } = await import('./folders.js');
    const files = [...(res.data.files ?? [])].sort((a, b) => Number(b.mimeType === FOLDER && ORIGINALS_DIR.test(b.name ?? '')) - Number(a.mimeType === FOLDER && ORIGINALS_DIR.test(a.name ?? '')));
    for (const f of files) {
      if (f.mimeType === FOLDER) yield* walkDrive(drive, f.id!, `${prefix}${f.name}/`);
      else yield { file: f, path: prefix, folderIds: [folderId] };
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);
}

async function downloadDrive(drive: drive_v3.Drive, f: drive_v3.Schema$File): Promise<{ buf: Buffer; name: string; mime: string } | null> {
  if (f.mimeType === GOOGLE_DOC) {
    const res = await drive.files.export({ fileId: f.id!, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, { responseType: 'arraybuffer' });
    return { buf: Buffer.from(res.data as ArrayBuffer), name: `${f.name}.docx`, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  }
  if (!SUPPORTED.test(f.name ?? '')) return null;
  const res = await drive.files.get({ fileId: f.id!, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
  return { buf: Buffer.from(res.data as ArrayBuffer), name: f.name!, mime: f.mimeType ?? mimeFromName(f.name!) };
}

async function* walkLocal(root: string, rel = ''): AsyncGenerator<{ abs: string; name: string; path: string }> {
  const { ORIGINALS_DIR } = await import('./folders.js');
  const entries = (await fs.readdir(path.join(root, rel), { withFileTypes: true }))
    .sort((a, b) => Number(b.isDirectory() && ORIGINALS_DIR.test(b.name)) - Number(a.isDirectory() && ORIGINALS_DIR.test(a.name)));
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) yield* walkLocal(root, path.join(rel, e.name));
    else yield { abs: path.join(root, rel, e.name), name: e.name, path: rel ? rel.split(path.sep).join('/') + '/' : '' };
  }
}

/** Run an import job end to end (drive or local folder). Safe to re-run: duplicate files are skipped by hash. */
export async function runImportJob(jobId: number) {
  return withAiContext({ source: 'import', import_job_id: jobId }, () => runImportJobInner(jobId));
}
async function runImportJobInner(jobId: number) {
  const job = await one('SELECT * FROM import_jobs WHERE id = $1', [jobId]);
  if (!job) throw new Error('import job not found');
  await update('import_jobs', jobId, { status: 'running', error: null });
  const counts = emptyCounts();
  const opts = { importJobId: jobId, ownerId: job.created_by ?? undefined, sendConsent: job.options?.sendConsent === true, sourceLabel: job.options?.sourceLabel, useAi: job.options?.useAi === true ? true : undefined };
  const flush = () => update('import_jobs', jobId, { counts });
  try {
    if (job.kind === 'drive') {
      const drive = driveClient();
      const folderId = folderIdFrom(job.folder_ref);
      const start = await drive.changes.getStartPageToken({ supportsAllDrives: true });
      for await (const { file, path: p } of walkDrive(drive, folderId)) {
        counts.found++;
        const dl = await downloadDrive(drive, file);
        if (!dl) { counts.skipped++; continue; }
        tally(counts, await ingestFile(dl.buf, dl.name, { ...opts, source: 'drive', sourceRef: file.id!, sourcePath: p }, dl.mime));
        if (counts.found % 10 === 0) await flush();
      }
      await update('import_jobs', jobId, { changes_token: start.data.startPageToken });
    } else if (job.kind === 'local') {
      const root = path.resolve(config.importRoot, job.folder_ref ?? '');
      if (!root.startsWith(config.importRoot)) throw new Error('Folder must be inside IMPORT_ROOT');
      for await (const f of walkLocal(root)) {
        counts.found++;
        if (!SUPPORTED.test(f.name)) { counts.skipped++; continue; }
        tally(counts, await ingestFile(await fs.readFile(f.abs), f.name, { ...opts, source: 'local', sourceRef: f.abs, sourcePath: f.path }));
        if (counts.found % 10 === 0) await flush();
      }
    }
    await update('import_jobs', jobId, { status: 'done', counts, finished_at: new Date() });
    const { startTask } = await import('./tasks.js');
    await startTask('dedupe_scan', { importJobId: jobId, ai: job.options?.useAi === true ? true : undefined }).catch(() => undefined); // links repurposed resumes to originals first
  } catch (e: any) {
    await update('import_jobs', jobId, { status: 'failed', counts, error: String(e?.message ?? e).slice(0, 500), finished_at: new Date() });
  }
  return one('SELECT * FROM import_jobs WHERE id = $1', [jobId]);
}

/** Incremental Drive sync using the Changes API: re-processes new or edited files only. */
export async function syncDriveJob(jobId: number) {
  const job = await one('SELECT * FROM import_jobs WHERE id = $1', [jobId]);
  if (!job || job.kind !== 'drive' || !job.changes_token) return;
  const drive = driveClient();
  const known = new Set((await q(`SELECT DISTINCT source_ref FROM documents WHERE import_job_id = $1`, [jobId])).map((r) => r.source_ref));
  let token: string | undefined = job.changes_token;
  const counts = { ...emptyCounts(), ...(job.counts ?? {}) } as Counts;
  while (token) {
    const res: any = await drive.changes.list({ pageToken: token, fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,parents))', supportsAllDrives: true, includeItemsFromAllDrives: true });
    for (const ch of res.data.changes ?? []) {
      if (ch.removed || !ch.file || ch.file.mimeType === FOLDER) continue;
      // Only files already part of this import, or placed directly in its root folder
      if (!known.has(ch.fileId) && !(ch.file.parents ?? []).includes(folderIdFrom(job.folder_ref))) continue;
      const dl = await downloadDrive(drive, ch.file);
      if (!dl) continue;
      counts.found++;
      tally(counts, await ingestFile(dl.buf, dl.name, { importJobId: jobId, source: 'drive', sourceRef: ch.fileId }, dl.mime));
    }
    if (res.data.newStartPageToken) { await update('import_jobs', jobId, { changes_token: res.data.newStartPageToken, counts }); break; }
    token = res.data.nextPageToken;
  }
}

/** Drive / server-folder imports run one after another, so several folders started together don't compete. */
let queue: Promise<unknown> = Promise.resolve();
export function queueImport(id: number) {
  queue = queue.then(() => runImportJob(id)).catch((e) => console.error(`import ${id}`, e));
  return queue;
}
