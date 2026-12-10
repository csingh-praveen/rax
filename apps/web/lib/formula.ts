/**
 * A small Excel formula evaluator for the on-screen invoice, so totals and per-day rates update as you type,
 * the same way Excel works them out in the downloaded file. Covers what invoice templates use: arithmetic,
 * comparisons, & joins, cell and range references, and common functions (SUM, ROUND, IF, MIN, MAX, TEXT ...).
 */
import { formatValue } from './xlsxFormat';

export type Val = number | string | boolean | null | Err;
export class Err { constructor(public code: string) {} toString() { return this.code; } }
type Node =
  | { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'bool'; v: boolean } | { t: 'err'; v: string }
  | { t: 'ref'; ref: string } | { t: 'range'; a: string; b: string }
  | { t: 'un'; op: string; e: Node } | { t: 'bin'; op: string; l: Node; r: Node } | { t: 'pct'; e: Node }
  | { t: 'fn'; name: string; args: Node[] };

// ---------------------------------------------------------------- parsing
function lex(src: string) {
  const toks: { k: string; v: string }[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"') { let j = i + 1, s = ''; while (j < src.length) { if (src[j] === '"' && src[j + 1] === '"') { s += '"'; j += 2; continue; } if (src[j] === '"') break; s += src[j++]; } toks.push({ k: 'str', v: s }); i = j + 1; continue; }
    if (c === '#') { const m = /^#(?:N\/A|[A-Z0-9/]+[!?])/.exec(src.slice(i)); if (m) { toks.push({ k: 'err', v: m[0] }); i += m[0].length; continue; } }
    const num = /^(\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?/.exec(src.slice(i));
    if (num) { toks.push({ k: 'num', v: num[0] }); i += num[0].length; continue; }
    const ref = /^(?:(?:'[^']+'|[A-Za-z_][\w.]*)!)?\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?(?![\w(])/.exec(src.slice(i));
    if (ref) { toks.push({ k: 'ref', v: ref[4] ? `${ref[1]}${ref[2]}:${ref[3]}${ref[4]}`.toUpperCase() : `${ref[1]}${ref[2]}`.toUpperCase() }); i += ref[0].length; continue; }
    const id = /^[A-Za-z_][\w.]*/.exec(src.slice(i));
    if (id) { toks.push({ k: 'id', v: id[0].toUpperCase() }); i += id[0].length; continue; }
    const op = /^(<=|>=|<>|[-+*/^&=<>%(),;:])/.exec(src.slice(i));
    if (op) { toks.push({ k: 'op', v: op[0] === ';' ? ',' : op[0] }); i += op[0].length; continue; }
    throw new Error(`Unexpected "${c}"`);
  }
  return toks;
}

export function parse(src: string): Node {
  const toks = lex(src.replace(/^=/, '').replace(/^\+/, ''));
  let p = 0;
  const peek = () => toks[p], next = () => toks[p++];
  const isOp = (v: string) => peek()?.k === 'op' && peek().v === v;
  const PREC: Record<string, number> = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
  function primary(): Node {
    const t = next();
    if (!t) throw new Error('Unexpected end');
    if (t.k === 'num') return { t: 'num', v: Number(t.v) };
    if (t.k === 'str') return { t: 'str', v: t.v };
    if (t.k === 'err') return { t: 'err', v: t.v };
    if (t.k === 'ref') { const [a, b] = t.v.split(':'); return b ? { t: 'range', a, b } : { t: 'ref', ref: a }; }
    if (t.k === 'id') {
      if (isOp('(')) {
        next(); const args: Node[] = [];
        if (!isOp(')')) { do { if (isOp(',') || isOp(')')) args.push({ t: 'str', v: '' }); else args.push(expr(0)); } while (isOp(',') && next()); }
        if (!isOp(')')) throw new Error('Missing )'); next();
        return { t: 'fn', name: t.v.replace(/^_XLFN\./, ''), args };
      }
      if (t.v === 'TRUE' || t.v === 'FALSE') return { t: 'bool', v: t.v === 'TRUE' };
      return { t: 'err', v: '#NAME?' };
    }
    if (t.k === 'op' && t.v === '(') { const e = expr(0); if (!isOp(')')) throw new Error('Missing )'); next(); return e; }
    if (t.k === 'op' && (t.v === '-' || t.v === '+')) return { t: 'un', op: t.v, e: expr(4.5) };
    throw new Error(`Unexpected ${t.v}`);
  }
  function postfix(): Node { let e = primary(); while (isOp('%')) { next(); e = { t: 'pct', e }; } return e; }
  function expr(min: number): Node {
    let l = postfix();
    for (;;) {
      const t = peek();
      if (!t || t.k !== 'op' || PREC[t.v] === undefined || PREC[t.v] < min) break;
      next();
      const r = expr(t.v === '^' ? PREC[t.v] : PREC[t.v] + 0.1);
      l = { t: 'bin', op: t.v, l, r };
    }
    return l;
  }
  const e = expr(0);
  if (p < toks.length) throw new Error('Unexpected input');
  return e;
}

// ---------------------------------------------------------------- evaluating
const colNum = (c: string) => c.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const numCol = (n: number) => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
export function rangeRefs(a: string, b: string): string[][] {
  const pa = /([A-Z]+)(\d+)/.exec(a)!, pb = /([A-Z]+)(\d+)/.exec(b)!;
  const c1 = Math.min(colNum(pa[1]), colNum(pb[1])), c2 = Math.max(colNum(pa[1]), colNum(pb[1]));
  const r1 = Math.min(+pa[2], +pb[2]), r2 = Math.max(+pa[2], +pb[2]);
  const out: string[][] = [];
  for (let r = r1; r <= r2; r++) { const row: string[] = []; for (let c = c1; c <= c2; c++) row.push(`${numCol(c)}${r}`); out.push(row); }
  return out;
}

export const excelRound = (x: number, d: number) => { const f = 10 ** d; return Math.sign(x) * Math.round(Math.abs(x) * f * (1 + Number.EPSILON)) / f; };
const isErr = (v: unknown): v is Err => v instanceof Err;
const toNum = (v: Val): number | Err => {
  if (isErr(v)) return v;
  if (v === null || v === '') return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/,/g, '').trim());
  return Number.isFinite(n) && String(v).trim() !== '' ? n : new Err('#VALUE!');
};
const toStr = (v: Val): string => (v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? String(Number(v.toPrecision(15))) : String(v));
const toBool = (v: Val): boolean | Err => (isErr(v) ? v : typeof v === 'string' ? (v.toUpperCase() === 'TRUE' ? true : v.toUpperCase() === 'FALSE' ? false : new Err('#VALUE!')) : !!toNum(v));

export type Lookup = (ref: string) => Val;

export function evaluate(node: Node, get: Lookup): Val {
  const flat = (args: Node[]): Val[] => args.flatMap((a) => (a.t === 'range' ? rangeRefs(a.a, a.b).flat().map(get) : [ev(a)]));
  const nums = (args: Node[]): number[] | Err => {
    const out: number[] = [];
    for (const a of args) {
      if (a.t === 'range') { for (const v of rangeRefs(a.a, a.b).flat().map(get)) { if (isErr(v)) return v; if (typeof v === 'number') out.push(v); } }
      else { const v = ev(a); const n = toNum(v); if (isErr(n)) return n; out.push(n); }
    }
    return out;
  };
  const ev = (n: Node): Val => {
    switch (n.t) {
      case 'num': return n.v; case 'str': return n.v; case 'bool': return n.v; case 'err': return new Err(n.v);
      case 'ref': return get(n.ref) ?? null;
      case 'range': return get(n.a) ?? null;
      case 'pct': { const x = toNum(ev(n.e)); return isErr(x) ? x : x / 100; }
      case 'un': { const x = toNum(ev(n.e)); return isErr(x) ? x : n.op === '-' ? -x : x; }
      case 'bin': {
        const l = ev(n.l), r = ev(n.r);
        if (isErr(l)) return l; if (isErr(r)) return r;
        if (n.op === '&') return toStr(l) + toStr(r);
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) {
          const bothNum = (typeof l === 'number' || l === null) && (typeof r === 'number' || r === null);
          const a: any = bothNum ? (l ?? 0) : toStr(l).toLowerCase(), b: any = bothNum ? (r ?? 0) : toStr(r).toLowerCase();
          return ({ '=': a === b, '<>': a !== b, '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b } as any)[n.op];
        }
        const a = toNum(l), b = toNum(r);
        if (isErr(a)) return a; if (isErr(b)) return b;
        switch (n.op) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return b === 0 ? new Err('#DIV/0!') : a / b; case '^': return a ** b; }
        return new Err('#VALUE!');
      }
      case 'fn': return call(n.name, n.args);
    }
  };
  const call = (name: string, args: Node[]): Val => {
    const arg = (i: number) => (args[i] ? ev(args[i]) : null);
    const num = (i: number) => toNum(arg(i));
    const agg = (f: (xs: number[]) => Val) => { const xs = nums(args); return isErr(xs) ? xs : f(xs); };
    switch (name) {
      case 'SUM': return agg((x) => x.reduce((a, b) => a + b, 0));
      case 'MIN': return agg((x) => (x.length ? Math.min(...x) : 0));
      case 'MAX': return agg((x) => (x.length ? Math.max(...x) : 0));
      case 'AVERAGE': return agg((x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : new Err('#DIV/0!')));
      case 'COUNT': return flat(args).filter((v) => typeof v === 'number').length;
      case 'COUNTA': return flat(args).filter((v) => v !== null && v !== '').length;
      case 'PRODUCT': return agg((x) => x.reduce((a, b) => a * b, 1));
      case 'SUMPRODUCT': {
        const ranges = args.map((a) => (a.t === 'range' ? rangeRefs(a.a, a.b).flat().map(get) : [ev(a)]));
        const len = ranges[0]?.length ?? 0; let s = 0;
        for (let i = 0; i < len; i++) s += ranges.reduce((p, r) => p * (typeof r[i] === 'number' ? (r[i] as number) : 0), 1);
        return s;
      }
      case 'ROUND': case 'ROUNDUP': case 'ROUNDDOWN': case 'MROUND': {
        const x = num(0), d = args[1] ? num(1) : 0;
        if (isErr(x)) return x; if (isErr(d)) return d;
        if (name === 'MROUND') return d === 0 ? 0 : excelRound(x / d, 0) * d;
        if (name === 'ROUND') return excelRound(x, d);
        const f = 10 ** d, a = Math.abs(x) * f;
        return Math.sign(x) * (name === 'ROUNDUP' ? Math.ceil(a - 1e-9) : Math.floor(a + 1e-9)) / f;
      }
      case 'INT': { const x = num(0); return isErr(x) ? x : Math.floor(x); }
      case 'TRUNC': { const x = num(0), d = args[1] ? num(1) : 0; if (isErr(x)) return x; if (isErr(d)) return d; const f = 10 ** d; return Math.trunc(x * f) / f; }
      case 'ABS': { const x = num(0); return isErr(x) ? x : Math.abs(x); }
      case 'MOD': { const a = num(0), b = num(1); if (isErr(a)) return a; if (isErr(b)) return b; return b === 0 ? new Err('#DIV/0!') : a - b * Math.floor(a / b); }
      case 'IF': { const c = toBool(arg(0)); if (isErr(c)) return c; return c ? (args[1] ? arg(1) : true) : (args[2] ? arg(2) : false); }
      case 'IFERROR': { const v = arg(0); return isErr(v) ? arg(1) : v; }
      case 'IFNA': { const v = arg(0); return isErr(v) && v.code === '#N/A' ? arg(1) : v; }
      case 'AND': { for (const v of flat(args)) { const b = toBool(v); if (isErr(b)) return b; if (!b) return false; } return true; }
      case 'OR': { for (const v of flat(args)) { const b = toBool(v); if (isErr(b)) return b; if (b) return true; } return false; }
      case 'NOT': { const b = toBool(arg(0)); return isErr(b) ? b : !b; }
      case 'ISBLANK': return arg(0) === null || arg(0) === '';
      case 'ISNUMBER': return typeof arg(0) === 'number';
      case 'ISERROR': return isErr(arg(0));
      case 'N': { const v = arg(0); return typeof v === 'number' ? v : 0; }
      case 'VALUE': return num(0);
      case 'CONCATENATE': case 'CONCAT': return flat(args).map((v) => (isErr(v) ? v.code : toStr(v))).join('');
      case 'TEXTJOIN': { const sep = toStr(arg(0)); const skip = toBool(arg(1)); return flat(args.slice(2)).filter((v) => !(skip && (v === null || v === ''))).map(toStr).join(sep); }
      case 'LEFT': return toStr(arg(0)).slice(0, args[1] ? Number(num(1)) : 1);
      case 'RIGHT': { const s = toStr(arg(0)); const k = args[1] ? Number(num(1)) : 1; return k ? s.slice(-k) : ''; }
      case 'MID': return toStr(arg(0)).slice(Number(num(1)) - 1, Number(num(1)) - 1 + Number(num(2)));
      case 'LEN': return toStr(arg(0)).length;
      case 'UPPER': return toStr(arg(0)).toUpperCase();
      case 'LOWER': return toStr(arg(0)).toLowerCase();
      case 'PROPER': return toStr(arg(0)).toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
      case 'TRIM': return toStr(arg(0)).trim().replace(/\s+/g, ' ');
      case 'SUBSTITUTE': return toStr(arg(0)).split(toStr(arg(1))).join(toStr(arg(2)));
      case 'REPT': return toStr(arg(0)).repeat(Math.max(0, Number(num(1))));
      case 'TEXT': { const v = arg(0); const f = formatValue(typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v, toStr(arg(1))); return (f.left ?? '') + f.text; }
      case 'FIXED': { const x = num(0); if (isErr(x)) return x; const d = args[1] ? Number(num(1)) : 2; return formatValue(x, `${args[2] && toBool(arg(2)) ? '0' : '#,##0'}${d > 0 ? '.' + '0'.repeat(d) : ''}`).text; }
      case 'TODAY': { const d = new Date(); return (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(1899, 11, 30)) / 864e5; }
      case 'NOW': return (Date.now() - Date.UTC(1899, 11, 30)) / 864e5;
      case 'DATE': { const y = num(0), m = num(1), d = num(2); if (isErr(y)) return y; if (isErr(m)) return m; if (isErr(d)) return d; return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5; }
      case 'YEAR': case 'MONTH': case 'DAY': case 'WEEKDAY': {
        const x = num(0); if (isErr(x)) return x; const d = new Date(Math.round((x - 25569) * 864e5));
        return name === 'YEAR' ? d.getUTCFullYear() : name === 'MONTH' ? d.getUTCMonth() + 1 : name === 'DAY' ? d.getUTCDate() : d.getUTCDay() + 1;
      }
      case 'EOMONTH': case 'EDATE': {
        const x = num(0), k = num(1); if (isErr(x)) return x; if (isErr(k)) return k; const d = new Date(Math.round((x - 25569) * 864e5));
        const t = name === 'EOMONTH' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k + 1, 0) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, d.getUTCDate());
        return (t - Date.UTC(1899, 11, 30)) / 864e5;
      }
      case 'NETWORKDAYS': {
        const a = num(0), b = num(1); if (isErr(a)) return a; if (isErr(b)) return b; let n = 0;
        for (let x = Math.min(a, b); x <= Math.max(a, b); x++) { const wd = new Date(Math.round((x - 25569) * 864e5)).getUTCDay(); if (wd !== 0 && wd !== 6) n++; }
        return n;
      }
      default: return new Err('#NAME?');
    }
  };
  return ev(node);
}

const cache = new Map<string, Node | Err>();
/** Evaluate a formula string; refs are read through `get` (which may itself evaluate other formulas). */
export function evalFormula(src: string, get: Lookup): Val {
  let n = cache.get(src);
  if (!n) { try { n = parse(src); } catch { n = new Err('#NAME?'); } cache.set(src, n); }
  if (n instanceof Err) return n;
  try { return evaluate(n, get); } catch { return new Err('#VALUE!'); }
}
