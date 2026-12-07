import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
// @ts-ignore - no types published
import WordExtractor from 'word-extractor';

export interface Extracted { text: string; method: string; needsOcr?: boolean }

/** Extract plain text from a resume or document buffer. */
export async function extractTextFrom(buf: Buffer, mime: string, filename = ''): Promise<Extracted> {
  const name = filename.toLowerCase();
  if (mime === 'application/pdf' || name.endsWith('.pdf')) {
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: true });
    const t = String(text ?? '').trim();
    // Scanned PDFs have no text layer: flag for OCR rather than guessing
    return { text: t, method: 'pdf', needsOcr: t.length < 40 };
  }
  if (mime.includes('wordprocessingml') || name.endsWith('.docx')) {
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return { text: value.trim(), method: 'docx' };
  }
  if (mime === 'application/msword' || name.endsWith('.doc')) {
    const doc = await new WordExtractor().extract(buf);
    return { text: String(doc.getBody()).trim(), method: 'doc' };
  }
  if (mime.startsWith('text/') || name.endsWith('.txt') || name.endsWith('.md')) {
    return { text: buf.toString('utf8').trim(), method: 'text' };
  }
  if (mime.startsWith('image/')) {
    // OCR hook: plug in Tesseract/PaddleOCR here. Until then images go to the review queue.
    return { text: '', method: 'image', needsOcr: true };
  }
  return { text: '', method: 'unsupported' };
}
