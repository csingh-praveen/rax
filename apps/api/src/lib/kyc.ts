/**
 * Contractor KYC documents: identity (Aadhaar, PAN, passport, voter ID, driving licence), address proof,
 * education and experience certificates. Files are encrypted at rest; document numbers are kept encrypted
 * with a masked copy for display; every view, download and change is logged.
 */
import crypto from 'node:crypto';
import { q, one, insert } from '../db/index.js';
import { encrypt, decrypt } from './crypto.js';
import { saveFile, encryptStoredFile, readFile, deleteFile, sha256 } from './storage.js';

export const KYC_KINDS: Record<string, { label: string; group: 'identity' | 'address' | 'education' | 'other'; idProof?: boolean; addressProof?: boolean; number?: string }> = {
  aadhaar: { label: 'Aadhaar card', group: 'identity', idProof: true, addressProof: true, number: 'Aadhaar number' },
  pan: { label: 'PAN card', group: 'identity', number: 'PAN' },
  passport: { label: 'Passport', group: 'identity', idProof: true, addressProof: true, number: 'Passport number' },
  voter_id: { label: 'Voter ID', group: 'identity', idProof: true, addressProof: true, number: 'EPIC number' },
  driving_licence: { label: 'Driving licence', group: 'identity', idProof: true, addressProof: true, number: 'Licence number' },
  address_proof: { label: 'Address proof (other)', group: 'address', addressProof: true },
  education: { label: 'Education certificate', group: 'education' },
  experience: { label: 'Experience / relieving letter', group: 'education' },
  photo: { label: 'Photograph', group: 'other' },
  other: { label: 'Other document', group: 'other' },
};

export const MAX_KYC_BYTES = 10 * 1024 * 1024;

/** What the file really is, from its first bytes (not its name). */
export function sniffType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (buf.subarray(4, 12).toString('latin1').match(/^ftyp(heic|heix|mif1|heim|hevc)/)) return { mime: 'image/heic', ext: 'heic' };
  return null;
}

// Verhoeff check digit, used by Aadhaar numbers
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
export const verhoeffOk = (num: string) => { let c = 0; [...num].reverse().forEach((d, i) => { c = VD[c][VP[i % 8][Number(d)]]; }); return c === 0; };

/** Clean and check a document number; returns the value to store and how to show it. */
export function checkNumber(kind: string, raw?: string | null): { value: string | null; masked: string | null; error?: string } {
  const v = String(raw ?? '').trim().toUpperCase();
  if (!v) return { value: null, masked: null };
  const last = (s: string, n = 4) => s.slice(-n);
  switch (kind) {
    case 'aadhaar': {
      const d = v.replace(/[\s-]/g, '');
      if (!/^\d{12}$/.test(d)) return { value: null, masked: null, error: 'An Aadhaar number has 12 digits' };
      if (/^[01]/.test(d) || !verhoeffOk(d)) return { value: null, masked: null, error: 'This is not a valid Aadhaar number: check for a typo' };
      return { value: d, masked: `XXXX XXXX ${last(d)}` };
    }
    case 'pan': {
      const d = v.replace(/\s/g, '');
      if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(d)) return { value: null, masked: null, error: 'A PAN looks like ABCDE1234F' };
      return { value: d, masked: d }; // PAN is printed on invoices and TDS forms, so it is shown in full
    }
    case 'passport': {
      const d = v.replace(/\s/g, '');
      if (!/^[A-Z]\d{7}$/.test(d)) return { value: null, masked: null, error: 'An Indian passport number is a letter and 7 digits, like K1234567' };
      return { value: d, masked: `${d[0]}•••${last(d)}` };
    }
    case 'voter_id': {
      const d = v.replace(/\s/g, '');
      if (!/^[A-Z]{3}\d{7}$/.test(d)) return { value: null, masked: null, error: 'A voter ID (EPIC) number is 3 letters and 7 digits' };
      return { value: d, masked: `${d.slice(0, 3)}•••${last(d)}` };
    }
    default: {
      const d = v.replace(/\s+/g, ' ').slice(0, 40);
      return { value: d, masked: d.length > 4 ? `•••${last(d)}` : d };
    }
  }
}

export async function logKyc(action: string, personId: number, userId?: number | null, documentId?: number | null, detail?: string | null) {
  await q('INSERT INTO person_kyc_access (document_id, person_id, user_id, action, detail) VALUES ($1, $2, $3, $4, $5)', [documentId ?? null, personId, userId ?? null, action, detail ?? null]);
}

/** Tick ID proof / PAN on the person's current and upcoming placements. */
async function tickOnboarding(personId: number, kind: string) {
  const keys = [KYC_KINDS[kind]?.idProof && 'id_proof', kind === 'pan' && 'pan'].filter(Boolean) as string[];
  for (const k of keys) {
    await q(`UPDATE placements SET onboarding = jsonb_set(coalesce(onboarding, '{}'::jsonb), $2, 'true'::jsonb)
      WHERE person_id = $1 AND status IN ('upcoming', 'active')`, [personId, `{${k}}`]);
  }
}

export interface KycUpload { kind: string; title?: string; number?: string; valid_to?: string; notes?: string; filename: string; buf: Buffer }

export async function addKycDocument(personId: number, u: KycUpload, userId?: number) {
  if (!KYC_KINDS[u.kind]) throw new Error('Choose the type of document');
  if (!u.buf?.length) throw new Error('Choose a file');
  if (u.buf.length > MAX_KYC_BYTES) throw new Error('The file is larger than 10 MB');
  const type = sniffType(u.buf);
  if (!type) throw new Error('Upload a PDF or a photo (JPG, PNG, WEBP or HEIC)');
  const num = checkNumber(u.kind, u.number);
  if (num.error) throw new Error(num.error);
  const person = await one('SELECT id, pan FROM persons WHERE id = $1', [personId]);
  if (!person) throw new Error('Contractor not found');
  const validTo = u.valid_to && /^\d{4}-\d{2}-\d{2}$/.test(u.valid_to) ? u.valid_to : null;
  const name = u.filename?.trim() || `${u.kind}.${type.ext}`;
  const path = await saveFile(`kyc/${personId}`, `${crypto.randomBytes(6).toString('hex')}.${type.ext}`, u.buf); // no personal details in the file name on disk
  await encryptStoredFile(path);
  const doc = await insert('person_kyc_documents', {
    person_id: personId, kind: u.kind, title: u.title?.trim().slice(0, 200) || null,
    doc_number_enc: num.value ? encrypt(num.value) : null, doc_number_masked: num.masked,
    valid_to: validTo, filename: name.slice(-200), mime: type.mime, size_bytes: u.buf.length, sha256: sha256(u.buf), storage_path: path,
    notes: u.notes?.trim().slice(0, 500) || null, uploaded_by: userId ?? null,
  });
  await logKyc('upload', personId, userId, doc.id, KYC_KINDS[u.kind].label);
  await tickOnboarding(personId, u.kind);
  // the PAN on the profile is used for TDS; fill it in if it is missing, flag it if it differs
  let note: string | undefined;
  if (u.kind === 'pan' && num.value) {
    if (!person.pan) await q('UPDATE persons SET pan = $2 WHERE id = $1', [personId, num.value]);
    else if (String(person.pan).toUpperCase() !== num.value) note = `The PAN on this card (${num.value}) differs from the one on the profile (${String(person.pan).toUpperCase()}). Check which is right.`;
  }
  return { ...publicDoc(doc), note };
}

const publicDoc = (d: any) => { const { doc_number_enc, storage_path, sha256: _s, ...rest } = d; return { ...rest, has_number: !!doc_number_enc, label: KYC_KINDS[d.kind]?.label ?? d.kind }; };

export async function listKyc(personId: number) {
  const docs = await q(`SELECT d.*, u.name AS uploaded_by_name, v.name AS verified_by_name FROM person_kyc_documents d
    LEFT JOIN users u ON u.id = d.uploaded_by LEFT JOIN users v ON v.id = d.verified_by WHERE d.person_id = $1 ORDER BY d.uploaded_at DESC`, [personId]);
  const have = new Set(docs.map((d: any) => d.kind));
  const list = docs.map(publicDoc);
  return {
    documents: list,
    summary: {
      id_proof: docs.some((d: any) => KYC_KINDS[d.kind]?.idProof),
      address_proof: docs.some((d: any) => KYC_KINDS[d.kind]?.addressProof),
      pan: have.has('pan'), aadhaar: have.has('aadhaar'), education: have.has('education'),
      expiring: list.filter((d: any) => d.valid_to && new Date(d.valid_to) < new Date(Date.now() + 60 * 864e5)).map((d: any) => ({ id: d.id, label: d.label, valid_to: d.valid_to })),
    },
    kinds: Object.entries(KYC_KINDS).map(([k, v]) => ({ kind: k, ...v })),
  };
}

export async function kycFile(docId: number, personId: number, userId: number | undefined, action: 'view' | 'download') {
  const d = await one('SELECT * FROM person_kyc_documents WHERE id = $1 AND person_id = $2', [docId, personId]);
  if (!d) return null;
  await logKyc(action, personId, userId, docId, d.filename);
  return { buf: await readFile(d.storage_path), mime: d.mime ?? 'application/octet-stream', filename: d.filename };
}

export async function revealNumber(docId: number, personId: number, userId?: number) {
  const d = await one('SELECT doc_number_enc FROM person_kyc_documents WHERE id = $1 AND person_id = $2', [docId, personId]);
  if (!d?.doc_number_enc) return null;
  await logKyc('reveal_number', personId, userId, docId);
  return decrypt(d.doc_number_enc);
}

export async function updateKyc(docId: number, personId: number, b: any, userId?: number) {
  const d = await one('SELECT * FROM person_kyc_documents WHERE id = $1 AND person_id = $2', [docId, personId]);
  if (!d) throw new Error('Document not found');
  const set: Record<string, any> = {};
  if (b.title !== undefined) set.title = String(b.title ?? '').trim().slice(0, 200) || null;
  if (b.notes !== undefined) set.notes = String(b.notes ?? '').trim().slice(0, 500) || null;
  if (b.valid_to !== undefined) set.valid_to = b.valid_to && /^\d{4}-\d{2}-\d{2}$/.test(b.valid_to) ? b.valid_to : null;
  if (b.number !== undefined) {
    const n = checkNumber(d.kind, b.number);
    if (n.error) throw new Error(n.error);
    set.doc_number_enc = n.value ? encrypt(n.value) : null; set.doc_number_masked = n.masked;
  }
  if (b.verified !== undefined) { set.verified_by = b.verified ? userId ?? null : null; set.verified_at = b.verified ? new Date() : null; }
  const keys = Object.keys(set);
  if (!keys.length) return publicDoc(d);
  const r = await one(`UPDATE person_kyc_documents SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')} WHERE id = $1 AND person_id = $2 RETURNING *`, [docId, personId, ...keys.map((k) => set[k])]);
  await logKyc(b.verified !== undefined ? (b.verified ? 'verify' : 'unverify') : 'update', personId, userId, docId, keys.filter((k) => !k.startsWith('doc_number_enc')).join(', '));
  return publicDoc(r);
}

export async function deleteKyc(docId: number, personId: number, userId?: number) {
  const d = await one('DELETE FROM person_kyc_documents WHERE id = $1 AND person_id = $2 RETURNING storage_path, filename, kind', [docId, personId]);
  if (!d) return null;
  await deleteFile(d.storage_path).catch(() => {});
  await logKyc('delete', personId, userId, null, `${KYC_KINDS[d.kind]?.label ?? d.kind}: ${d.filename}`);
  return { ok: true };
}

export async function kycLog(personId: number) {
  return q(`SELECT a.action, a.detail, a.at, u.name AS user_name, d.kind FROM person_kyc_access a
    LEFT JOIN users u ON u.id = a.user_id LEFT JOIN person_kyc_documents d ON d.id = a.document_id
    WHERE a.person_id = $1 ORDER BY a.at DESC LIMIT 200`, [personId]);
}
