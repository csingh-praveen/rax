'use client';
/**
 * Draws a sheet layout from the API (column widths, row heights, merged cells, fonts, fills, borders,
 * number formats, pictures, shapes, form controls) the way Excel lays it out, so an invoice on screen looks
 * like its Excel/PDF output. Placeholder values are drawn as clickable spans for editing.
 */
import { CSSProperties, ReactNode, useMemo } from 'react';
import { formatValue } from '@/lib/xlsxFormat';

export interface FontCss { family?: string; size?: number; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string }
export interface Run { t: string; font?: FontCss }
export interface CellStyle {
  font: FontCss; fill?: string; border: Partial<Record<'l' | 'r' | 't' | 'b', { style: string; color: string }>>;
  h?: string; v?: string; wrap?: boolean; indent?: number; rotate?: number; fmt: string;
}
export interface LayoutCell { ref: string; r: number; c: number; rs?: number; cs?: number; s: number; v?: string | number | boolean | null; runs?: Run[]; tpl?: string; f?: string; line?: number }
export interface Shape {
  kind: 'pic' | 'shape' | 'line' | 'control'; x: number; y: number; w: number; h: number;
  src?: string; crop?: { l: number; t: number; r: number; b: number }; geom?: string; radius?: number; fill?: string | null; stroke?: string | null; strokeW?: number; flipH?: boolean; flipV?: boolean;
  paras?: { align?: string; runs: Run[] }[]; anchor?: string; inset?: [number, number, number, number];
  control?: 'radio' | 'checkbox'; checked?: boolean;
}
export interface SheetLayout { cols: number[]; rows: number[]; cells: LayoutCell[]; styles: CellStyle[]; shapes: Shape[]; defaultFont: FontCss; width: number; height: number }

/** A placeholder inside a cell: {{key}} or {{line.key}} on line `line` */
export interface Ph { key: string; line: number | null }
/** What a cell shows: a value to format (number, date serial, text), or text pieces with placeholders */
export type Shown = { kind: 'value'; value: unknown; ph?: Ph } | { kind: 'text'; pieces: { t: string; font?: FontCss; ph?: Ph }[] };

const FALLBACK = ', "Helvetica Neue", Arial, sans-serif';
export function fontCss(f: FontCss | undefined, base?: FontCss): CSSProperties {
  const x = { ...base, ...f };
  return {
    fontFamily: x.family ? `"${x.family}"${FALLBACK}` : undefined, fontSize: x.size ? `${x.size}pt` : undefined,
    fontWeight: x.bold ? 700 : x.bold === false ? 400 : undefined, fontStyle: x.italic ? 'italic' : x.italic === false ? 'normal' : undefined,
    textDecoration: [x.underline && 'underline', x.strike && 'line-through'].filter(Boolean).join(' ') || undefined, color: x.color,
  };
}
const BORDER_W: Record<string, number> = { hair: 1, thin: 1, dotted: 1, dashed: 1, dashDot: 1, dashDotDot: 1, slantDashDot: 2, medium: 2, mediumDashed: 2, mediumDashDot: 2, mediumDashDotDot: 2, thick: 3, double: 3 };
const dash = (s: string) => (/dotted|hair/.test(s) ? '1 2' : /dashDotDot/.test(s) ? '6 2 1 2 1 2' : /dashDot/.test(s) ? '6 2 1 2' : /dashed/i.test(s) ? '4 2' : undefined);

export function SheetView({ layout, shown, renderPh, zoom = 1, overlay }: {
  layout: SheetLayout;
  /** what each cell shows */
  shown: (cell: LayoutCell) => Shown | null;
  /** how a placeholder value is drawn (editable span etc.) */
  renderPh?: (ph: Ph, text: string, font: CSSProperties) => ReactNode;
  zoom?: number;
  overlay?: ReactNode;
}) {
  const { cols, rows, styles } = layout;
  const colX = useMemo(() => cols.reduce<number[]>((a, w) => (a.push(a[a.length - 1] + w), a), [0]), [cols]);
  const rowY = useMemo(() => rows.reduce<number[]>((a, h) => (a.push(a[a.length - 1] + h), a), [0]), [rows]);
  const rect = (c: LayoutCell) => {
    const c1 = c.c - 1, r1 = c.r - 1, c2 = Math.min(c1 + (c.cs ?? 1), cols.length), r2 = Math.min(r1 + (c.rs ?? 1), rows.length);
    return { x: colX[c1] ?? 0, y: rowY[r1] ?? 0, w: (colX[c2] ?? 0) - (colX[c1] ?? 0), h: (rowY[r2] ?? 0) - (rowY[r1] ?? 0) };
  };
  const shownAll = layout.cells.map((c) => ({ c, s: shown(c) }));
  // which cells have something in them, for text that spills into empty neighbours (as in Excel)
  const filled = new Set<string>();
  const covered = new Set<string>();
  for (const { c, s } of shownAll) {
    const has = s && (s.kind === 'value' ? s.value !== null && s.value !== undefined && s.value !== '' : s.pieces.some((p) => p.t || p.ph));
    if (has) filled.add(`${c.c},${c.r}`);
    if ((c.cs ?? 1) > 1 || (c.rs ?? 1) > 1) for (let r = c.r; r < c.r + (c.rs ?? 1); r++) for (let k = c.c; k < c.c + (c.cs ?? 1); k++) covered.add(`${k},${r}`);
  }
  const free = (col: number, row: number) => col >= 1 && col <= cols.length && !filled.has(`${col},${row}`) && !covered.has(`${col},${row}`);

  const base = layout.defaultFont;
  const lines: ReactNode[] = [];
  const cellsOut: ReactNode[] = [];
  const fills: ReactNode[] = [];
  for (const { c, s } of shownAll) {
    const st = styles[c.s] ?? styles[0];
    const r = rect(c);
    if (r.w <= 0 || r.h <= 0) continue;
    if (st?.fill) fills.push(<div key={`f${c.ref}`} style={{ position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h, background: st.fill }} />);
    for (const [side, b] of Object.entries(st?.border ?? {}) as [string, { style: string; color: string }][]) {
      if (!b) continue;
      const w = BORDER_W[b.style] ?? 1;
      const [x1, y1, x2, y2] = side === 'l' ? [r.x, r.y, r.x, r.y + r.h] : side === 'r' ? [r.x + r.w, r.y, r.x + r.w, r.y + r.h] : side === 't' ? [r.x, r.y, r.x + r.w, r.y] : [r.x, r.y + r.h, r.x + r.w, r.y + r.h];
      if (b.style === 'double') {
        const dx = side === 'l' || side === 'r' ? 1 : 0, dy = dx ? 0 : 1;
        lines.push(<line key={`${c.ref}${side}a`} x1={x1 - dx} y1={y1 - dy} x2={x2 - dx} y2={y2 - dy} stroke={b.color} strokeWidth={1} />, <line key={`${c.ref}${side}b`} x1={x1 + dx} y1={y1 + dy} x2={x2 + dx} y2={y2 + dy} stroke={b.color} strokeWidth={1} />);
      } else lines.push(<line key={`${c.ref}${side}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke={b.color} strokeWidth={w} strokeDasharray={dash(b.style)} shapeRendering="crispEdges" />);
    }
    if (!s) continue;
    const font = fontCss(st?.font, base);
    let content: ReactNode = null, isNumber = false, left: string | undefined, color: string | undefined;
    if (s.kind === 'value') {
      if (s.value === null || s.value === undefined || s.value === '') continue;
      const f = formatValue(s.value, st?.fmt ?? 'General');
      if (!f.text && !f.left) continue;
      content = s.ph && renderPh ? renderPh(s.ph, f.text, font) : f.text; left = f.left; color = f.color;
      isNumber = typeof s.value === 'number';
    } else {
      if (!s.pieces.length) continue;
      const fmtText = st?.fmt && st.fmt.includes('@') && st.fmt !== '@' ? st.fmt : null;
      content = s.pieces.map((p, i) => {
        const pf = p.font ? fontCss(p.font, { ...base, ...st?.font }) : undefined;
        if (p.ph && renderPh) return <span key={i} style={pf}>{renderPh(p.ph, p.t, { ...font, ...pf })}</span>;
        return <span key={i} style={pf}>{fmtText ? formatValue(p.t, fmtText).text : p.t}</span>;
      });
    }
    const h = st?.h ?? (isNumber ? 'right' : typeof (s as any).value === 'boolean' ? 'center' : 'left');
    const v = st?.v ?? 'bottom';
    const wrap = !!st?.wrap || h === 'justify' && !isNumber || v === 'justify' && !isNumber || h === 'distributed';
    // room for text that does not wrap: spill over empty cells next to it
    let x = r.x, w = r.w;
    if (!wrap && !isNumber && (c.cs ?? 1) === 1 && (c.rs ?? 1) === 1 && !left) {
      if (h === 'left' || h === 'general' || h === 'fill') { let k = c.c + 1; while (free(k, c.r) && k <= cols.length) { w += cols[k - 1]; k++; } }
      else if (h === 'right') { let k = c.c - 1; while (free(k, c.r)) { x -= cols[k - 1]; w += cols[k - 1]; k--; } }
      else if (h === 'center' || h === 'centerContinuous') { let a = c.c - 1, b = c.c + 1, extra = 0; while (free(a, c.r) && free(b, c.r)) { extra += Math.min(cols[a - 1], cols[b - 1]); a--; b++; } x -= extra; w += 2 * extra; }
    }
    const pad = 2 + (st?.indent ? st.indent * 9 : 0);
    const justify = v === 'top' || v === 'justify' || v === 'distributed' ? 'flex-start' : v === 'center' ? 'center' : 'flex-end';
    const textAlign = (h === 'center' || h === 'centerContinuous' ? 'center' : h === 'right' ? 'right' : h === 'justify' || h === 'distributed' ? 'justify' : 'left') as CSSProperties['textAlign'];
    cellsOut.push(
      <div key={c.ref} data-ref={c.ref} style={{ position: 'absolute', left: x, top: r.y, width: w, height: r.h, display: 'flex', flexDirection: 'column', justifyContent: justify, overflow: 'hidden', zIndex: 1, pointerEvents: 'none' }}>
        <div style={{ ...font, ...(color ? { color } : {}), padding: `0 ${pad}px`, lineHeight: 1.22, textAlign, whiteSpace: wrap ? 'pre-wrap' : 'pre', wordBreak: wrap ? 'break-word' : undefined, display: left !== undefined ? 'flex' : 'block', justifyContent: left !== undefined ? 'space-between' : undefined, pointerEvents: 'auto' }}>
          {left !== undefined && <span>{left}</span>}
          <span>{content}</span>
        </div>
      </div>,
    );
  }

  const shapes = layout.shapes.map((sh, i) => {
    const box: CSSProperties = { position: 'absolute', left: sh.x, top: sh.y, width: Math.max(sh.w, 1), height: Math.max(sh.h, 1), zIndex: 2, pointerEvents: 'none' };
    if (sh.kind === 'pic') {
      if (!sh.crop) return <img key={`s${i}`} src={sh.src} alt="" style={{ ...box, objectFit: 'fill' }} />;
      // show only the cropped part, scaled to the box, as Excel does
      const c = sh.crop, iw = sh.w / Math.max(0.01, 1 - c.l - c.r), ih = sh.h / Math.max(0.01, 1 - c.t - c.b);
      return <div key={`s${i}`} style={{ ...box, overflow: 'hidden' }}><img src={sh.src} alt="" style={{ position: 'absolute', left: -c.l * iw, top: -c.t * ih, width: iw, height: ih, maxWidth: 'none' }} /></div>;
    }
    if (sh.kind === 'line') {
      const [x1, x2] = sh.flipH ? [sh.w, 0] : [0, sh.w], [y1, y2] = sh.flipV ? [sh.h, 0] : [0, sh.h];
      return <svg key={`s${i}`} style={{ ...box, overflow: 'visible' }} width={Math.max(sh.w, 1)} height={Math.max(sh.h, 1)}><line x1={x1} y1={y1} x2={x2} y2={y2} stroke={sh.stroke ?? '#000'} strokeWidth={sh.strokeW ?? 1} /></svg>;
    }
    if (sh.kind === 'control') {
      const d = Math.min(12, sh.h - 2);
      return <svg key={`s${i}`} style={box} width={sh.w} height={sh.h}>
        {sh.control === 'radio'
          ? <><circle cx={d / 2 + 2} cy={sh.h / 2} r={d / 2 - 0.5} fill="#fff" stroke="#777" />{sh.checked && <circle cx={d / 2 + 2} cy={sh.h / 2} r={d / 4} fill="#222" />}</>
          : <><rect x={2} y={sh.h / 2 - d / 2} width={d} height={d} fill="#fff" stroke="#777" />{sh.checked && <path d={`M${4} ${sh.h / 2} l${d / 3} ${d / 3} l${d / 2} ${-d / 1.6}`} stroke="#222" fill="none" strokeWidth={1.5} />}</>}
      </svg>;
    }
    const sw = sh.stroke ? sh.strokeW ?? 1 : 0;
    const rx = sh.radius === -1 ? undefined : sh.radius ?? 0;
    return (
      <div key={`s${i}`} style={box}>
        <svg width={sh.w} height={sh.h} style={{ position: 'absolute', inset: 0, overflow: 'visible' }}>
          {sh.geom === 'ellipse'
            ? <ellipse cx={sh.w / 2} cy={sh.h / 2} rx={sh.w / 2} ry={sh.h / 2} fill={sh.fill ?? 'none'} stroke={sh.stroke ?? 'none'} strokeWidth={sw} />
            : <rect x={sw / 2} y={sw / 2} width={Math.max(0, sh.w - sw)} height={Math.max(0, sh.h - sw)} rx={rx} fill={sh.fill ?? 'none'} stroke={sh.stroke ?? 'none'} strokeWidth={sw} />}
        </svg>
        {sh.paras && (
          <div style={{ position: 'absolute', inset: 0, padding: sh.inset ? `${sh.inset[0]}px ${sh.inset[1]}px ${sh.inset[2]}px ${sh.inset[3]}px` : 4, display: 'flex', flexDirection: 'column', justifyContent: sh.anchor === 'ctr' ? 'center' : sh.anchor === 'b' ? 'flex-end' : 'flex-start', overflow: 'hidden' }}>
            {sh.paras.map((p, j) => (
              <div key={j} style={{ textAlign: p.align === 'ctr' ? 'center' : p.align === 'r' ? 'right' : p.align === 'just' ? 'justify' : 'left', lineHeight: 1.2, whiteSpace: 'pre-wrap', minHeight: '1em' }}>
                {p.runs.map((r, k) => <span key={k} style={fontCss(r.font, base)}>{r.t}</span>)}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  });

  return (
    <div style={{ width: layout.width * zoom, height: layout.height * zoom, position: 'relative' }}>
      <div className="sheet-page" style={{ position: 'absolute', left: 0, top: 0, width: layout.width, height: layout.height, transform: `scale(${zoom})`, transformOrigin: '0 0', background: '#fff', color: '#000', overflow: 'hidden', ...fontCss(base) }}>
        {fills}
        <svg width={layout.width} height={layout.height} style={{ position: 'absolute', inset: 0, zIndex: 1, pointerEvents: 'none', overflow: 'visible' }}>{lines}</svg>
        {cellsOut}
        {shapes}
        {overlay}
      </div>
    </div>
  );
}

/** Split template text into literal text and {{placeholders}} */
export function splitTemplate(text: string, line: number | null, font?: FontCss) {
  const out: { t: string; font?: FontCss; ph?: Ph }[] = [];
  let last = 0;
  for (const m of text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    if (m.index! > last) out.push({ t: text.slice(last, m.index), font });
    const key = m[1];
    out.push({ t: '', font, ph: key.startsWith('line.') ? { key: key.slice(5), line } : { key, line: null } });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ t: text.slice(last), font });
  return out;
}
