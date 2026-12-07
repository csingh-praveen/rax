/**
 * Excel template engine. Fills {{placeholders}} in an .xlsx while preserving everything else byte-for-byte:
 * styles, logos, shapes, form controls, merged cells, print setup and formulas.
 *
 *  - Header placeholders:  {{invoice_number}}, {{client_name}} ... anywhere in a cell's text or a formula.
 *  - Line placeholders:    {{line.contractor}}, {{line.amount}} ... The first row containing one is the line
 *    prototype; the blank styled rows under it are extra line slots. More lines than slots -> rows are inserted
 *    and everything below (cells, formulas, merges, drawings, form controls, print area) shifts down.
 *  - A cell that is exactly one placeholder takes the value's type: numbers stay numbers, dates become Excel dates.
 *  - Formulas are kept (with placeholders substituted) and Excel recalculates them when the file is opened.
 */
import JSZip from 'jszip';

export type Value = string | number | Date | null | undefined;
export interface TemplateData { fields: Record<string, Value>; lines: Record<string, Value>[] }

const PH = /\{\{\s*([\w.]+)\s*\}\}/g;
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xmlUnesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&');

export const colToNum = (c: string) => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
export const numToCol = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const excelSerial = (d: Date) => (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(1899, 11, 30)) / 864e5;

interface Cell { col: number; attrs: string; inner: string }
interface Row { r: number; attrs: string; cells: Cell[] }

// ---------------------------------------------------------------- reference shifting
/** Shift row numbers >= `at` by `n` in a formula (strings and function names untouched). */
export function shiftFormulaRows(f: string, at: number, n: number): string {
  return f.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : part.replace(
    /(?<![A-Za-z0-9_.!])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g,
    (m, d1, col, d2, row) => `${d1}${col}${d2}${Number(row) >= at ? Number(row) + n : row}`,
  ).replace(/(?<![A-Za-z0-9_$])(\$?)(\d+):(\$?)(\d+)(?![\d(])/g, // whole-row ranges like 5:5
    (m, d1, r1, d2, r2) => `${d1}${Number(r1) >= at ? Number(r1) + n : r1}:${d2}${Number(r2) >= at ? Number(r2) + n : r2}`))).join('');
}
/** Move a formula copied from one row to another (relative row refs only, like Excel copy/paste). */
export function offsetFormula(f: string, delta: number): string {
  return f.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : part.replace(
    /(?<![A-Za-z0-9_.!])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g,
    (m, d1, col, d2, row) => `${d1}${col}${d2}${d2 ? row : Number(row) + delta}`,
  ))).join('');
}
const shiftRef = (ref: string, at: number, n: number) => ref.replace(/([A-Z]{1,3})(\d+)/g, (m, c, r) => `${c}${Number(r) >= at ? Number(r) + n : r}`);

// ---------------------------------------------------------------- sheet parsing
function parseRows(sheetData: string): Row[] {
  const rows: Row[] = [];
  for (const m of sheetData.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(/\br="(\d+)"/.exec(m[1])![1]);
    const cells: Cell[] = [];
    for (const c of (m[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)(\d+)"/.exec(c[1])!;
      cells.push({ col: colToNum(ref[1]), attrs: c[1], inner: c[2] ?? '' });
    }
    rows.push({ r, attrs: m[1], cells });
  }
  return rows;
}
function serializeRows(rows: Row[]): string {
  return rows.sort((a, b) => a.r - b.r).map((row) => {
    const attrs = row.attrs.replace(/\br="\d+"/, `r="${row.r}"`);
    const cells = row.cells.sort((a, b) => a.col - b.col).map((c) => {
      const a = c.attrs.replace(/\br="[A-Z]+\d+"/, `r="${numToCol(c.col)}${row.r}"`);
      return c.inner ? `<c${a}>${c.inner}</c>` : `<c${a}/>`;
    }).join('');
    return cells ? `<row${attrs}>${cells}</row>` : `<row${attrs}/>`;
  }).join('');
}
const attr = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
const setAttr = (attrs: string, name: string, value: string | null) => {
  const re = new RegExp(`\\s${name}="[^"]*"`);
  if (value === null) return attrs.replace(re, '');
  return re.test(attrs) ? attrs.replace(re, ` ${name}="${value}"`) : `${attrs} ${name}="${value}"`;
};

function cellText(c: Cell, shared: string[]): string | null {
  const t = attr(c.attrs, 't');
  if (t === 's') { const v = /<v>(\d+)<\/v>/.exec(c.inner); return v ? shared[Number(v[1])] ?? '' : ''; }
  if (t === 'inlineStr') return xmlUnesc([...c.inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
  if (/<f[\s>]/.test(c.inner)) return null;
  const v = /<v>([\s\S]*?)<\/v>/.exec(c.inner);
  return v ? xmlUnesc(v[1]) : null;
}
const cellFormula = (c: Cell) => { const f = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(c.inner); return f ? xmlUnesc(f[1]) : null; };
const hasContent = (c: Cell) => /<(v|f|is)[\s>]/.test(c.inner);

/** Expand shared formulas so every formula cell carries its own text (safe to move and fill). */
function expandSharedFormulas(rows: Row[]) {
  const masters = new Map<string, { f: string; r: number; col: number }>();
  for (const row of rows) for (const c of row.cells) {
    const m = /<f\b([^>]*)>([\s\S]*?)<\/f>/.exec(c.inner);
    if (m && /t="shared"/.test(m[1])) masters.set(attr(m[1], 'si')!, { f: xmlUnesc(m[2]), r: row.r, col: c.col });
  }
  for (const row of rows) for (const c of row.cells) {
    const m = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(c.inner);
    if (!m || !/t="shared"/.test(m[1])) continue;
    const master = masters.get(attr(m[1], 'si')!);
    if (!master) continue;
    let f = offsetFormula(master.f, row.r - master.r);
    const dc = c.col - master.col;
    if (dc) f = f.replace(/(?<![A-Za-z0-9_.!])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g, (x, d1, col, d2, r) => `${d1}${d1 ? col : numToCol(colToNum(col) + dc)}${d2}${r}`);
    c.inner = c.inner.replace(m[0], `<f>${xmlEsc(f)}</f>`);
  }
}

// ---------------------------------------------------------------- value writing
function writeCell(c: Cell, text: string | null, formula: string | null, vars: (k: string) => Value) {
  if (formula !== null) {
    let empty = false;
    const f = formula.replace(PH, (_, k) => { const v = vars(k); if (v === null || v === undefined || v === '') { empty = true; return '0'; } return v instanceof Date ? String(excelSerial(v)) : String(v); });
    c.attrs = setAttr(c.attrs, 't', null);
    c.inner = empty ? '' : `<f>${xmlEsc(f.replace(/^=/, ''))}</f>`;
    return;
  }
  if (text === null || !text.includes('{{')) return;
  const only = /^\s*\{\{\s*([\w.]+)\s*\}\}\s*$/.exec(text);
  if (only) {
    const v = vars(only[1]);
    if (v === null || v === undefined || v === '') { c.attrs = setAttr(c.attrs, 't', null); c.inner = ''; return; }
    if (typeof v === 'number') { c.attrs = setAttr(c.attrs, 't', null); c.inner = `<v>${v}</v>`; return; }
    if (v instanceof Date) { c.attrs = setAttr(c.attrs, 't', null); c.inner = `<v>${excelSerial(v)}</v>`; return; }
  }
  const sub = (s: string) => s.replace(PH, (_, k) => { const v = vars(k); return v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v); });
  const runs = cellRuns(c);
  c.attrs = setAttr(c.attrs, 't', 'inlineStr');
  c.inner = runs && /\{\{[^}<]*\}\}/.test(runs.replace(/<\/t>[\s\S]*?<t[^>]*>/g, ''))
    ? `<is>${runs.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (m, x) => `<t xml:space="preserve">${xmlEsc(sub(xmlUnesc(x)))}</t>`)}</is>`
    : `<is><t xml:space="preserve">${xmlEsc(sub(text))}</t></is>`;
}

// ---------------------------------------------------------------- package helpers
async function firstSheetPath(zip: JSZip) {
  const wb = await zip.file('xl/workbook.xml')!.async('string');
  const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb)![1];
  const rels = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');
  const target = new RegExp(`<Relationship[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels) ?? new RegExp(`<Relationship[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels);
  return 'xl/' + target![1].replace(/^\/?xl\//, '').replace(/^\//, '');
}
let sharedRaw: string[] = [];
async function sharedStrings(zip: JSZip): Promise<string[]> {
  const f = zip.file('xl/sharedStrings.xml');
  if (!f) { sharedRaw = []; return []; }
  const s = await f.async('string');
  sharedRaw = [...s.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => m[1]);
  return sharedRaw.map((x) => xmlUnesc([...x.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((y) => y[1]).join('')));
}
/** Rich text (several formatted runs) of a cell, if any, so partial bold etc. survives filling. */
function cellRuns(c: Cell): string | null {
  const t = attr(c.attrs, 't');
  let raw: string | undefined;
  if (t === 's') { const v = /<v>(\d+)<\/v>/.exec(c.inner); raw = v ? sharedRaw[Number(v[1])] : undefined; }
  else if (t === 'inlineStr') raw = /<is>([\s\S]*?)<\/is>/.exec(c.inner)?.[1];
  return raw && /<r>/.test(raw) ? raw.replace(/<rPh\b[\s\S]*?<\/rPh>|<phoneticPr\b[^>]*\/>/g, '') : null;
}
const relsPathFor = (p: string) => p.replace(/([^/]+)$/, '_rels/$1.rels');
async function relTargets(zip: JSZip, partPath: string, typeSuffix: string): Promise<string[]> {
  const rels = zip.file(relsPathFor(partPath));
  if (!rels) return [];
  const xml = await rels.async('string');
  const dir = partPath.replace(/[^/]+$/, '');
  return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).filter((r) => new RegExp(`Type="[^"]*/${typeSuffix}"`).test(r))
    .map((r) => /Target="([^"]+)"/.exec(r)![1]).map((t) => (t.startsWith('/') ? t.slice(1) : normalise(dir + t)));
}
const normalise = (p: string) => { const out: string[] = []; for (const s of p.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); } return out.join('/'); };

/** Remove leftovers that make Excel complain: links to other workbooks, broken names, legacy validations, calc chain. */
export async function sanitizeTemplate(buf: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  let wb = await zip.file('xl/workbook.xml')!.async('string');
  wb = wb.replace(/<definedName\b[^>]*>[^<]*(\[\d+\]|#REF!)[^<]*<\/definedName>/g, '').replace(/<definedNames>\s*<\/definedNames>/, '');
  wb = wb.replace(/<externalReferences>[\s\S]*?<\/externalReferences>/, '');
  zip.file('xl/workbook.xml', wb);
  let rels = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');
  rels = rels.replace(/<Relationship\b[^>]*\/externalLink"[^>]*\/>/g, '').replace(/<Relationship\b[^>]*Type="[^"]*\/externalLink"[^>]*\/>/g, '');
  zip.file('xl/_rels/workbook.xml.rels', rels);
  for (const name of Object.keys(zip.files)) if (name.startsWith('xl/externalLinks/')) zip.remove(name);
  let ct = await zip.file('[Content_Types].xml')!.async('string');
  ct = ct.replace(/<Override\b[^>]*PartName="\/xl\/externalLinks\/[^"]*"[^>]*\/>/g, '');
  zip.file('[Content_Types].xml', ct);
  const sheet = await firstSheetPath(zip);
  let sx = await zip.file(sheet)!.async('string');
  // validations pointing at rows beyond 60000 are leftovers from old .xls templates
  sx = sx.replace(/<dataValidations\b[\s\S]*?<\/dataValidations>/, (m) => (/\d{5,}/.test(m) ? '' : m));
  zip.file(sheet, sx);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

/** Placeholders used by a template (for validation and the settings screen). */
export async function listPlaceholders(buf: Buffer): Promise<{ fields: string[]; lineFields: string[] }> {
  const zip = await JSZip.loadAsync(buf);
  const shared = await sharedStrings(zip);
  const sx = await zip.file(await firstSheetPath(zip))!.async('string');
  const rows = parseRows(sx.slice(sx.indexOf('<sheetData'), sx.indexOf('</sheetData>')));
  const found = new Set<string>();
  for (const row of rows) for (const c of row.cells) {
    for (const t of [cellText(c, shared), cellFormula(c)]) if (t) for (const m of t.matchAll(PH)) found.add(m[1]);
  }
  for (const s of shared) for (const m of s.matchAll(PH)) found.add(m[1]);
  return { fields: [...found].filter((k) => !k.startsWith('line.')).sort(), lineFields: [...found].filter((k) => k.startsWith('line.')).sort() };
}

// ---------------------------------------------------------------- main
export async function fillTemplate(buf: Buffer, data: TemplateData): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buf);
  const shared = await sharedStrings(zip);
  const sheetPath = await firstSheetPath(zip);
  let sx = await zip.file(sheetPath)!.async('string');
  const sdStart = sx.indexOf('<sheetData'), sdOpenEnd = sx.indexOf('>', sdStart) + 1, sdEnd = sx.indexOf('</sheetData>');
  let head = sx.slice(0, sdStart), tail = sx.slice(sdEnd);
  const sdOpen = sx.slice(sdStart, sdOpenEnd);
  const rows = parseRows(sx.slice(sdOpenEnd, sdEnd));
  expandSharedFormulas(rows);
  const rowByNum = () => new Map(rows.map((r) => [r.r, r]));

  // locate the line prototype row and its slot rows
  const isLineRow = (row: Row) => row.cells.some((c) => /\{\{\s*line\./.test(`${cellText(c, shared) ?? ''}${cellFormula(c) ?? ''}`));
  const proto = rows.filter(isLineRow).sort((a, b) => a.r - b.r)[0];
  const lines = data.lines;
  let drawingShifts: { at: number; n: number }[] = [];
  if (proto) {
    let slots = 0;
    const map = rowByNum();
    for (let r = proto.r + 1; ; r++) { const row = map.get(r); if (!row || row.cells.some(hasContent)) break; slots++; }
    const capacity = 1 + slots;
    const extra = Math.max(0, lines.length - capacity);
    if (extra > 0) {
      const at = proto.r + 1;
      for (const row of rows) if (row.r >= at) row.r += extra;
      for (const row of rows) for (const c of row.cells) {
        const f = /<f(\s[^>]*)?>([\s\S]*?)<\/f>/.exec(c.inner);
        if (f) c.inner = c.inner.replace(f[0], `<f${f[1] ?? ''}>${xmlEsc(shiftFormulaRows(xmlUnesc(f[2]), at, extra))}</f>`);
      }
      for (let k = 0; k < extra; k++) rows.push({ r: at + k, attrs: proto.attrs, cells: [] });
      tail = tail.replace(/<mergeCell ref="([^"]+)"\/>/g, (m, ref) => `<mergeCell ref="${shiftRef(ref, at, extra)}"/>`)
        .replace(/(<(?:conditionalFormatting|dataValidation|hyperlink)\b[^>]*\b(?:sqref|ref)=")([^"]+)"/g, (m, p, ref) => `${p}${shiftRef(ref, at, extra)}"`)
        .replace(/<xdr:row>(\d+)<\/xdr:row>/g, (m, r) => `<xdr:row>${Number(r) >= at - 1 ? Number(r) + extra : r}</xdr:row>`)
        .replace(/<brk id="(\d+)"/g, (m, r) => `<brk id="${Number(r) >= at ? Number(r) + extra : r}"`);
      head = head.replace(/<dimension ref="([^"]+)"\/>/, (m, ref) => `<dimension ref="${shiftRef(ref, at, extra)}"/>`);
      drawingShifts = [{ at, n: extra }];
    }
    // fill each line row from the prototype (same styles, height, merges and relative formulas)
    const protoMerges = [...tail.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\/>/g)].filter((m) => Number(m[2]) === proto.r && Number(m[4]) === proto.r);
    const map2 = rowByNum();
    const protoCells = proto.cells.map((c) => ({ ...c })); // pristine copy: line 1 fills the prototype in place
    lines.forEach((line, i) => {
      const r = proto.r + i;
      let row = map2.get(r);
      if (!row) { row = { r, attrs: proto.attrs, cells: [] }; rows.push(row); }
      if (i > 0) {
        row.attrs = proto.attrs;
        for (const pc of protoCells) {
          const clone: Cell = { col: pc.col, attrs: pc.attrs, inner: pc.inner.replace(/<f(\s[^>]*)?>([\s\S]*?)<\/f>/, (m, a, f) => `<f${a ?? ''}>${xmlEsc(offsetFormula(xmlUnesc(f), i))}</f>`) };
          row.cells = row.cells.filter((c) => c.col !== pc.col).concat(clone);
        }
        for (const m of protoMerges) {
          const ref = `${m[1]}${r}:${m[3]}${r}`;
          if (!tail.includes(`<mergeCell ref="${ref}"/>`)) tail = tail.replace('</mergeCells>', `<mergeCell ref="${ref}"/></mergeCells>`);
        }
      }
      const vars = (k: string) => (k.startsWith('line.') ? line[k.slice(5)] : data.fields[k]);
      for (const c of row.cells) writeCell(c, cellText(c, shared), cellFormula(c), vars);
    });
    if (!lines.length) for (const c of proto.cells) writeCell(c, cellText(c, shared), cellFormula(c), () => null);
    tail = tail.replace(/<mergeCells count="\d+"/, () => `<mergeCells count="${(tail.match(/<mergeCell ref=/g) ?? []).length}"`);
  }
  // header and footer placeholders everywhere else
  const lineRows = new Set(proto ? lines.map((_, i) => proto.r + i).concat(proto.r) : []);
  for (const row of rows) if (!lineRows.has(row.r)) for (const c of row.cells) writeCell(c, cellText(c, shared), cellFormula(c), (k) => data.fields[k]);
  // drop cached formula results so Excel (and LibreOffice) recalculate on open
  for (const row of rows) for (const c of row.cells) if (/<f[\s>]/.test(c.inner)) c.inner = c.inner.replace(/<v>[\s\S]*?<\/v>/, '');

  sx = head + sdOpen + serializeRows(rows) + tail;
  zip.file(sheetPath, sx);

  // drawings (logo, shapes) and legacy VML form controls move with inserted rows
  if (drawingShifts.length) {
    const { at, n } = drawingShifts[0];
    for (const d of await relTargets(zip, sheetPath, 'drawing')) {
      const f = zip.file(d); if (!f) continue;
      zip.file(d, (await f.async('string')).replace(/<xdr:row>(\d+)<\/xdr:row>/g, (m, r) => `<xdr:row>${Number(r) >= at - 1 ? Number(r) + n : r}</xdr:row>`));
    }
    for (const v of await relTargets(zip, sheetPath, 'vmlDrawing')) {
      const f = zip.file(v); if (!f) continue;
      zip.file(v, (await f.async('string')).replace(/<x:Anchor>\s*([^<]*)<\/x:Anchor>/g, (m, a) => {
        const p = a.split(',').map((x: string) => Number(x.trim()));
        if (p.length === 8) { if (p[2] >= at - 1) p[2] += n; if (p[6] >= at - 1) p[6] += n; }
        return `<x:Anchor>${p.join(', ')}</x:Anchor>`;
      }));
    }
    let wb = await zip.file('xl/workbook.xml')!.async('string');
    wb = wb.replace(/(<definedName\b[^>]*>)([^<]*)(<\/definedName>)/g, (m, o, ref, c) => `${o}${shiftRef(ref.replace(/\$/g, '§'), at, n).replace(/§/g, '$')}${c}`);
    zip.file('xl/workbook.xml', wb);
  }
  // recalc on open; the old calc chain would point at moved cells
  let wb = await zip.file('xl/workbook.xml')!.async('string');
  wb = /<calcPr\b/.test(wb) ? wb.replace(/<calcPr\b([^>]*?)\/?>/, (m, a) => `<calcPr${setAttr(a, 'fullCalcOnLoad', '1')}/>`) : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  zip.file('xl/workbook.xml', wb);
  if (zip.file('xl/calcChain.xml')) {
    zip.remove('xl/calcChain.xml');
    zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace(/<Override\b[^>]*calcChain[^>]*\/>/, ''));
    zip.file('xl/_rels/workbook.xml.rels', (await zip.file('xl/_rels/workbook.xml.rels')!.async('string')).replace(/<Relationship\b[^>]*calcChain[^>]*\/>/, ''));
  }
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// ---------------------------------------------------------------- amounts in words (Indian system)
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`);
const three = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? two(n % 100) : ''].filter(Boolean).join(' ');
export function inrInWords(amount: number): string {
  const rupees = Math.floor(Math.round(amount * 100) / 100), paise = Math.round((amount - rupees) * 100);
  const parts: string[] = [];
  let n = rupees;
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(`${crore >= 100 ? three(Math.floor(crore / 100) * 100 + (crore % 100)) : two(crore)} Crore`.replace(/^ /, ''));
  if (lakh) parts.push(`${two(lakh)} Lakh`);
  if (thousand) parts.push(`${two(thousand)} Thousand`);
  if (n) parts.push(three(n));
  const words = parts.join(' ') || 'Zero';
  return `Rupees ${words}${paise ? ` and ${two(paise)} Paise` : ''} Only`;
}
