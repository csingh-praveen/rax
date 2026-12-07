import crypto from 'node:crypto';

// AES-256-GCM for bank account numbers and PAN at rest. Set DATA_KEY (32+ chars) in production.
const key = crypto.createHash('sha256').update(process.env.DATA_KEY ?? 'dev-data-key-change-me').digest();

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function decrypt(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

export const mask = (s?: string | null) => (s ? `••••${s.slice(-4)}` : null);

/** Encrypt a whole file buffer (sensitive documents at rest). Layout: 'RAXE1' | iv(12) | tag(16) | ciphertext. */
export function encryptBuffer(buf: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from('RAXE1'), iv, c.getAuthTag(), enc]);
}
export function decryptBuffer(buf: Buffer): Buffer {
  if (buf.subarray(0, 5).toString() !== 'RAXE1') return buf;
  const iv = buf.subarray(5, 17), tag = buf.subarray(17, 33);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(33)), d.final()]);
}
