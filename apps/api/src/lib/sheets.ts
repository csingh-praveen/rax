/**
 * Reading spreadsheets without a heavy library: every sheet of an .xlsx (cached values of formulas included),
 * .xls through LibreOffice, and CSV. Cells keep their type: numbers stay numbers, so dates can be recognised.
 */
import JSZip from 'jszip';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sofficePath } from './office.js';

export type Cell = string | number | null;
export interface Sheet { name: string; rows: Cell[][] }

const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#10;/g, '\n').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
const colIndex = (ref: string) => ref.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

/** All sheets of an .xlsx, in workbook order. */
export async function readXlsx(buf: Buffer): Promise<{ sheets: Sheet[]; date1904: boolean }> {
  const zip = await JSZip.loadAsync(buf);
  const wb = await zip.file('xl/workbook.xml')?.async('string') ?? '';
  const rels = await zip.file('xl/_rels/workbook.xml.rels')?.async('string') ?? '';
  const sst = zip.file('xl/sharedStrings.xml') ? [...(await zip.file('xl/sharedStrings.xml')!.async('string')).matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))) : [];
  const targets = new Map([...rels.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1], m[2].replace(/^\/?(xl\/)?/, 'xl/')]));
  const list = [...wb.matchAll(/<sheet\b[^>]*name="([^"]*)"[^>]*r:id="([^"]+)"/g)].map((m) => ({ name: unesc(m[1]), path: targets.get(m[2]) ?? '' }));
  if (!list.length) for (const f of Object.keys(zip.files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort()) list.push({ name: f, path: f });
  const sheets: Sheet[] = [];
  for (const s of list) {
    const xml = zip.file(s.path) ? await zip.file(s.path)!.async('string') : '';
    const rows: Cell[][] = [];
    for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const r = Number(/\br="(\d+)"/.exec(row[1])?.[1] ?? rows.length + 1) - 1;
      const out: Cell[] = [];
      for (const c of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\br="([A-Z]+)\d+"/.exec(c[1])?.[1];
        const col = ref ? colIndex(ref) : out.length;
        const t = /\bt="(\w+)"/.exec(c[1])?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(c[2] ?? '')?.[1];
        let val: Cell = null;
        if (t === 's') val = sst[Number(v)] ?? '';
        else if (t === 'inlineStr') val = unesc([...(c[2] ?? '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
        else if (t === 'str' || t === 'e') val = v != null ? unesc(v) : null;
        else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else if (v != null && v !== '') val = Number(v);
        out[col] = val;
      }
      rows[r] = Array.from(out, (x) => (x === undefined ? null : x));
    }
    sheets.push({ name: s.name, rows: Array.from(rows, (x) => x ?? []) });
  }
  return { sheets, date1904: /date1904="(1|true)"/.test(wb) };
}

export function readCsv(text: string): Cell[][] {
  const rows: Cell[][] = []; let row: Cell[] = [], cell = '', quoted = false;
  const push = () => { const t = cell.trim(); row.push(t === '' ? null : /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : cell); cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; continue; }
    if (ch === '"') quoted = true; else if (ch === ',') push(); else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; push(); rows.push(row); row = []; } else cell += ch;
  }
  if (cell || row.length) { push(); rows.push(row); }
  return rows;
}

/** Old binary .xls (and .ods): converted to .xlsx by LibreOffice. */
export async function convertToXlsx(buf: Buffer, ext: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'rax-xls-'));
  try {
    const src = join(dir, `in.${ext}`);
    await writeFile(src, buf);
    await new Promise<void>((res, rej) => execFile(sofficePath() ?? 'soffice', ['--headless', '--convert-to', 'xlsx', '--outdir', dir, src], { timeout: 90_000 }, (e) => (e ? rej(new Error('This spreadsheet could not be opened (LibreOffice is needed for .xls files)')) : res())));
    return await readFile(join(dir, 'in.xlsx'));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Any spreadsheet file -> sheets. */
export async function readSpreadsheet(buf: Buffer, filename: string): Promise<{ sheets: Sheet[]; date1904: boolean }> {
  const ext = (/\.(\w+)$/.exec(filename)?.[1] ?? '').toLowerCase();
  if (ext === 'csv' || ext === 'txt') return { sheets: [{ name: filename, rows: readCsv(buf.toString('utf8').replace(/^﻿/, '')) }], date1904: false };
  if (ext === 'xls' || ext === 'ods') return readXlsx(await convertToXlsx(buf, ext));
  return readXlsx(buf);
}

/** Excel serial day number -> yyyy-mm-dd (1900 system, with its 1900-02-29 quirk; or 1904). */
export function excelDate(n: number, date1904 = false): string | null {
  if (!Number.isFinite(n) || n < 1 || n > 2958465) return null;
  const ms = date1904 ? Date.UTC(1904, 0, 1) + Math.floor(n) * 864e5 : Date.UTC(1899, 11, 30) + Math.floor(n) * 864e5;
  return new Date(ms).toISOString().slice(0, 10);
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
/** A date written as text: 2026-11-02, 02/11/2026 (day first), 02-Nov-2026, 2 Nov 2026, Nov 2, 2026. */
export function textDate(s: string): string | null {
  const t = String(s).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(t);
  if (m) return ymd(year(+m[3]), +m[2], +m[1]);
  m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{2,4})/.exec(t);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) return ymd(year(+m[3]), MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
  m = /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})/.exec(t);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return ymd(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
  return null;
}
const year = (y: number) => (y < 100 ? 2000 + y : y);
function ymd(y: number, mo: number, d: number): string | null {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 ? dt.toISOString().slice(0, 10) : null;
}
/** A cell that holds a date: an Excel serial in a plausible range, or date text. */
export function cellDate(c: Cell, date1904 = false): string | null {
  if (typeof c === 'number') return c > 36000 && c < 73000 ? excelDate(c, date1904) : null;
  return c ? textDate(c) : null;
}
