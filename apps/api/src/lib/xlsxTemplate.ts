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
export interface TemplateImage { png: Buffer; inches: number; name?: string }
export interface TemplateData {
  fields: Record<string, Value>;
  lines: Record<string, Value>[];
  /** Pictures placed where a cell is exactly {{key}} (the cell is emptied). */
  images?: Record<string, TemplateImage>;
  /** Picture keys to place at the top right when the template has no {{key}} cell. */
  imageFallbackTopRight?: string[];
  /** Text rows added under the last row, unless the template already uses one of `unlessKeys`. */
  appendText?: { lines: string[]; unlessKeys: string[] };
  /** Filled in with what each output cell was made from (cell ref -> template text/formula and line index), for on-screen editing. */
  trace?: Map<string, TraceCell>;
}
export interface TraceCell { text: string | null; formula: string | null; line: number | null; runs?: string | null }

const PH = /\{\{\s*([\w.]+)\s*\}\}/g;
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const xmlUnesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, '&');

export const colToNum = (c: string) => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
export const numToCol = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const excelSerial = (d: Date) => (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(1899, 11, 30)) / 864e5;

export interface Cell { col: number; attrs: string; inner: string }
export interface Row { r: number; attrs: string; cells: Cell[] }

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
export function parseRows(sheetData: string): Row[] {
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
export const attr = (attrs: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1];
const setAttr = (attrs: string, name: string, value: string | null) => {
  const re = new RegExp(`\\s${name}="[^"]*"`);
  if (value === null) return attrs.replace(re, '');
  return re.test(attrs) ? attrs.replace(re, ` ${name}="${value}"`) : `${attrs} ${name}="${value}"`;
};

export function cellText(c: Cell, shared: string[]): string | null {
  const t = attr(c.attrs, 't');
  if (t === 's') { const v = /<v>(\d+)<\/v>/.exec(c.inner); return v ? shared[Number(v[1])] ?? '' : ''; }
  if (t === 'inlineStr') return xmlUnesc([...c.inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
  if (/<f[\s>]/.test(c.inner)) return null;
  const v = /<v>([\s\S]*?)<\/v>/.exec(c.inner);
  return v ? xmlUnesc(v[1]) : null;
}
export const cellFormula = (c: Cell) => { const f = /<f(?:\s[^>]*)?>([\s\S]*?)<\/f>/.exec(c.inner); return f ? xmlUnesc(f[1]) : null; };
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
export async function firstSheetPath(zip: JSZip) {
  const wb = await zip.file('xl/workbook.xml')!.async('string');
  const rid = /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb)![1];
  const rels = await zip.file('xl/_rels/workbook.xml.rels')!.async('string');
  const target = new RegExp(`<Relationship[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels) ?? new RegExp(`<Relationship[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels);
  return 'xl/' + target![1].replace(/^\/?xl\//, '').replace(/^\//, '');
}
let sharedRaw: string[] = [];
export async function sharedStrings(zip: JSZip): Promise<string[]> {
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
export const relsPathFor = (p: string) => p.replace(/([^/]+)$/, '_rels/$1.rels');
export async function relTargets(zip: JSZip, partPath: string, typeSuffix: string): Promise<string[]> {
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

/**
 * The line row's description cell ("Particulars"): the cell whose template has the most wording around
 * {{line.…}} placeholders, or the {{line.description}} / {{line.billing_note}} cell.
 */
export function particularsColumn(cells: { col: number; text: string | null }[]): number | null {
  let best: { col: number; score: number } | null = null;
  for (const c of cells) {
    if (!c.text || !/\{\{\s*line\./.test(c.text)) continue;
    const only = /^\s*\{\{\s*line\.(\w+)\s*\}\}\s*$/.exec(c.text);
    if (only && !['description', 'billing_note', 'contractor', 'particulars'].includes(only[1])) continue;
    const score = c.text.replace(/\{\{[^}]*\}\}/g, '').trim().length * 10 + (/(line\.(description|billing_note))/.test(c.text) ? 5 : 0) + (/line\.contractor/.test(c.text) ? 2 : 0);
    if (!best || score > best.score) best = { col: c.col, score };
  }
  return best?.col ?? null;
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
    const textCol = particularsColumn(protoCells.map((c) => ({ col: c.col, text: cellText(c, shared) })));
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
      for (const c of row.cells) {
        const t = cellText(c, shared), f = cellFormula(c);
        data.trace?.set(`${numToCol(c.col)}${r}`, { text: t, formula: f, line: i, runs: cellRuns(c) });
        // the line's own wording for its particulars cell, typed on the invoice, replaces the template's sentence
        const own = line.__particulars;
        if (own !== undefined && own !== null && own !== '' && textCol !== null && c.col === textCol) {
          c.attrs = setAttr(c.attrs, 't', 'inlineStr'); c.inner = `<is><t xml:space="preserve">${xmlEsc(String(own))}</t></is>`; continue;
        }
        writeCell(c, t, f, vars);
      }
    });
    if (!lines.length) for (const c of proto.cells) { data.trace?.set(`${numToCol(c.col)}${proto.r}`, { text: null, formula: null, line: null }); writeCell(c, cellText(c, shared), cellFormula(c), () => null); }
    tail = tail.replace(/<mergeCells count="\d+"/, () => `<mergeCells count="${(tail.match(/<mergeCell ref=/g) ?? []).length}"`);
  }
  // header and footer placeholders everywhere else
  const lineRows = new Set(proto ? lines.map((_, i) => proto.r + i).concat(proto.r) : []);
  const anchors: { key: string; col: number; row: number }[] = [];
  const usedKeys = new Set<string>();
  for (const row of rows) for (const c of row.cells) for (const m of `${cellText(c, shared) ?? ''} ${cellFormula(c) ?? ''}`.matchAll(PH)) usedKeys.add(m[1]);
  for (const row of rows) if (!lineRows.has(row.r)) for (const c of row.cells) {
    const text = cellText(c, shared);
    const only = text ? /^\s*\{\{\s*([\w.]+)\s*\}\}\s*$/.exec(text) : null;
    if (only && data.images && only[1] in data.images) { anchors.push({ key: only[1], col: c.col - 1, row: row.r - 1 }); c.attrs = setAttr(c.attrs, 't', null); c.inner = ''; continue; }
    const formula = cellFormula(c);
    data.trace?.set(`${numToCol(c.col)}${row.r}`, { text, formula, line: null, runs: cellRuns(c) });
    writeCell(c, text, formula, (k) => data.fields[k]);
  }
  const contentCols = rows.flatMap((row) => row.cells.filter(hasContent).map((c) => c.col));
  const lastCol = contentCols.length ? Math.max(...contentCols) : 6, firstCol = contentCols.length ? Math.min(...contentCols) : 1;
  const occupied = rows.flatMap((row) => row.cells.filter(hasContent).map((c) => ({ col: c.col - 1, row: row.r - 1, len: attr(c.attrs, 't') === 'inlineStr' || attr(c.attrs, 't') === 's' ? (cellText(c, shared) ?? '').split('\n').reduce((m, l) => Math.max(m, l.length), 0) : 0 })));
  for (const key of data.imageFallbackTopRight ?? []) if (data.images?.[key] && !anchors.some((a) => a.key === key)) anchors.push({ key, col: -1, row: -1 });
  // extra text rows under everything else (e.g. IRN and acknowledgement on an e-invoice)
  let appendedTo = 0;
  if (data.appendText?.lines.length && !data.appendText.unlessKeys.some((k) => usedKeys.has(k))) {
    const last = rows.reduce((m, row) => Math.max(m, row.r), 0);
    data.appendText.lines.forEach((t, i) => rows.push({ r: last + 2 + i, attrs: ` r="${last + 2 + i}"`, cells: [{ col: firstCol, attrs: ` r="${numToCol(firstCol)}${last + 2 + i}" t="inlineStr"`, inner: `<is><t xml:space="preserve">${xmlEsc(t)}</t></is>` }] }));
    appendedTo = last + 1 + data.appendText.lines.length;
    head = head.replace(/<dimension ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\/>/, (m, c1, r1, c2, r2) => `<dimension ref="${c1}${r1}:${c2}${Math.max(Number(r2), appendedTo)}"/>`);
  }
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
  if (appendedTo) { // keep the added rows inside a defined print area
    let wbx = await zip.file('xl/workbook.xml')!.async('string');
    wbx = wbx.replace(/(<definedName\b[^>]*name="_xlnm\.Print_Area"[^>]*>)([^<]*)(<\/definedName>)/g, (m, o, ref, c) => `${o}${ref.replace(/(\$?)(\d+)$/, (x: string, d: string, r: string) => `${d}${Math.max(Number(r), appendedTo)}`)}${c}`);
    zip.file('xl/workbook.xml', wbx);
  }
  await keepPictureProportions(zip, sheetPath);
  if (anchors.length) await addPictures(zip, sheetPath, anchors.map((a) => ({ ...a, img: data.images![a.key] })), { lastCol, occupied });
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

// ---------------------------------------------------------------- pictures
const EMU_PER_INCH = 914400;

/**
 * A picture tied to two cell corners is stretched to whatever those cells measure, and Excel, LibreOffice and the
 * on-screen preview each measure columns a little differently, so a logo can come out squeezed. Pin each picture
 * at its top-left corner with the size its author gave it (a:xfrm) so it keeps its proportions everywhere.
 * An offset larger than its column (which Excel quietly clamps) is moved into the right column first.
 */
export async function keepPictureProportions(zip: JSZip, sheetPath: string) {
  const geo = sheetGeometry(await zip.file(sheetPath)!.async('string'));
  for (const d of await relTargets(zip, sheetPath, 'drawing')) {
    const f = zip.file(d); if (!f) continue;
    const dx = await f.async('string');
    const out = dx.replace(/<xdr:twoCellAnchor\b[^>]*>([\s\S]*?)<\/xdr:twoCellAnchor>/g, (whole, inner: string) => {
      if (!/^\s*<xdr:from>[\s\S]*?<\/xdr:from>\s*<xdr:to>[\s\S]*?<\/xdr:to>\s*<xdr:pic>/.test(inner)) return whole; // pictures only
      const ext = /<xdr:pic>[\s\S]*?<a:xfrm\b[^>]*>[\s\S]*?<a:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(inner);
      if (!ext || !Number(ext[1]) || !Number(ext[2])) return whole;
      const from = /<xdr:from>([\s\S]*?)<\/xdr:from>/.exec(inner)![1];
      const n = (k: string) => Number(new RegExp(`<xdr:${k}>(-?\\d+)</xdr:${k}>`).exec(from)?.[1] ?? 0);
      let col = n('col'), colOff = n('colOff');
      if (colOff > geo.colW(col)) { const at = geo.atX(geo.colX(col) + colOff); col = at.col; colOff = at.off; }
      const rest = inner.replace(/^\s*<xdr:from>[\s\S]*?<\/xdr:from>\s*<xdr:to>[\s\S]*?<\/xdr:to>/, '');
      return `<xdr:oneCellAnchor><xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>${colOff}</xdr:colOff><xdr:row>${n('row')}</xdr:row><xdr:rowOff>${n('rowOff')}</xdr:rowOff></xdr:from><xdr:ext cx="${ext[1]}" cy="${ext[2]}"/>${rest}</xdr:oneCellAnchor>`;
    });
    if (out !== dx) zip.file(d, out);
  }
}
/** Add PNG pictures to the sheet's drawing (created if the sheet has none), each anchored at a cell's top-left. */
/** Sheet geometry in EMU from <cols>, row heights and the sheet defaults (close to how Excel lays it out). */
function sheetGeometry(sx: string) {
  const fmt = /<sheetFormatPr\b([^>]*)>/.exec(sx)?.[1] ?? '';
  const defW = Number(attr(fmt, 'defaultColWidth') ?? (Number(attr(fmt, 'baseColWidth') ?? 8) + 0.83));
  const defH = Number(attr(fmt, 'defaultRowHeight') ?? 15);
  const widths = new Map<number, number>();
  for (const m of sx.matchAll(/<col\b([^>]*)\/?>/g)) {
    const min = Number(attr(m[1], 'min')), max = Math.min(Number(attr(m[1], 'max')), 200), w = Number(attr(m[1], 'width'));
    for (let c = min; c <= max; c++) widths.set(c - 1, attr(m[1], 'hidden') === '1' ? 0 : w);
  }
  const heights = new Map<number, number>();
  for (const m of sx.matchAll(/<row\b([^>]*?)>/g)) { const ht = attr(m[1], 'ht'); if (ht) heights.set(Number(attr(m[1], 'r')) - 1, attr(m[1], 'hidden') === '1' ? 0 : Number(ht)); }
  const colW = (c: number) => Math.round(((widths.get(c) ?? defW) * 7 + 5) * 9525);
  const rowH = (r: number) => Math.round((heights.get(r) ?? defH) * 12700);
  const colX = (c: number) => { let x = 0; for (let i = 0; i < c; i++) x += colW(i); return x; };
  const rowY = (r: number) => { let y = 0; for (let i = 0; i < r; i++) y += rowH(i); return y; };
  const atX = (x: number) => { let c = 0, acc = 0; while (acc + colW(c) <= x && c < 16000) { acc += colW(c); c++; } return { col: c, off: x - acc }; };
  return { colW, rowH, colX, rowY, atX };
}
/** Rectangles (EMU) of the pictures and shapes already on the sheet. */
function drawingRects(dx: string, g: ReturnType<typeof sheetGeometry>) {
  const rects: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const m of dx.matchAll(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:\1>/g)) {
    const a = m[0];
    const pt = (tag: string) => { const t = new RegExp(`<xdr:${tag}>([\\s\\S]*?)</xdr:${tag}>`).exec(a)?.[1]; if (!t) return null; const n = (k: string) => Number(new RegExp(`<xdr:${k}>(-?\\d+)</xdr:${k}>`).exec(t)?.[1] ?? 0); return { x: g.colX(n('col')) + n('colOff'), y: g.rowY(n('row')) + n('rowOff') }; };
    const from = pt('from') ?? (() => { const p = /<xdr:pos\b[^>]*x="(\d+)"[^>]*y="(\d+)"/.exec(a); return p ? { x: Number(p[1]), y: Number(p[2]) } : null; })();
    if (!from) continue;
    const ext = /<xdr:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(a);
    const to = pt('to') ?? (ext ? { x: from.x + Number(ext[1]), y: from.y + Number(ext[2]) } : null);
    if (to) rects.push({ x1: from.x, y1: from.y, x2: to.x, y2: to.y });
  }
  return rects;
}

async function addPictures(zip: JSZip, sheetPath: string, items: { key: string; col: number; row: number; img: TemplateImage }[], layout?: { lastCol: number; occupied: { col: number; row: number; len: number }[] }) {
  const ct = await zip.file('[Content_Types].xml')!.async('string');
  let types = ct;
  if (!/<Default\b[^>]*Extension="png"/i.test(types)) types = types.replace('<Override', '<Default Extension="png" ContentType="image/png"/><Override');
  const sheetRelsPath = relsPathFor(sheetPath);
  let sheetRels = zip.file(sheetRelsPath) ? await zip.file(sheetRelsPath)!.async('string') : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  let drawingPath = (await relTargets(zip, sheetPath, 'drawing'))[0];
  const A = 'http://schemas.openxmlformats.org/drawingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  if (!drawingPath) {
    let n = 1; while (zip.file(`xl/drawings/drawing${n}.xml`)) n++;
    drawingPath = `xl/drawings/drawing${n}.xml`;
    zip.file(drawingPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${A}" xmlns:r="${R}"></xdr:wsDr>`);
    types = types.replace('</Types>', `<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`);
    let id = 1; while (sheetRels.includes(`Id="rId${id}"`)) id++;
    sheetRels = sheetRels.replace('</Relationships>', `<Relationship Id="rId${id}" Type="${R}/drawing" Target="../drawings/drawing${n}.xml"/></Relationships>`);
    let sx = await zip.file(sheetPath)!.async('string');
    if (!/xmlns:r=/.test(sx.slice(0, sx.indexOf('>', sx.indexOf('<worksheet'))))) sx = sx.replace(/<worksheet\b/, `<worksheet xmlns:r="${R}"`);
    const tag = `<drawing r:id="rId${id}"/>`;
    const after = /<(legacyDrawing|legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(sx);
    sx = after ? sx.slice(0, after.index) + tag + sx.slice(after.index) : sx.replace('</worksheet>', `${tag}</worksheet>`);
    zip.file(sheetPath, sx);
    zip.file(sheetRelsPath, sheetRels);
  }
  const dRelsPath = relsPathFor(drawingPath);
  let dRels = zip.file(dRelsPath) ? await zip.file(dRelsPath)!.async('string') : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  let dx = await zip.file(drawingPath)!.async('string');
  const root = dx.slice(dx.indexOf('<xdr:wsDr'), dx.indexOf('>', dx.indexOf('<xdr:wsDr')));
  if (!/xmlns:a=/.test(root)) dx = dx.replace('<xdr:wsDr', `<xdr:wsDr xmlns:a="${A}"`);
  if (!/xmlns:r=/.test(root)) dx = dx.replace('<xdr:wsDr', `<xdr:wsDr xmlns:r="${R}"`);
  // pictures without a placeholder cell: top right, moved left past any logo, picture or filled cell in the way
  const geo = sheetGeometry(await zip.file(sheetPath)!.async('string'));
  const taken = drawingRects(dx, geo);
  for (const it of items) if (it.col < 0) {
    const size = Math.round(it.img.inches * EMU_PER_INCH), gap = 76200; // 1/12 inch
    const right = geo.colX((layout?.lastCol ?? 6));
    // a text cell covers its own width, or as far as its text spills into empty cells on the right
    const occ = layout?.occupied ?? [];
    const cellRects = occ.map((o) => {
      const nextFilled = occ.filter((p) => p.row === o.row && p.col > o.col).reduce((m, p) => Math.min(m, p.col), Infinity);
      const textEnd = geo.colX(o.col) + Math.round(o.len * 7 * 9525);
      const x2 = Math.max(geo.colX(o.col + 1), Math.min(textEnd, nextFilled === Infinity ? textEnd : geo.colX(nextFilled)));
      return { x1: geo.colX(o.col), y1: geo.rowY(o.row), x2, y2: geo.rowY(o.row + 1) };
    });
    const hits = (x: number, y: number) => [...taken, ...cellRects].filter((r) => x < r.x2 && x + size > r.x1 && y < r.y2 && y + size > r.y1);
    let x = Math.max(0, right - size), y = geo.rowY(0);
    for (let guard = 0; guard < 60; guard++) { const h = hits(x, y); if (!h.length) break; x = Math.min(...h.map((r) => r.x1)) - gap - size; if (x < 0) { x = Math.max(0, right - size); y = Math.max(...[...taken, ...cellRects].map((r) => r.y2)) + gap; break; } }
    const at = geo.atX(x);
    let row = 0, acc = 0; while (acc + geo.rowH(row) <= y) { acc += geo.rowH(row); row++; }
    Object.assign(it, { col: at.col, row, colOff: at.off, rowOff: y - acc });
    taken.push({ x1: x, y1: y, x2: x + size, y2: y + size });
  }
  let shapeId = 9000;
  for (const it of items as (typeof items[number] & { colOff?: number; rowOff?: number })[]) {
    let m = 1; while (zip.file(`xl/media/rax-picture${m}.png`)) m++;
    zip.file(`xl/media/rax-picture${m}.png`, it.img.png);
    let id = 1; while (dRels.includes(`Id="rId${id}"`)) id++;
    dRels = dRels.replace('</Relationships>', `<Relationship Id="rId${id}" Type="${R}/image" Target="../media/rax-picture${m}.png"/></Relationships>`);
    const emu = Math.round(it.img.inches * EMU_PER_INCH);
    dx = dx.replace('</xdr:wsDr>', `<xdr:oneCellAnchor><xdr:from><xdr:col>${it.col}</xdr:col><xdr:colOff>${it.colOff ?? 0}</xdr:colOff><xdr:row>${it.row}</xdr:row><xdr:rowOff>${it.rowOff ?? 0}</xdr:rowOff></xdr:from><xdr:ext cx="${emu}" cy="${emu}"/>`
      + `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${shapeId++}" name="${xmlEsc(it.img.name ?? it.key)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
      + `<xdr:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
      + `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu}" cy="${emu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`);
  }
  zip.file(drawingPath, dx);
  zip.file(dRelsPath, dRels);
  zip.file('[Content_Types].xml', types);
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
