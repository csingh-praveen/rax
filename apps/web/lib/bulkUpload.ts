'use client';
import { api } from './api';

export const SUPPORTED = /\.(pdf|docx?|txt|rtf|png|jpe?g|tiff?)$/i;
export interface PickedFile { file: File; path: string }

const skip = (name: string) => name.startsWith('.') || name.startsWith('~$') || name === 'Thumbs.db';

/** Files from an <input webkitdirectory> or a multi-file input. */
export function fromInput(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).filter((f) => !skip(f.name)).map((f) => ({ file: f, path: (f as any).webkitRelativePath || f.name }));
}

/** Files (and whole folders, recursively) dropped onto the page. */
export async function fromDrop(dt: DataTransfer): Promise<PickedFile[]> {
  const out: PickedFile[] = [];
  const entries = Array.from(dt.items ?? []).map((i) => (i as any).webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return Array.from(dt.files).filter((f) => !skip(f.name)).map((f) => ({ file: f, path: f.name }));
  const walk = async (entry: any, prefix: string): Promise<void> => {
    if (skip(entry.name)) return;
    if (entry.isFile) {
      const file: File = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, path: `${prefix}${entry.name}` });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) { // readEntries returns at most ~100 entries per call
        const batch: any[] = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const e of batch) await walk(e, `${prefix}${entry.name}/`);
      }
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

export interface BulkProgress { sent: number; total: number; failedChunks: number; jobId?: number; failedFiles?: PickedFile[]; waiting?: string; lastError?: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Retry while the server is busy or restarting (502/503/504/500 from the proxy, network errors). Gives up after ~3 minutes. */
async function patient<T>(fn: () => Promise<T>, onWait?: (msg: string) => void, waits = [2, 4, 8, 15, 30, 30, 30, 30, 30]): Promise<T> {
  let last: any;
  for (let i = 0; i <= waits.length; i++) {
    try { const r = await fn(); onWait?.(''); return r; } catch (e: any) {
      last = e;
      if (e?.status && e.status < 500 && e.status !== 408 && e.status !== 429) throw e; // a real answer from the API: don't hammer it
      if (i === waits.length) break;
      onWait?.(`Server busy, retrying in ${waits[i]} s…`);
      await sleep(waits[i] * 1000);
    }
  }
  throw last;
}

/**
 * Create an import session and upload files in chunks (2 in parallel). Each chunk is retried patiently, failed chunks get a
 * second pass at the end, and anything that still fails is reported file by file so it can be sent again.
 * Parsing runs on the server while uploading continues; poll GET /imports/:id for results.
 */
export async function bulkUpload(files: PickedFile[], options: { source: string; ownerId?: string; requirementId?: string; sendConsent: boolean; folderName: string; useAi?: boolean; allowBlocked?: boolean },
  onProgress: (p: BulkProgress) => void, signal?: { cancelled: boolean }): Promise<number> {
  const p: BulkProgress = { sent: 0, total: files.length, failedChunks: 0, failedFiles: [] };
  const wait = (msg: string) => { p.waiting = msg; onProgress({ ...p }); };
  const job = await patient(() => api('/imports/upload-session', { body: { folder_name: options.folderName, source: options.source, owner_id: options.ownerId || undefined,
    requirement_id: options.requirementId || undefined, send_consent: options.sendConsent, total_files: files.length, use_ai: options.useAi === true, allow_blocked: options.allowBlocked === true } }), wait);
  p.jobId = job.id;
  const chunks: PickedFile[][] = [];
  let cur: PickedFile[] = []; let bytes = 0;
  for (const f of files) {
    if (cur.length && (cur.length >= 20 || bytes + f.file.size > 8 * 1024 * 1024)) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push(f); bytes += f.file.size;
  }
  if (cur.length) chunks.push(cur);
  onProgress({ ...p });
  const send = (chunk: PickedFile[]) => {
    const fd = new FormData();
    fd.append('meta', JSON.stringify(chunk.map((c) => ({ path: c.path, lastModified: c.file.lastModified }))));
    chunk.forEach((c) => fd.append('files', c.file, c.file.name));
    return api(`/imports/${job.id}/files`, { form: fd });
  };
  const failed: PickedFile[][] = [];
  let next = 0;
  const worker = async () => {
    while (next < chunks.length && !signal?.cancelled) {
      const chunk = chunks[next++];
      try { await patient(() => send(chunk), wait, [2, 5, 10, 20]); } catch (e: any) { failed.push(chunk); p.lastError = e?.message; }
      p.sent += chunk.length;
      onProgress({ ...p });
    }
  };
  await Promise.all([worker(), worker()]);
  // second pass, one file at a time, for whatever failed (a single bad or huge file must not sink its neighbours)
  for (const f of failed.flat()) {
    if (signal?.cancelled) break;
    try { await patient(() => send([f]), wait, [5, 15, 30]); } catch (e: any) { p.failedFiles!.push(f); p.lastError = e?.message; }
  }
  p.failedChunks = p.failedFiles!.length ? 1 : 0;
  p.waiting = '';
  onProgress({ ...p });
  if (signal?.cancelled) await patient(() => api(`/imports/${job.id}/cancel`, { body: {} }));
  else await patient(() => api(`/imports/${job.id}/complete`, { body: {} }), wait);
  return job.id;
}
