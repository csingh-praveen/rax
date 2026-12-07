import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
// @ts-ignore - no types published
import WordExtractor from 'word-extractor';

const run = promisify(execFile);
export interface Extracted { text: string; method: string; needsOcr?: boolean }

const LI = /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w\-%]+/gi;
/**
 * LinkedIn profile link stored in the file but not in its visible text: a clickable "LinkedIn" word in a DOCX or PDF,
 * a field code in an old .doc. Free and local, so a lookup (which costs credit) is only needed when there is truly none.
 */
export async function findLinkedInInFile(buf: Buffer, mime: string, filename = ''): Promise<string | null> {
  const name = filename.toLowerCase();
  const found: string[] = [];
  try {
    if (mime.includes('wordprocessingml') || name.endsWith('.docx')) {
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(buf);
      for (const f of Object.keys(zip.files).filter((n) => /^word\/(_rels\/.*\.rels|document\.xml|header\d*\.xml|footer\d*\.xml)$/.test(n))) {
        found.push(...((await zip.file(f)!.async('string')).match(LI) ?? []));
      }
    } else if (mime === 'application/pdf' || name.endsWith('.pdf')) {
      const pdf = await getDocumentProxy(new Uint8Array(buf));
      for (let i = 1; i <= Math.min(pdf.numPages, 4); i++) {
        const annots = await (await pdf.getPage(i)).getAnnotations();
        for (const a of annots) if (a.url && /linkedin\.com\/in\//i.test(a.url)) found.push(a.url);
      }
    }
  } catch { /* unreadable file: fall through to the raw scan */ }
  if (!found.length) { // .doc field codes, uncompressed PDFs, RTF: look at the raw bytes
    found.push(...(buf.toString('latin1').match(LI) ?? []), ...(buf.toString('utf16le').match(LI) ?? []));
  }
  const u = found.find((x) => !/linkedin\.com\/in\/(?:your|profile|username|name)\b/i.test(x));
  return u ? `https://www.linkedin.com/in/${u.split('/in/')[1].replace(/[%\/]+$/, '')}` : null;
}

let ocrAvailable: boolean | undefined;
/** Tesseract (and pdftoppm for PDFs) are optional; the Docker image installs both. */
export async function hasOcr() {
  if (ocrAvailable === undefined) {
    try { await run('tesseract', ['--version']); await run('pdftoppm', ['-v']).catch(() => undefined); ocrAvailable = true; } catch { ocrAvailable = false; }
  }
  return ocrAvailable;
}

/** OCR a scanned PDF (first 6 pages) or an image. */
async function ocr(buf: Buffer, kind: 'pdf' | 'image', ext: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rax-ocr-'));
  try {
    const input = path.join(dir, `in${ext}`);
    await fs.writeFile(input, buf);
    const images: string[] = [];
    if (kind === 'pdf') {
      await run('pdftoppm', ['-r', '200', '-l', '6', '-png', input, path.join(dir, 'p')], { timeout: 120000 });
      images.push(...(await fs.readdir(dir)).filter((f) => f.startsWith('p') && f.endsWith('.png')).sort().map((f) => path.join(dir, f)));
    } else images.push(input);
    const pages: string[] = [];
    for (const img of images) {
      const { stdout } = await run('tesseract', [img, 'stdout', '-l', 'eng', '--psm', '3'], { timeout: 120000, maxBuffer: 20 * 1024 * 1024 });
      pages.push(stdout);
    }
    return pages.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Extract plain text from a resume or document buffer. */
export async function extractTextFrom(buf: Buffer, mime: string, filename = ''): Promise<Extracted> {
  const name = filename.toLowerCase();
  const ext = path.extname(name) || '.bin';
  if (mime === 'application/pdf' || name.endsWith('.pdf')) {
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: true });
    const t = String(text ?? '').trim();
    if (t.length >= 40) return { text: t, method: 'pdf' };
    // Scanned PDF: no text layer
    if (await hasOcr()) { const o = await ocr(buf, 'pdf', '.pdf'); if (o.length >= 40) return { text: o, method: 'ocr' }; }
    return { text: t, method: 'pdf', needsOcr: true };
  }
  if (mime.includes('wordprocessingml') || name.endsWith('.docx')) {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return { text: value.trim(), method: 'docx' };
  }
  if (mime === 'application/msword' || name.endsWith('.doc')) {
    const doc = await new WordExtractor().extract(buf);
    return { text: String(doc.getBody()).trim(), method: 'doc' };
  }
  if (mime === 'application/rtf' || name.endsWith('.rtf')) {
    // strip RTF control words; good enough for text resumes
    const t = buf.toString('latin1').replace(/\\par[d]?/g, '\n').replace(/\{\\\*[^}]*\}/g, '').replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '');
    return { text: t.trim(), method: 'rtf' };
  }
  if (mime.startsWith('text/') || name.endsWith('.txt') || name.endsWith('.md')) {
    return { text: buf.toString('utf8').trim(), method: 'text' };
  }
  if (mime.startsWith('image/') || /\.(png|jpe?g|tiff?)$/.test(name)) {
    if (await hasOcr()) { const o = await ocr(buf, 'image', ext); if (o.length >= 40) return { text: o, method: 'ocr' }; }
    return { text: '', method: 'image', needsOcr: true };
  }
  return { text: '', method: 'unsupported' };
}
