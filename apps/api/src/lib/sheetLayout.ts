/**
 * The first sheet of an .xlsx as a screen layout: column widths, row heights, merged cells, cell styles
 * (fonts, fills, borders, alignment, number formats), pictures, shapes, text boxes and form controls.
 * The invoice editor draws this so the page on screen has the same layout as the Excel/PDF output.
 *
 * Sizes are in screen pixels at 100% zoom (Excel's own conversions: 7 px per character of column width,
 * 4/3 px per point of row height, 9525 EMU per pixel).
 */
import JSZip from 'jszip';
import { parseRows, cellText, cellFormula, attr, firstSheetPath, sharedStrings, relTargets, xmlUnesc, numToCol, type TraceCell } from './xlsxTemplate.js';

export interface Run { t: string; font?: FontCss }
export interface FontCss { family?: string; size?: number; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string }
export interface BorderSide { style: string; color: string }
export interface CellStyle {
  font: FontCss; fill?: string;
  border: { l?: BorderSide; r?: BorderSide; t?: BorderSide; b?: BorderSide };
  h?: string; v?: string; wrap?: boolean; indent?: number; rotate?: number; fmt: string;
}
export interface LayoutCell {
  ref: string; r: number; c: number; rs?: number; cs?: number; s: number;
  /** Static value (text, number or boolean) when the cell holds no placeholder */
  v?: string | number | boolean | null;
  /** Rich text: static runs, or template runs that still contain {{placeholders}} */
  runs?: Run[];
  /** Template text with {{placeholders}} */
  tpl?: string;
  /** Formula (template formula, placeholders kept) */
  f?: string;
  /** Index of the invoice line this cell belongs to */
  line?: number;
}
export interface Shape {
  kind: 'pic' | 'shape' | 'line' | 'control';
  x: number; y: number; w: number; h: number;
  src?: string; crop?: { l: number; t: number; r: number; b: number }; geom?: string; radius?: number; fill?: string | null; stroke?: string | null; strokeW?: number; flipH?: boolean; flipV?: boolean;
  paras?: { align?: string; runs: Run[] }[]; anchor?: string; inset?: [number, number, number, number];
  control?: 'radio' | 'checkbox'; checked?: boolean; label?: string;
}
export interface SheetLayout {
  cols: number[]; rows: number[]; cells: LayoutCell[]; styles: CellStyle[]; shapes: Shape[];
  defaultFont: FontCss; width: number; height: number;
}

const EMU_PX = 9525;
const BUILTIN_FMT: Record<number, string> = {
  0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '"₹"#,##0_);("₹"#,##0)', 7: '"₹"#,##0.00_);("₹"#,##0.00)', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'dd-mm-yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'dd-mm-yyyy h:mm',
  37: '#,##0_);(#,##0)', 38: '#,##0_);[Red](#,##0)', 39: '#,##0.00_);(#,##0.00)', 40: '#,##0.00_);[Red](#,##0.00)',
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)', 42: '_("₹"* #,##0_);_("₹"* (#,##0);_("₹"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)', 44: '_("₹"* #,##0.00_);_("₹"* (#,##0.00);_("₹"* "-"??_);_(@_)',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};
const INDEXED = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF', '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080', '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF', '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696', '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333'];

// ---------------------------------------------------------------- colours
function hexToHsl(hex: string) {
  const r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s, l };
}
function hslToHex({ h, s, l }: { h: number; s: number; l: number }) {
  const f = (p: number, q: number, t: number) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  let r = l, g = l, b = l;
  if (s) { const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; r = f(p, q, h + 1 / 3); g = f(p, q, h); b = f(p, q, h - 1 / 3); }
  return [r, g, b].map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
const tint = (hex: string, t: number) => { if (!t) return hex; const c = hexToHsl(hex); c.l = t < 0 ? c.l * (1 + t) : c.l * (1 - t) + t; return hslToHex(c); };

async function themeColors(zip: JSZip): Promise<string[]> {
  const f = Object.keys(zip.files).find((n) => /^xl\/theme\/theme\d*\.xml$/.test(n));
  const dflt = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];
  if (!f) return dflt;
  const x = await zip.file(f)!.async('string');
  const get = (n: string) => { const m = new RegExp(`<a:${n}>([\\s\\S]*?)</a:${n}>`).exec(x)?.[1] ?? ''; return /srgbClr val="([0-9A-Fa-f]{6})"/.exec(m)?.[1] ?? /lastClr="([0-9A-Fa-f]{6})"/.exec(m)?.[1] ?? null; };
  const names = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  return names.map((n, i) => (get(n) ?? dflt[i]).toUpperCase());
}

/** <color rgb|theme|indexed tint/> from styles.xml */
function sheetColor(tag: string | undefined, theme: string[]): string | undefined {
  if (!tag) return undefined;
  if (attr(tag, 'auto') === '1') return undefined;
  const rgb = attr(tag, 'rgb');
  let hex: string | undefined;
  if (rgb) hex = rgb.slice(-6);
  else if (attr(tag, 'theme') !== undefined) hex = theme[Number(attr(tag, 'theme'))];
  else if (attr(tag, 'indexed') !== undefined) { const i = Number(attr(tag, 'indexed')); if (i === 64 || i === 65) return undefined; hex = INDEXED[i]; }
  if (!hex) return undefined;
  return '#' + tint(hex.toUpperCase(), Number(attr(tag, 'tint') ?? 0));
}

/** DrawingML colour (srgbClr / schemeClr with lumMod etc.) inside a fill or line element */
function dmlColor(xml: string | undefined, theme: string[]): string | null {
  if (!xml) return null;
  const m = /<a:(srgbClr|schemeClr|sysClr|prstClr)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:\1>)/.exec(xml);
  if (!m) return null;
  let hex: string | undefined;
  if (m[1] === 'srgbClr') hex = attr(m[2], 'val');
  else if (m[1] === 'sysClr') hex = attr(m[2], 'lastClr') ?? '000000';
  else if (m[1] === 'prstClr') hex = ({ black: '000000', white: 'FFFFFF', red: 'FF0000', blue: '0000FF', green: '00FF00' } as any)[attr(m[2], 'val') ?? ''] ?? '000000';
  else {
    const v = attr(m[2], 'val') ?? '';
    const map: Record<string, number> = { bg1: 0, lt1: 0, tx1: 1, dk1: 1, bg2: 2, lt2: 2, tx2: 3, dk2: 3, accent1: 4, accent2: 5, accent3: 6, accent4: 7, accent5: 8, accent6: 9, hlink: 10, folHlink: 11 };
    hex = theme[map[v] ?? 1];
  }
  if (!hex) return null;
  const mods = m[3] ?? '';
  const lumMod = /<a:lumMod val="(\d+)"/.exec(mods), lumOff = /<a:lumOff val="(\d+)"/.exec(mods), shade = /<a:shade val="(\d+)"/.exec(mods), tnt = /<a:tint val="(\d+)"/.exec(mods);
  if (lumMod || lumOff) { const c = hexToHsl(hex); c.l = c.l * (lumMod ? Number(lumMod[1]) / 1e5 : 1) + (lumOff ? Number(lumOff[1]) / 1e5 : 0); hex = hslToHex(c); }
  if (shade) { const k = Number(shade[1]) / 1e5; hex = [0, 2, 4].map((i) => Math.round(parseInt(hex!.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join(''); }
  if (tnt) { const k = Number(tnt[1]) / 1e5; hex = [0, 2, 4].map((i) => { const c = parseInt(hex!.slice(i, i + 2), 16); return Math.round(255 - (255 - c) * k).toString(16).padStart(2, '0'); }).join(''); }
  return '#' + hex.toUpperCase();
}

// ---------------------------------------------------------------- styles
interface Styles { fonts: FontCss[]; fills: (string | undefined)[]; borders: CellStyle['border'][]; xfs: string[]; fmts: Map<number, string> }
function fontOf(xml: string, theme: string[], explicit = false): FontCss {
  const v = (tag: string) => { const m = new RegExp(`<${tag}\\b([^>]*)/?>`).exec(xml); return m ? (attr(m[1], 'val') ?? 'true') : undefined; };
  const f: FontCss = {};
  const name = v('name') ?? v('rFont'); if (name) f.family = name;
  const sz = v('sz'); if (sz) f.size = Number(sz);
  const on = (x?: string) => x !== undefined && x !== '0' && x !== 'false' && x !== 'none';
  // in a rich-text run the properties are complete: no <b/> means not bold
  if (on(v('b'))) f.bold = true; else if (explicit) f.bold = false;
  if (on(v('i'))) f.italic = true; else if (explicit) f.italic = false;
  if (on(v('u'))) f.underline = true; else if (explicit) f.underline = false;
  if (on(v('strike'))) f.strike = true;
  const c = /<color\b[^>]*\/?>/.exec(xml)?.[0]; const col = sheetColor(c, theme); if (col) f.color = col;
  return f;
}
async function readStyles(zip: JSZip, theme: string[]): Promise<Styles> {
  const x = (await zip.file('xl/styles.xml')?.async('string')) ?? '';
  const block = (n: string) => new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`).exec(x)?.[1] ?? '';
  const fmts = new Map<number, string>();
  for (const m of block('numFmts').matchAll(/<numFmt\b([^>]*)\/>/g)) fmts.set(Number(attr(m[1], 'numFmtId')), xmlUnesc(attr(m[1], 'formatCode') ?? 'General'));
  const fonts = [...block('fonts').matchAll(/<font\b[^>]*?(?:\/>|>([\s\S]*?)<\/font>)/g)].map((m) => fontOf(m[1] ?? '', theme));
  const fills = [...block('fills').matchAll(/<fill\b[^>]*?(?:\/>|>([\s\S]*?)<\/fill>)/g)].map((m) => {
    const p = /<patternFill\b([^>]*?)(?:\/>|>([\s\S]*?)<\/patternFill>)/.exec(m[1] ?? '');
    if (p) {
      const type = attr(p[1], 'patternType');
      if (!type || type === 'none') return undefined;
      const fg = sheetColor(/<fgColor\b[^>]*\/?>/.exec(p[2] ?? '')?.[0], theme), bg = sheetColor(/<bgColor\b[^>]*\/?>/.exec(p[2] ?? '')?.[0], theme);
      if (type === 'solid') return fg ?? bg ?? '#000000';
      if (type === 'gray125' || type === 'gray0625') return undefined;
      return fg ?? bg; // other patterns: their main colour
    }
    const g = /<gradientFill\b[\s\S]*?<stop\b[^>]*>([\s\S]*?)<\/stop>/.exec(m[1] ?? '');
    return g ? sheetColor(/<color\b[^>]*\/?>/.exec(g[1])?.[0], theme) : undefined;
  });
  const borders = [...block('borders').matchAll(/<border\b[^>]*?(?:\/>|>([\s\S]*?)<\/border>)/g)].map((m) => {
    const out: CellStyle['border'] = {};
    for (const [k, tag] of [['l', 'left'], ['r', 'right'], ['t', 'top'], ['b', 'bottom']] as const) {
      const s = new RegExp(`<${tag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`).exec(m[1] ?? '');
      const style = s ? attr(s[1], 'style') : undefined;
      if (style && style !== 'none') out[k] = { style, color: sheetColor(/<color\b[^>]*\/?>/.exec(s![2] ?? '')?.[0], theme) ?? '#000000' };
    }
    return out;
  });
  const xfs = [...block('cellXfs').matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => m[0]);
  return { fonts, fills, borders, xfs, fmts };
}
function cellStyle(i: number, st: Styles): CellStyle {
  const xf = st.xfs[i] ?? st.xfs[0] ?? '<xf/>';
  const head = /<xf\b([^>]*)>?/.exec(xf)?.[1] ?? '';
  const n = (k: string) => Number(attr(head, k) ?? 0);
  const al = /<alignment\b([^>]*)\/?>/.exec(xf)?.[1] ?? '';
  const id = n('numFmtId');
  const s: CellStyle = { font: st.fonts[n('fontId')] ?? {}, border: st.borders[n('borderId')] ?? {}, fmt: st.fmts.get(id) ?? BUILTIN_FMT[id] ?? 'General' };
  const fill = st.fills[n('fillId')]; if (fill) s.fill = fill;
  const h = attr(al, 'horizontal'); if (h && h !== 'general') s.h = h;
  const v = attr(al, 'vertical'); if (v) s.v = v;
  if (attr(al, 'wrapText') === '1' || attr(al, 'wrapText') === 'true') s.wrap = true;
  if (attr(al, 'indent')) s.indent = Number(attr(al, 'indent'));
  if (attr(al, 'textRotation')) s.rotate = Number(attr(al, 'textRotation'));
  return s;
}

/** Rich-text runs (<r><rPr/><t/></r>) */
export function parseRuns(xml: string, theme: string[]): Run[] {
  return [...xml.matchAll(/<r>([\s\S]*?)<\/r>/g)].map((m) => {
    const pr = /<rPr>([\s\S]*?)<\/rPr>/.exec(m[1])?.[1];
    const t = xmlUnesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
    return pr ? { t, font: fontOf(pr, theme, true) } : { t };
  });
}

// ---------------------------------------------------------------- drawings
function dmlRuns(p: string, theme: string[], dflt: FontCss): Run[] {
  const runs: Run[] = [];
  for (const m of p.matchAll(/<a:(r|br|fld)\b[^>]*?(?:\/>|>([\s\S]*?)<\/a:\1>)/g)) {
    if (m[1] === 'br') { runs.push({ t: '\n' }); continue; }
    const pr = /<a:rPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:rPr>)/.exec(m[2] ?? '');
    const t = xmlUnesc(/<a:t>([\s\S]*?)<\/a:t>/.exec(m[2] ?? '')?.[1] ?? '');
    const f: FontCss = { ...dflt };
    if (pr) {
      if (attr(pr[1], 'sz')) f.size = Number(attr(pr[1], 'sz')) / 100;
      if (attr(pr[1], 'b') !== undefined) f.bold = attr(pr[1], 'b') === '1';
      if (attr(pr[1], 'i') !== undefined) f.italic = attr(pr[1], 'i') === '1';
      if (attr(pr[1], 'u') && attr(pr[1], 'u') !== 'none') f.underline = true;
      const fill = /<a:solidFill>([\s\S]*?)<\/a:solidFill>/.exec(pr[2] ?? '')?.[1]; const c = dmlColor(fill, theme); if (c) f.color = c;
      const latin = /<a:latin typeface="([^"]+)"/.exec(pr[2] ?? '')?.[1]; if (latin && !latin.startsWith('+')) f.family = latin;
    }
    runs.push({ t, font: f });
  }
  return runs;
}

async function readDrawings(zip: JSZip, sheetPath: string, geo: Geometry, theme: string[], dfltFont: FontCss): Promise<Shape[]> {
  const shapes: Shape[] = [];
  for (const d of await relTargets(zip, sheetPath, 'drawing')) {
    const f = zip.file(d); if (!f) continue;
    const dx = await f.async('string');
    const imgs = new Map<string, string>();
    const rels = zip.file(d.replace(/([^/]+)$/, '_rels/$1.rels'));
    if (rels) {
      const dir = d.replace(/[^/]+$/, '');
      for (const m of (await rels.async('string')).matchAll(/<Relationship\b[^>]*>/g)) {
        const id = attr(m[0], 'Id'), target = attr(m[0], 'Target');
        if (!id || !target || !/\/image"/.test(m[0])) continue;
        const p = norm(dir + target), file = zip.file(p);
        if (!file) continue;
        const ext = p.split('.').pop()!.toLowerCase();
        const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', webp: 'image/webp' } as any)[ext];
        if (mime) imgs.set(id, `data:${mime};base64,${(await file.async('nodebuffer')).toString('base64')}`);
      }
    }
    for (const m of dx.matchAll(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:\1>/g)) {
      const a = m[0];
      const pt = (tag: string) => {
        const t = new RegExp(`<xdr:${tag}>([\\s\\S]*?)</xdr:${tag}>`).exec(a)?.[1]; if (!t) return null;
        const n = (k: string) => Number(new RegExp(`<xdr:${k}>(-?\\d+)</xdr:${k}>`).exec(t)?.[1] ?? 0);
        return { x: geo.colX(n('col')) + n('colOff') / EMU_PX, y: geo.rowY(n('row')) + n('rowOff') / EMU_PX };
      };
      const from = pt('from') ?? (() => { const p = /<xdr:pos\b[^>]*x="(-?\d+)"[^>]*y="(-?\d+)"/.exec(a); return p ? { x: Number(p[1]) / EMU_PX, y: Number(p[2]) / EMU_PX } : null; })();
      if (!from) continue;
      const ext = /<xdr:ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/.exec(a);
      const to = pt('to') ?? (ext ? { x: from.x + Number(ext[1]) / EMU_PX, y: from.y + Number(ext[2]) / EMU_PX } : null);
      if (!to) continue;
      const box = { x: from.x, y: from.y, w: Math.max(0, to.x - from.x), h: Math.max(0, to.y - from.y) };
      shapes.push(...anchorShapes(a, box, imgs, theme, dfltFont));
    }
  }
  return shapes;
}
const norm = (p: string) => { const out: string[] = []; for (const s of p.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); } return out.join('/'); };

function anchorShapes(a: string, box: { x: number; y: number; w: number; h: number }, imgs: Map<string, string>, theme: string[], dfltFont: FontCss): Shape[] {
  const out: Shape[] = [];
  // pictures
  for (const p of a.matchAll(/<xdr:pic>([\s\S]*?)<\/xdr:pic>/g)) {
    const id = /<a:blip\b[^>]*r:embed="([^"]+)"/.exec(p[1])?.[1];
    const src = id ? imgs.get(id) : undefined;
    // a cropped picture (Excel's "Crop"): fractions cut off each side
    const cr = /<a:srcRect\b([^>]*)\/?>/.exec(p[1])?.[1] ?? '';
    const side = (k: string) => Math.max(0, Math.min(0.99, Number(new RegExp(`\\b${k}="(-?\\d+)"`).exec(cr)?.[1] ?? 0) / 100000));
    const crop = { l: side('l'), t: side('t'), r: side('r'), b: side('b') };
    if (src) out.push({ kind: 'pic', ...box, src, ...(crop.l || crop.t || crop.r || crop.b ? { crop } : {}) });
  }
  // connectors (lines)
  for (const c of a.matchAll(/<xdr:cxnSp\b[\s\S]*?<\/xdr:cxnSp>/g)) {
    const ln = /<a:ln\b([^>]*)>([\s\S]*?)<\/a:ln>/.exec(c[0]);
    const xfrm = /<a:xfrm\b([^>]*)>/.exec(c[0])?.[1] ?? '';
    out.push({ kind: 'line', ...box, stroke: ln ? dmlColor(ln[2], theme) ?? (/<a:noFill\/>/.test(ln[2]) ? null : '#000000') : dmlColor(/<xdr:style>[\s\S]*?<a:lnRef\b[^>]*>([\s\S]*?)<\/a:lnRef>/.exec(c[0])?.[1], theme) ?? '#000000',
      strokeW: ln && attr(ln[1], 'w') ? Math.max(1, Number(attr(ln[1], 'w')) / EMU_PX) : 1, flipH: attr(xfrm, 'flipH') === '1', flipV: attr(xfrm, 'flipV') === '1' });
  }
  // shapes and text boxes
  for (const s of a.matchAll(/<xdr:sp\b[\s\S]*?<\/xdr:sp>/g)) {
    const x = s[0];
    if (/<a14:hiddenFill/.test(x) && /<xdr:cNvSpPr\b[^>]*\/>/.test(x) && !/<a:t>/.test(x) && /<a:noFill\/>/.test(x) && /<a:ln\b[^>]*>\s*<a:noFill\/>/.test(x)) continue;
    const spPr = /<xdr:spPr\b[^>]*>([\s\S]*?)<\/xdr:spPr>/.exec(x)?.[1] ?? '';
    const style = /<xdr:style>([\s\S]*?)<\/xdr:style>/.exec(x)?.[1] ?? '';
    const geom = /<a:prstGeom prst="(\w+)"/.exec(spPr)?.[1] ?? 'rect';
    const lnM = /<a:ln\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:ln>)/.exec(spPr);
    const lnNone = !!lnM && /<a:noFill\/>/.test(lnM[2] ?? '');
    const fillNone = /^(?:(?!<a:ln\b)[\s\S])*<a:noFill\/>/.test(spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/, ''));
    const fillXml = /<a:solidFill>([\s\S]*?)<\/a:solidFill>/.exec(spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/, '').replace(/<a:extLst>[\s\S]*?<\/a:extLst>/g, ''))?.[1];
    const fill = fillNone ? null : dmlColor(fillXml, theme) ?? (style ? dmlColor(/<a:fillRef\b[^>]*>([\s\S]*?)<\/a:fillRef>/.exec(style)?.[1], theme) : null);
    const stroke = lnNone ? null : dmlColor(lnM?.[2], theme) ?? (style ? dmlColor(/<a:lnRef\b[^>]*>([\s\S]*?)<\/a:lnRef>/.exec(style)?.[1], theme) : null);
    const strokeW = lnM && attr(lnM[1], 'w') ? Math.max(0.75, Number(attr(lnM[1], 'w')) / EMU_PX) : 1;
    const body = /<xdr:txBody>([\s\S]*?)<\/xdr:txBody>/.exec(x)?.[1];
    const bodyPr = body ? /<a:bodyPr\b([^>]*)/.exec(body)?.[1] ?? '' : '';
    const ins = (k: string, d: number) => (attr(bodyPr, k) !== undefined ? Number(attr(bodyPr, k)) / EMU_PX : d);
    const paras = body ? [...body.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p\/>/g)].map((p) => {
      const ppr = /<a:pPr\b([^>]*)/.exec(p[1] ?? '')?.[1] ?? '';
      const endSz = /<a:endParaRPr\b[^>]*sz="(\d+)"/.exec(p[1] ?? '')?.[1];
      const runs = dmlRuns(p[1] ?? '', theme, { ...dfltFont, size: endSz ? Number(endSz) / 100 : dfltFont.size });
      return { align: attr(ppr, 'algn'), runs: runs.length ? runs : [{ t: '', font: { ...dfltFont, size: endSz ? Number(endSz) / 100 : dfltFont.size } }] };
    }) : undefined;
    const hasText = !!paras?.some((p) => p.runs.some((r) => r.t.trim()));
    if (!fill && !stroke && !hasText) continue;
    const adj = /<a:gd name="adj" fmla="val (\d+)"/.exec(spPr)?.[1];
    out.push({ kind: 'shape', ...box, geom, fill, stroke, strokeW, radius: geom === 'roundRect' ? Math.min(box.w, box.h) * (adj ? Number(adj) : 16667) / 1e5 : geom === 'ellipse' ? -1 : 0,
      paras: hasText ? paras : undefined, anchor: attr(bodyPr, 'anchor') ?? 't', inset: [ins('tIns', 4.8), ins('rIns', 9.6), ins('bIns', 4.8), ins('lIns', 9.6)] });
  }
  return out;
}

/** Legacy form controls (option buttons, check boxes) with their checked state. */
async function readControls(zip: JSZip, sheetPath: string, sx: string, geo: Geometry): Promise<Shape[]> {
  const out: Shape[] = [];
  const relsFile = zip.file(sheetPath.replace(/([^/]+)$/, '_rels/$1.rels'));
  if (!relsFile) return out;
  const rels = await relsFile.async('string');
  const dir = sheetPath.replace(/[^/]+$/, '');
  for (const m of sx.matchAll(/<control\b([^>]*)>([\s\S]*?)<\/control>/g)) {
    const rid = attr(m[1], 'r:id');
    const rel = rid ? new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*>`).exec(rels)?.[0] : undefined;
    const target = rel ? attr(rel, 'Target') : undefined;
    const pr = target ? await zip.file(norm(dir + target))?.async('string') : undefined;
    const type = pr ? attr(pr, 'objectType') : undefined;
    if (type !== 'Radio' && type !== 'CheckBox') continue;
    const pt = (tag: string) => {
      const t = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m[2])?.[1]; if (!t) return null;
      const n = (k: string) => Number(new RegExp(`<xdr:${k}>(-?\\d+)</xdr:${k}>`).exec(t)?.[1] ?? 0);
      return { x: geo.colX(n('col')) + n('colOff') / EMU_PX, y: geo.rowY(n('row')) + n('rowOff') / EMU_PX };
    };
    const a = pt('from'), b = pt('to');
    if (!a || !b) continue;
    out.push({ kind: 'control', control: type === 'Radio' ? 'radio' : 'checkbox', checked: /checked="Checked"/.test(pr!), x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
  }
  return out;
}

// ---------------------------------------------------------------- geometry
interface Geometry { colW: (c: number) => number; rowH: (r: number) => number; colX: (c: number) => number; rowY: (r: number) => number }
function geometry(sx: string): Geometry {
  const fmt = /<sheetFormatPr\b([^>]*)>/.exec(sx)?.[1] ?? '';
  const defW = Number(attr(fmt, 'defaultColWidth') ?? (Number(attr(fmt, 'baseColWidth') ?? 8) + 0.83));
  const defH = Number(attr(fmt, 'defaultRowHeight') ?? 15);
  const widths = new Map<number, number>();
  for (const m of sx.matchAll(/<col\b([^>]*)\/?>/g)) {
    const min = Number(attr(m[1], 'min')), max = Math.min(Number(attr(m[1], 'max')), 300), w = Number(attr(m[1], 'width') ?? defW);
    for (let c = min; c <= max; c++) widths.set(c - 1, attr(m[1], 'hidden') === '1' ? 0 : w);
  }
  const heights = new Map<number, number>();
  for (const m of sx.matchAll(/<row\b([^>]*?)\/?>/g)) {
    const r = Number(attr(m[1], 'r')) - 1;
    if (attr(m[1], 'hidden') === '1') heights.set(r, 0); else if (attr(m[1], 'ht')) heights.set(r, Number(attr(m[1], 'ht')));
  }
  const colW = (c: number) => Math.round((widths.get(c) ?? defW) * 7);
  const rowH = (r: number) => Math.round((heights.get(r) ?? defH) * 4 / 3 * 100) / 100;
  const cx: number[] = [0], ry: number[] = [0];
  const colX = (c: number) => { while (cx.length <= c) cx.push(cx[cx.length - 1] + colW(cx.length - 1)); return cx[c]; };
  const rowY = (r: number) => { while (ry.length <= r) ry.push(ry[ry.length - 1] + rowH(ry.length - 1)); return ry[r]; };
  return { colW, rowH, colX, rowY };
}

// ---------------------------------------------------------------- main
export async function sheetLayout(buf: Buffer, trace?: Map<string, TraceCell>): Promise<SheetLayout> {
  const zip = await JSZip.loadAsync(buf);
  const theme = await themeColors(zip);
  const st = await readStyles(zip, theme);
  const shared = await sharedStrings(zip);
  const sharedXml = zip.file('xl/sharedStrings.xml') ? [...(await zip.file('xl/sharedStrings.xml')!.async('string')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => m[1]) : [];
  const sheetPath = await firstSheetPath(zip);
  const sx = await zip.file(sheetPath)!.async('string');
  const geo = geometry(sx);
  const rows = parseRows(sx.slice(sx.indexOf('>', sx.indexOf('<sheetData')) + 1, sx.indexOf('</sheetData>')));
  const merges = [...sx.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\/>/g)].map((m) => ({ c1: colNum(m[1]), r1: Number(m[2]), c2: colNum(m[3]), r2: Number(m[4]) }));
  const colStyle = new Map<number, number>();
  for (const m of sx.matchAll(/<col\b([^>]*)\/?>/g)) if (attr(m[1], 'style')) for (let c = Number(attr(m[1], 'min')); c <= Math.min(Number(attr(m[1], 'max')), 300); c++) colStyle.set(c, Number(attr(m[1], 'style')));

  const styleIdx = new Map<number, number>();
  const styles: CellStyle[] = [];
  const useStyle = (i: number) => { if (!styleIdx.has(i)) { styleIdx.set(i, styles.length); styles.push(cellStyle(i, st)); } return styleIdx.get(i)!; };
  const visible = (s: CellStyle) => !!s.fill || !!(s.border.l || s.border.r || s.border.t || s.border.b);

  const cells: LayoutCell[] = [];
  const covered = new Set<string>();
  for (const m of merges) for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) if (r !== m.r1 || c !== m.c1) covered.add(`${c},${r}`);
  let maxC = 0, maxR = 0;
  const seen = new Set<string>();
  for (const row of rows) {
    const rowS = attr(row.attrs, 'customFormat') === '1' && attr(row.attrs, 's') ? Number(attr(row.attrs, 's')) : undefined;
    for (const c of row.cells) {
      if (covered.has(`${c.col},${row.r}`)) continue;
      const ref = `${numToCol(c.col)}${row.r}`;
      const sId = attr(c.attrs, 's') !== undefined ? Number(attr(c.attrs, 's')) : rowS ?? colStyle.get(c.col) ?? 0;
      const style = cellStyle(sId, st);
      const out: LayoutCell = { ref, r: row.r, c: c.col, s: 0 };
      const tr = trace?.get(ref);
      const t = attr(c.attrs, 't');
      const formula = tr?.formula ?? cellFormula(c);
      if (formula) out.f = formula;
      else if (tr?.text && tr.text.includes('{{')) { out.tpl = tr.text; if (tr.runs) out.runs = parseRuns(tr.runs, theme); }
      else if (t === 's') {
        const v = /<v>(\d+)<\/v>/.exec(c.inner); const i = v ? Number(v[1]) : -1;
        out.v = shared[i] ?? '';
        if (/<r>/.test(sharedXml[i] ?? '')) out.runs = parseRuns(sharedXml[i], theme);
      } else if (t === 'inlineStr') {
        out.v = cellText(c, shared) ?? '';
        const is = /<is>([\s\S]*?)<\/is>/.exec(c.inner)?.[1] ?? '';
        if (/<r>/.test(is)) out.runs = parseRuns(is, theme);
      } else if (t === 'b') out.v = /<v>1<\/v>/.test(c.inner);
      else if (t === 'str' || t === 'e') out.v = xmlUnesc(/<v>([\s\S]*?)<\/v>/.exec(c.inner)?.[1] ?? '');
      else { const v = /<v>([\s\S]*?)<\/v>/.exec(c.inner)?.[1]; if (v !== undefined) out.v = Number(v); }
      if (tr && tr.line !== null) out.line = tr.line;
      const has = out.f !== undefined || out.tpl !== undefined || (out.v !== undefined && out.v !== '');
      const merge = merges.find((mm) => mm.c1 === c.col && mm.r1 === row.r);
      if (!has && !visible(style) && !merge) continue;
      if (merge) { out.cs = merge.c2 - merge.c1 + 1; out.rs = merge.r2 - merge.r1 + 1; }
      out.s = useStyle(sId);
      cells.push(out); seen.add(`${c.col},${row.r}`);
      if (has || visible(style)) { maxC = Math.max(maxC, c.col + (out.cs ?? 1) - 1); maxR = Math.max(maxR, row.r + (out.rs ?? 1) - 1); }
    }
  }
  // merged ranges whose first cell is not written
  for (const m of merges) if (!seen.has(`${m.c1},${m.r1}`)) cells.push({ ref: `${numToCol(m.c1)}${m.r1}`, r: m.r1, c: m.c1, cs: m.c2 - m.c1 + 1, rs: m.r2 - m.r1 + 1, s: useStyle(colStyle.get(m.c1) ?? 0) });

  const defaultFont: FontCss = { family: 'Calibri', size: 11, ...(st.fonts[0] ?? {}) };
  const shapes = [...await readDrawings(zip, sheetPath, geo, theme, defaultFont), ...await readControls(zip, sheetPath, sx, geo)];
  // labels for controls: text in the VML control, if any
  for (const s of shapes) { maxC = Math.max(maxC, colAt(geo, s.x + s.w)); maxR = Math.max(maxR, rowAt(geo, s.y + s.h)); }
  maxC = Math.max(maxC, 1); maxR = Math.max(maxR, 1);
  const cols = Array.from({ length: maxC }, (_, i) => geo.colW(i));
  const rowsH = Array.from({ length: maxR }, (_, i) => geo.rowH(i));
  return { cols, rows: rowsH, cells: cells.filter((c) => c.c <= maxC && c.r <= maxR), styles, shapes, defaultFont, width: geo.colX(maxC), height: geo.rowY(maxR) };
}
const colNum = (c: string) => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colAt = (g: Geometry, x: number) => { let c = 0; while (g.colX(c + 1) < x && c < 300) c++; return c + 1; };
const rowAt = (g: Geometry, y: number) => { let r = 0; while (g.rowY(r + 1) < y && r < 5000) r++; return r + 1; };
