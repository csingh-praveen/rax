import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

/** Local-disk storage. Swap for an S3/MinIO adapter by keeping the same three functions. */
export const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

export async function saveFile(folder: string, filename: string, buf: Buffer): Promise<string> {
  const safe = filename.replace(/[^\w.\- ]+/g, '_').slice(-120);
  const rel = path.join(folder, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${safe}`);
  const abs = path.join(config.storageDir, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, buf);
  return rel;
}

export async function readFile(rel: string): Promise<Buffer> {
  const abs = path.resolve(config.storageDir, rel);
  if (!abs.startsWith(config.storageDir)) throw new Error('bad path');
  return fs.readFile(abs);
}

export function mimeFromName(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return ({
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc': 'application/msword',
    '.txt': 'text/plain',
    '.rtf': 'application/rtf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.csv': 'text/csv',
  } as Record<string, string>)[ext] ?? 'application/octet-stream';
}
