'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type Dir = 'asc' | 'desc';
const norm = (v: any) => (v == null ? '' : Array.isArray(v) ? v.join(' ') : String(v)).toLowerCase();
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const DATE = /^\d{4}-\d{2}-\d{2}/;

function compare(a: any, b: any): number {
  const ea = a == null || a === '', eb = b == null || b === '';
  if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1;            // blanks always last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const na = Number(a), nb = Number(b);
  if (typeof a !== 'boolean' && !isNaN(na) && !isNaN(nb) && String(a).trim() !== '' && String(b).trim() !== '' && !DATE.test(String(a))) return na - nb;
  return collator.compare(String(a), String(b));
}

// ---------------------------------------------------------------- column filters
export type FilterKind = 'list' | 'range' | 'date' | 'text';
/** How a column is filtered: what value to look at, and (optionally) the kind of filter and how to show a value. */
export type FilterSpec<T> = { get: (r: T) => any; kind?: FilterKind; label?: (v: any) => string };
type FilterVal = { kind: 'list'; values: string[] } | { kind: 'range'; min?: string; max?: string } | { kind: 'date'; from?: string; to?: string } | { kind: 'text'; q: string };

const BLANK = '\u0000blank';
const isBlank = (v: any) => v == null || v === '' || (Array.isArray(v) && v.length === 0);
const asList = (v: any): any[] => (Array.isArray(v) ? (v.length ? v : [null]) : [v]);
const keyOf = (v: any) => (v == null || v === '' ? BLANK : typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v));
const isNum = (v: any) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) && !DATE.test(v));
export const prettyValue = (v: any) => (v === BLANK || v == null || v === '' ? '(blank)' : v === true || v === 'true' ? 'Yes' : v === false || v === 'false' ? 'No'
  : DATE.test(String(v)) ? new Date(String(v).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  : ((t: string) => (/^[a-z]/.test(t) && !/@/.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : t))(String(v).replace(/_/g, ' ')));

/** Pick the kind of filter from the values in the column. */
function detectKind(values: any[]): FilterKind {
  const vals = values.flatMap(asList).filter((v) => !isBlank(v));
  if (!vals.length) return 'list';
  const distinct = new Set(vals.map(keyOf)).size;
  if (vals.every((v) => typeof v === 'string' && DATE.test(v))) return 'date';
  if (vals.every(isNum)) { const n = vals.map(Number); return distinct <= 8 && n.every((x) => Number.isInteger(x) && x >= 0 && x <= 31) ? 'list' : 'range'; } // small counts: pick values; amounts: min–max
  return distinct <= 60 ? 'list' : 'text';
}

function passes(spec: FilterSpec<any>, f: FilterVal, r: any): boolean {
  const v = spec.get(r);
  switch (f.kind) {
    case 'list': { const want = new Set(f.values); return asList(v).some((x) => want.has(keyOf(x))); }
    case 'text': { const w = f.q.trim().toLowerCase(); return !w || norm(v).includes(w); }
    case 'range': {
      const n = Number(v); if (isBlank(v) || isNaN(n)) return f.min === undefined && f.max === undefined;
      return (f.min === undefined || f.min === '' || n >= Number(f.min)) && (f.max === undefined || f.max === '' || n <= Number(f.max));
    }
    case 'date': {
      const d = isBlank(v) ? '' : String(v).slice(0, 10); if (!d) return !f.from && !f.to;
      return (!f.from || d >= f.from) && (!f.to || d <= f.to);
    }
  }
}
const isActive = (f?: FilterVal) => !!f && (f.kind === 'list' ? true : f.kind === 'text' ? !!f.q.trim() : f.kind === 'range' ? !!(f.min || f.max) : !!(f.from || f.to));

function summary(f: FilterVal, label?: (v: any) => string): string {
  const show = (k: string) => (k === BLANK ? '(blank)' : label ? label(k) : prettyValue(k));
  switch (f.kind) {
    case 'list': return f.values.length <= 2 ? f.values.map(show).join(', ') || 'none' : `${f.values.length} chosen`;
    case 'text': return `contains “${f.q}”`;
    case 'range': return f.min && f.max ? `${f.min} – ${f.max}` : f.min ? `≥ ${f.min}` : `≤ ${f.max}`;
    case 'date': return f.from && f.to ? `${prettyValue(f.from)} – ${prettyValue(f.to)}` : f.from ? `from ${prettyValue(f.from)}` : `until ${prettyValue(f.to)}`;
  }
}

const readStore = (k?: string) => { if (!k || typeof window === 'undefined') return {}; try { return JSON.parse(sessionStorage.getItem(`rax-filters:${k}`) ?? '{}'); } catch { return {}; } };

/**
 * Quick search, sort and column filters for any list already on the page.
 *  - search: every word typed must appear somewhere in the fields returned by `text`
 *  - sort: click a column heading (<t.Th k="…">) to sort, again to reverse; blanks stay at the bottom
 *  - filter: the funnel on each heading filters that column. By default it filters on the column's sort value and picks
 *    the kind (values / date range / number range / text) from the data; `filters` can override or turn it off (false).
 *  - persist: remember filters for this tab session (e.g. when opening a record and coming back)
 */
export function useTable<T>(rows: T[] | undefined | null, opts: {
  text: (r: T) => any[]; sorts?: Record<string, (r: T) => any>; initial?: [string, Dir]; initialQ?: string;
  filters?: Record<string, FilterSpec<T> | ((r: T) => any) | false>; persist?: string;
}) {
  const [q, setQ] = useState(opts.initialQ ?? '');
  const [sort, setSort] = useState<[string, Dir] | null>(opts.initial ?? null);
  const [filters, setFilters] = useState<Record<string, FilterVal>>(() => readStore(opts.persist));
  const [open, setOpen] = useState<{ k: string; rect: DOMRect } | null>(null);
  const all = rows ?? [];

  useEffect(() => { if (opts.persist) try { sessionStorage.setItem(`rax-filters:${opts.persist}`, JSON.stringify(filters)); } catch { /* storage unavailable */ } }, [filters, opts.persist]);

  /** The filter definition for a column: explicit, or the column's sort value. */
  const specOf = (k: string): FilterSpec<T> | null => {
    const o = opts.filters?.[k];
    if (o === false) return null;
    if (typeof o === 'function') return { get: o };
    if (o) return o;
    const s = opts.sorts?.[k];
    return s ? { get: s } : null;
  };
  const active = Object.entries(filters).filter(([k, f]) => isActive(f) && specOf(k));
  const filtered = (except?: string) => all.filter((r) => active.every(([k, f]) => k === except || passes(specOf(k)!, f, r)));

  const out = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    let list = filtered();
    if (words.length) list = list.filter((r) => { const hay = opts.text(r).map(norm).join(' \u0001 '); return words.every((w) => hay.includes(w)); });
    if (sort && opts.sorts?.[sort[0]]) {
      const get = opts.sorts[sort[0]];
      list = list.map((r, i) => ({ r, i, v: get(r) })).sort((x, y) => {
        const c = compare(x.v, y.v);
        const blank = x.v == null || x.v === '' || y.v == null || y.v === '';
        return (c === 0 ? x.i - y.i : blank ? c : sort[1] === 'asc' ? c : -c);
      }).map((x) => x.r);
    }
    return list;
  }, [all, q, sort, filters]); // eslint-disable-line
  const toggle = (k: string) => setSort((s) => (s && s[0] === k ? [k, s[1] === 'asc' ? 'desc' : 'asc'] : [k, 'asc']));
  const setFilter = (k: string, f: FilterVal | null) => setFilters((cur) => { const n = { ...cur }; if (f && isActive(f)) n[k] = f; else delete n[k]; return n; });
  const clearFilters = () => setFilters({});

  // headings are a stable component that reads the latest state, so an open filter keeps its typing and focus
  const labels = useRef<Record<string, string>>({});
  // headings report their names as they draw; redraw once so filter chips can use them (e.g. filters restored on return)
  const [labelsSeen, setLabelsSeen] = useState('');
  useEffect(() => { const v = Object.keys(labels.current).join('|'); if (v !== labelsSeen) setLabelsSeen(v); });
  const nameOf = (k: string) => labels.current[k] ?? k.charAt(0).toUpperCase() + k.slice(1);
  const live = useRef<any>(null);
  live.current = { sort, toggle, filters, specOf, setOpen, open, labels: labels.current, filtered, all, setFilter };
  const Th = useMemo(() => function Th({ k, children, className, title, filter = true }: { k: string; children: ReactNode; className?: string; title?: string; filter?: boolean }) {
    const L = live.current;
    const on = L.sort?.[0] === k;
    if (typeof children === 'string') L.labels[k] = children;
    const canFilter = filter && !!L.specOf(k);
    const fOn = isActive(L.filters[k]);
    return <th className={`${className ?? ''} sortable${on ? ' on' : ''}${fOn ? ' filtered' : ''}`} title={title ?? 'Sort'} aria-sort={on ? (L.sort[1] === 'asc' ? 'ascending' : 'descending') : 'none'}
      onClick={() => L.toggle(k)}>
      <span className="th-in">{children}<span className="sort-arrow">{on ? (L.sort[1] === 'asc' ? '▲' : '▼') : '↕'}</span>
        {canFilter && <button type="button" className={`th-filter${fOn ? ' on' : ''}`} aria-label={`Filter ${typeof children === 'string' ? children : k}`} title={fOn ? 'Filtered: change or clear' : 'Filter this column'}
          onClick={(e) => { e.stopPropagation(); const rect = (e.currentTarget.closest('th') as HTMLElement).getBoundingClientRect(); L.setOpen(L.open?.k === k ? null : { k, rect }); }}>
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden><path d="M2 3h12l-4.6 5.4V13l-2.8 1V8.4z" fill={fOn ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
        </button>}</span>
      {canFilter && L.open?.k === k && createPortal(<FilterPopover rect={L.open.rect} label={L.labels[k] ?? k} spec={L.specOf(k)} rows={L.filtered(k)} allRows={L.all}
        value={L.filters[k]} onChange={(f: FilterVal | null) => L.setFilter(k, f)} onClose={() => L.setOpen(null)} />, document.body)}</th>;
  }, []);

  const chips = active.map(([k, f]) => ({ k, label: nameOf(k), text: summary(f, specOf(k)!.label), clear: () => setFilter(k, null) }));
  return { rows: out, total: all.length, q, setQ, sort, setSort, toggle, Th, filters, setFilter, clearFilters, chips, filtering: !!q || chips.length > 0 };
}

function FilterPopover<T>({ rect, label, spec, rows, allRows, value, onChange, onClose }: {
  rect: DOMRect; label: string; spec: FilterSpec<T>; rows: T[]; allRows: T[]; value?: FilterVal; onChange: (f: FilterVal | null) => void; onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: rect.left, top: rect.bottom + 4 });
  const kind: FilterKind = spec.kind ?? detectKind(allRows.map(spec.get));
  const show = (k: string) => (k === BLANK ? '(blank)' : spec.label ? spec.label(k) : prettyValue(k));
  const [find, setFind] = useState('');

  useLayoutEffect(() => {
    const w = box.current?.offsetWidth ?? 260, h = box.current?.offsetHeight ?? 300;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
    const top = rect.bottom + 4 + h > window.innerHeight - 8 ? Math.max(8, rect.top - h - 4) : rect.bottom + 4;
    setPos({ left, top });
  }, [rect]);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const shut = () => close.current();
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.th-filter')) shut(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') shut(); };
    const gone = (e: Event) => { if (!box.current?.contains(e.target as Node)) shut(); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    window.addEventListener('scroll', gone, true); window.addEventListener('resize', shut);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', gone, true); window.removeEventListener('resize', shut); };
  }, []);

  // values present (after the other filters), with counts
  const options = useMemo(() => {
    if (kind !== 'list') return [];
    const counts = new Map<string, number>();
    for (const r of rows) for (const v of asList(spec.get(r))) { const k = keyOf(v); counts.set(k, (counts.get(k) ?? 0) + 1); }
    for (const k of value?.kind === 'list' ? value.values : []) if (!counts.has(k)) counts.set(k, 0); // keep chosen ones visible
    return [...counts.entries()].sort((a, b) => (a[0] === BLANK ? 1 : b[0] === BLANK ? -1 : collator.compare(show(a[0]), show(b[0]))));
  }, [rows, kind]); // eslint-disable-line
  const chosen = new Set(value?.kind === 'list' ? value.values : options.map(([k]) => k));
  const visible = options.filter(([k]) => !find || show(k).toLowerCase().includes(find.toLowerCase()));
  const setChosen = (s: Set<string>) => onChange(s.size === options.length && options.every(([k]) => s.has(k)) ? null : { kind: 'list', values: [...s] });

  return (
    <div ref={box} className="filter-pop" style={{ left: pos.left, top: pos.top }} role="dialog" aria-label={`Filter ${label}`} onClick={(e) => e.stopPropagation()}>
      <div className="spread"><b className="small">Filter: {label}</b>{value && <button type="button" className="link small" onClick={() => onChange(null)}>Clear</button>}</div>
      {kind === 'list' && <>
        {options.length > 8 && <input type="search" autoFocus value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a value…" />}
        <div className="row small" style={{ gap: 10 }}>
          <button type="button" className="link small" onClick={() => setChosen(new Set([...chosen, ...visible.map(([k]) => k)]))}>{find ? 'Select shown' : 'Select all'}</button>
          <button type="button" className="link small" onClick={() => { const s = new Set(chosen); visible.forEach(([k]) => s.delete(k)); onChange({ kind: 'list', values: [...s] }); }}>{find ? 'Clear shown' : 'Clear all'}</button>
        </div>
        <div className="filter-list">{visible.length ? visible.map(([k, n]) => (
          <label key={k} className="row small" title={show(k)}>
            <input type="checkbox" checked={chosen.has(k)} onChange={() => { const s = new Set(chosen); s.has(k) ? s.delete(k) : s.add(k); setChosen(s); }} />
            <span className="filter-val">{show(k)}</span><span className="muted">{n}</span>
            <button type="button" className="link small only" title="Show only this" onClick={(e) => { e.preventDefault(); onChange({ kind: 'list', values: [k] }); }}>only</button>
          </label>)) : <div className="small muted">No values</div>}</div>
      </>}
      {kind === 'text' && <input autoFocus value={value?.kind === 'text' ? value.q : ''} onChange={(e) => onChange({ kind: 'text', q: e.target.value })} placeholder="Contains…" />}
      {kind === 'range' && <div className="filter-range">
        <input type="number" autoFocus placeholder="Min" value={value?.kind === 'range' ? value.min ?? '' : ''} onChange={(e) => onChange({ kind: 'range', min: e.target.value, max: value?.kind === 'range' ? value.max : undefined })} />
        <span className="muted">–</span>
        <input type="number" placeholder="Max" value={value?.kind === 'range' ? value.max ?? '' : ''} onChange={(e) => onChange({ kind: 'range', min: value?.kind === 'range' ? value.min : undefined, max: e.target.value })} /></div>}
      {kind === 'date' && <div className="stack" style={{ gap: 6 }}>
        <label className="small">From <input type="date" value={value?.kind === 'date' ? value.from ?? '' : ''} onChange={(e) => onChange({ kind: 'date', from: e.target.value, to: value?.kind === 'date' ? value.to : undefined })} /></label>
        <label className="small">To <input type="date" value={value?.kind === 'date' ? value.to ?? '' : ''} onChange={(e) => onChange({ kind: 'date', from: value?.kind === 'date' ? value.from : undefined, to: e.target.value })} /></label>
        <div className="row small" style={{ gap: 10, flexWrap: 'wrap' }}>{datePresets().map(([l, f, t]) => <button key={l} type="button" className="link small" onClick={() => onChange({ kind: 'date', from: f, to: t })}>{l}</button>)}</div>
      </div>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}><button type="button" className="btn small" onClick={onClose}>Done</button></div>
    </div>
  );
}

function datePresets(): [string, string, string][] {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const now = new Date(); const y = now.getUTCFullYear(), m = now.getUTCMonth();
  const fyStart = m >= 3 ? y : y - 1; // Indian financial year: April–March
  return [
    ['This month', iso(new Date(Date.UTC(y, m, 1))), iso(new Date(Date.UTC(y, m + 1, 0)))],
    ['Last month', iso(new Date(Date.UTC(y, m - 1, 1))), iso(new Date(Date.UTC(y, m, 0)))],
    ['Last 90 days', iso(new Date(Date.now() - 90 * 864e5)), iso(now)],
    ['This FY', `${fyStart}-04-01`, `${fyStart + 1}-03-31`],
  ];
}

/** The search box that goes with useTable: shows "n of m" while searching or filtering, and the active column filters. */
export function QuickSearch({ t, placeholder = 'Search…', width = 300, children }: { t: { q: string; setQ: (v: string) => void; rows: any[]; total: number; chips?: { k: string; label: string; text: string; clear: () => void }[]; clearFilters?: () => void }; placeholder?: string; width?: number; children?: ReactNode }) {
  const chips = t.chips ?? [];
  return (
    <div className="quick-search row" style={{ flexWrap: 'wrap' }}>
      <input type="search" value={t.q} onChange={(e) => t.setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} style={{ width }} />
      {(t.q || chips.length > 0) && <span className="small muted">{t.rows.length} of {t.total}</span>}
      {chips.map((c) => <span key={c.k} className="filter-chip small"><b>{c.label}:</b> {c.text}<button type="button" aria-label={`Remove filter on ${c.label}`} onClick={c.clear}>×</button></span>)}
      {chips.length > 1 && <button type="button" className="link small" onClick={t.clearFilters}>Clear all filters</button>}
      {children}
    </div>
  );
}

/** A sort dropdown, for card layouts without column headings. */
export function SortSelect({ t, options }: { t: { sort: [string, Dir] | null; setSort: (s: [string, Dir] | null) => void }; options: [string, string, Dir?][] }) {
  const cur = t.sort ? `${t.sort[0]}:${t.sort[1]}` : '';
  return (
    <select style={{ width: 'auto' }} value={cur} aria-label="Sort" onChange={(e) => { const [k, d] = e.target.value.split(':'); t.setSort(k ? [k, d as Dir] : null); }}>
      <option value="">Sort: default</option>
      {options.flatMap(([k, label, first]) => [<option key={`${k}a`} value={`${k}:${first ?? 'asc'}`}>{label}</option>])}
    </select>
  );
}
