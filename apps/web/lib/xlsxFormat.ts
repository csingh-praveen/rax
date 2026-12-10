/**
 * Excel number formats for the on-screen invoice: '#,##0.00', accounting formats with a fill character
 * ('_ [$₹-4009]\ * #,##0.00_ ' -> symbol on the left, number on the right), dates ('dd\-mmm\-yyyy'), percentages, text.
 */
export interface Formatted { text: string; left?: string; color?: string }

const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COLORS: Record<string, string> = { red: '#FF0000', blue: '#0000FF', green: '#00A000', black: '#000000', white: '#FFFFFF', magenta: '#FF00FF', cyan: '#00FFFF', yellow: '#FFFF00' };

export const serialToDate = (serial: number) => new Date(Math.round((serial - 25569) * 864e5));
export const dateToSerial = (iso: string) => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 864e5;

/** Split on ';' outside quotes and brackets */
function sections(code: string): string[] {
  const out: string[] = []; let cur = '', q = false, b = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\\' && !q) { cur += ch + (code[i + 1] ?? ''); i++; continue; }
    if (ch === '"') q = !q; else if (!q && ch === '[') b = true; else if (!q && ch === ']') b = false;
    if (ch === ';' && !q && !b) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

type Tok = { k: 'lit'; v: string } | { k: 'fill'; v: string } | { k: 'num'; v: string } | { k: 'date'; v: string } | { k: 'text' } | { k: 'color'; v: string } | { k: 'cond'; v: string };
function tokenize(sec: string): Tok[] {
  const t: Tok[] = [];
  let i = 0;
  const lit = (v: string) => { const last = t[t.length - 1]; if (last?.k === 'lit') last.v += v; else t.push({ k: 'lit', v }); };
  while (i < sec.length) {
    const ch = sec[i];
    if (ch === '"') { const j = sec.indexOf('"', i + 1); lit(sec.slice(i + 1, j < 0 ? undefined : j)); i = j < 0 ? sec.length : j + 1; continue; }
    if (ch === '\\') { lit(sec[i + 1] ?? ''); i += 2; continue; }
    if (ch === '_') { lit(' '); i += 2; continue; }
    if (ch === '*') { t.push({ k: 'fill', v: sec[i + 1] ?? ' ' }); i += 2; continue; }
    if (ch === '@') { t.push({ k: 'text' }); i++; continue; }
    if (ch === '[') {
      const j = sec.indexOf(']', i); const inner = sec.slice(i + 1, j);
      if (inner.startsWith('$')) lit(inner.slice(1).split('-')[0]);
      else if (/^[<>=]/.test(inner)) t.push({ k: 'cond', v: inner });
      else if (/^(h+|m+|s+)$/i.test(inner)) t.push({ k: 'date', v: `[${inner.toLowerCase()}]` });
      else if (COLORS[inner.toLowerCase()]) t.push({ k: 'color', v: COLORS[inner.toLowerCase()] });
      i = j + 1; continue;
    }
    const isNumStart = /[0#?]/.test(ch) || ((ch === '.' || ch === ',') && /[0#?]/.test(sec[i + 1] ?? '')) || (ch === '%' && t[t.length - 1]?.k === 'num');
    if (isNumStart) {
      let j = i, s = '';
      while (j < sec.length) {
        const c = sec[j];
        if (/[0#?.,%]/.test(c)) { s += c; j++; continue; }
        if (/[Ee]/.test(c) && /[+-]/.test(sec[j + 1] ?? '')) { s += c + sec[j + 1]; j += 2; continue; }
        break;
      }
      const last = t[t.length - 1];
      if (last?.k === 'num') last.v += s; else t.push({ k: 'num', v: s });
      i = j; continue;
    }
    if (ch === '?') { lit(' '); i++; continue; }
    const low = sec.slice(i).toLowerCase();
    const dm = /^(yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|am\/pm|a\/p)/.exec(low);
    if (dm && !/^(e)/.test(low)) { t.push({ k: 'date', v: dm[1] }); i += dm[1].length; continue; }
    lit(ch); i++;
  }
  return t;
}

function group(intPart: string) { return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

function formatNum(v: number, pat: string): string {
  let p = pat, scale = 1;
  const pct = p.includes('%');
  if (pct) { v *= 100; p = p.replace(/%/g, ''); }
  while (/,$/.test(p.replace(/[.]$/, ''))) { p = p.replace(/,(?=[.]?$)/, ''); scale *= 1000; }
  v /= scale;
  const exp = /[Ee][+-]/.exec(p);
  if (exp) {
    const [mant] = p.split(/[Ee][+-]/);
    const dec = (mant.split('.')[1] ?? '').replace(/[^0#?]/g, '').length;
    return v.toExponential(dec).toUpperCase().replace(/E\+?(-?)(\d)$/, 'E+$10$2').replace('E+-', 'E-');
  }
  const [ip, dp = ''] = p.split('.');
  const decMin = (dp.match(/0/g) ?? []).length, decMax = (dp.match(/[0#?]/g) ?? []).length;
  const grouping = ip.includes(',');
  const intMin = (ip.replace(/,/g, '').match(/0/g) ?? []).length;
  let s = Math.abs(v).toFixed(decMax);
  let [i, d = ''] = s.split('.');
  while (d.length > decMin && d.endsWith('0')) d = d.slice(0, -1);
  if (i === '0' && intMin === 0) i = '';
  i = i.padStart(intMin, '0');
  if (grouping) i = group(i);
  return (v < 0 ? '-' : '') + i + (d ? '.' + d : '') + (pct ? '%' : '');
}

function formatDate(v: number, toks: Tok[]): string {
  const d = serialToDate(v);
  const Y = d.getUTCFullYear(), M = d.getUTCMonth(), D = d.getUTCDate(), H = d.getUTCHours(), Mi = d.getUTCMinutes(), S = d.getUTCSeconds();
  const ampm = toks.some((t) => t.k === 'date' && /am\/pm|a\/p/.test(t.v));
  return toks.map((t, idx) => {
    if (t.k === 'lit') return t.v;
    if (t.k !== 'date') return '';
    const prevTime = toks.slice(0, idx).reverse().find((x) => x.k === 'date');
    const nextTime = toks.slice(idx + 1).find((x) => x.k === 'date');
    const isMin = /^m{1,2}$/.test(t.v) && ((prevTime && /^h/.test((prevTime as any).v)) || (nextTime && /^s/.test((nextTime as any).v)));
    switch (t.v) {
      case 'yyyy': return String(Y); case 'yy': return String(Y).slice(2);
      case 'mmmmm': return MON[M][0]; case 'mmmm': return MON[M]; case 'mmm': return MON[M].slice(0, 3);
      case 'mm': return isMin ? String(Mi).padStart(2, '0') : String(M + 1).padStart(2, '0');
      case 'm': return isMin ? String(Mi) : String(M + 1);
      case 'dddd': return DAY[d.getUTCDay()]; case 'ddd': return DAY[d.getUTCDay()].slice(0, 3);
      case 'dd': return String(D).padStart(2, '0'); case 'd': return String(D);
      case 'hh': return String(ampm ? (H % 12 || 12) : H).padStart(2, '0'); case 'h': return String(ampm ? (H % 12 || 12) : H);
      case 'ss': return String(S).padStart(2, '0'); case 's': return String(S);
      case 'am/pm': return H < 12 ? 'AM' : 'PM'; case 'a/p': return H < 12 ? 'A' : 'P';
      default: return '';
    }
  }).join('');
}

function general(v: number): string {
  if (!Number.isFinite(v)) return '#NUM!';
  if (Number.isInteger(v) && Math.abs(v) < 1e11) return String(v);
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e11 || a < 1e-9)) return v.toExponential(5).replace(/\.?0+e/, 'E').replace(/E\+?(-?)(\d)$/, 'E+$10$2').toUpperCase();
  return String(Number(v.toPrecision(10)));
}

export function formatValue(v: unknown, code: string): Formatted {
  if (v === null || v === undefined || v === '') return { text: '' };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE' };
  if (typeof v === 'string' && v.startsWith('#') && /^#[A-Z/0!?]+[!?]?$/.test(v)) return { text: v };
  const secs = sections(code || 'General');
  if (typeof v === 'string') {
    const sec = secs[3] ?? (secs.length === 1 && secs[0].includes('@') ? secs[0] : undefined);
    if (!sec) return { text: v };
    return render(tokenize(sec), v, null);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return { text: String(v) };
  if (!code || code === 'General') return { text: general(n) };
  let sec = secs[0], val = n;
  const conds = secs.map((s) => tokenize(s).find((t) => t.k === 'cond') as { v: string } | undefined);
  if (conds.some(Boolean)) {
    const test = (c: string) => { const m = /^(<=|>=|<>|<|>|=)(-?[\d.]+)/.exec(c); if (!m) return false; const x = Number(m[2]); return ({ '<': n < x, '>': n > x, '=': n === x, '<=': n <= x, '>=': n >= x, '<>': n !== x } as any)[m[1]]; };
    const i = conds.findIndex((c) => c && test(c.v));
    sec = secs[i >= 0 ? i : conds.findIndex((c) => !c) >= 0 ? conds.findIndex((c) => !c) : 0];
  } else if (n < 0 && secs.length > 1) { sec = secs[1]; val = Math.abs(n); }
  else if (n === 0 && secs.length > 2) sec = secs[2];
  if (sec === '') return { text: '' };
  return render(tokenize(sec), null, val);
}

function render(toks: Tok[], text: string | null, n: number | null): Formatted {
  const isDate = n !== null && toks.some((t) => t.k === 'date') && !toks.some((t) => t.k === 'num');
  let color: string | undefined;
  const parts: string[] = []; let fillAt = -1;
  if (isDate) return { text: formatDate(n!, toks), color: (toks.find((t) => t.k === 'color') as any)?.v };
  let numDone = false;
  for (const t of toks) {
    if (t.k === 'lit') parts.push(t.v);
    else if (t.k === 'fill') fillAt = parts.length;
    else if (t.k === 'text') parts.push(text ?? (n !== null ? general(n) : ''));
    else if (t.k === 'color') color = t.v;
    else if (t.k === 'num' && n !== null) { if (!numDone) parts.push(formatNum(n, t.v)); numDone = true; }
  }
  if (n !== null && !numDone && !toks.some((t) => t.k === 'text')) { /* format with only literals, e.g. "-" */ }
  if (fillAt >= 0) return { left: parts.slice(0, fillAt).join(''), text: parts.slice(fillAt).join(''), color };
  return { text: parts.join(''), color };
}
