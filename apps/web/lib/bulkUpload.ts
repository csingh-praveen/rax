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

export interface BulkProgress { sent: number; total: number; failedChunks: number; jobId?: number }

/**
 * Create an import session and upload files in chunks (2 in parallel, each retried up to 3 times).
 * Parsing runs on the server while uploading continues; poll GET /imports/:id for results.
 */
export async function bulkUpload(files: PickedFile[], options: { source: string; ownerId?: string; requirementId?: string; sendConsent: boolean; folderName: string },
  onProgress: (p: BulkProgress) => void, signal?: { cancelled: boolean }): Promise<number> {
  const job = await api('/imports/upload-session', { body: { folder_name: options.folderName, source: options.source, owner_id: options.ownerId || undefined,
    requirement_id: options.requirementId || undefined, send_consent: options.sendConsent, total_files: files.length } });
  const chunks: PickedFile[][] = [];
  let cur: PickedFile[] = []; let bytes = 0;
  for (const f of files) {
    if (cur.length >= 20 || bytes + f.file.size > 8 * 1024 * 1024) { chunks.push(cur); cur = []; bytes = 0; }
    cur.push(f); bytes += f.file.size;
  }
  if (cur.length) chunks.push(cur);
  const p: BulkProgress = { sent: 0, total: files.length, failedChunks: 0, jobId: job.id };
  onProgress({ ...p });
  let next = 0;
  const worker = async () => {
    while (next < chunks.length && !signal?.cancelled) {
      const chunk = chunks[next++];
      const fd = new FormData();
      fd.append('meta', JSON.stringify(chunk.map((c) => ({ path: c.path, lastModified: c.file.lastModified }))));
      chunk.forEach((c) => fd.append('files', c.file, c.file.name));
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        try { await api(`/imports/${job.id}/files`, { form: fd }); ok = true; } catch { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
      }
      if (!ok) p.failedChunks++;
      p.sent += chunk.length;
      onProgress({ ...p });
    }
  };
  await Promise.all([worker(), worker()]);
  if (signal?.cancelled) await api(`/imports/${job.id}/cancel`, { body: {} });
  else await api(`/imports/${job.id}/complete`, { body: {} });
  return job.id;
}
