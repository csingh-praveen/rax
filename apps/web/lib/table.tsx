'use client';
import { useMemo, useState, type ReactNode } from 'react';

type Dir = 'asc' | 'desc';
const norm = (v: any) => (v == null ? '' : Array.isArray(v) ? v.join(' ') : String(v)).toLowerCase();
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function compare(a: any, b: any): number {
  const ea = a == null || a === '', eb = b == null || b === '';
  if (ea || eb) return ea && eb ? 0 : ea ? 1 : -1;            // blanks always last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const na = Number(a), nb = Number(b);
  if (typeof a !== 'boolean' && !isNaN(na) && !isNaN(nb) && String(a).trim() !== '' && String(b).trim() !== '' && !/^\d{4}-\d{2}/.test(String(a))) return na - nb;
  return collator.compare(String(a), String(b));
}

/**
 * Quick search + sort for any list already on the page.
 *  - search: every word typed must appear somewhere in the fields returned by `text`
 *  - sort: click a column heading (<t.Th k="…">) to sort, again to reverse; blanks stay at the bottom
 */
export function useTable<T>(rows: T[] | undefined | null, opts: { text: (r: T) => any[]; sorts?: Record<string, (r: T) => any>; initial?: [string, Dir]; initialQ?: string }) {
  const [q, setQ] = useState(opts.initialQ ?? '');
  const [sort, setSort] = useState<[string, Dir] | null>(opts.initial ?? null);
  const all = rows ?? [];
  const out = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    let list = words.length ? all.filter((r) => { const hay = opts.text(r).map(norm).join(' \u0001 '); return words.every((w) => hay.includes(w)); }) : all.slice();
    if (sort && opts.sorts?.[sort[0]]) {
      const get = opts.sorts[sort[0]];
      list = list.map((r, i) => ({ r, i, v: get(r) })).sort((x, y) => {
        const c = compare(x.v, y.v);
        const blank = x.v == null || x.v === '' || y.v == null || y.v === '';
        return (c === 0 ? x.i - y.i : blank ? c : sort[1] === 'asc' ? c : -c);
      }).map((x) => x.r);
    }
    return list;
  }, [all, q, sort]); // eslint-disable-line
  const toggle = (k: string) => setSort((s) => (s && s[0] === k ? [k, s[1] === 'asc' ? 'desc' : 'asc'] : [k, 'asc']));
  const Th = ({ k, children, className, title }: { k: string; children: ReactNode; className?: string; title?: string }) => {
    const on = sort?.[0] === k;
    return <th className={`${className ?? ''} sortable${on ? ' on' : ''}`} title={title ?? 'Sort'} aria-sort={on ? (sort![1] === 'asc' ? 'ascending' : 'descending') : 'none'}
      onClick={() => toggle(k)}>{children}<span className="sort-arrow">{on ? (sort![1] === 'asc' ? '▲' : '▼') : '↕'}</span></th>;
  };
  return { rows: out, total: all.length, q, setQ, sort, setSort, toggle, Th };
}

/** The search box that goes with useTable: shows "n of m" while filtering. */
export function QuickSearch({ t, placeholder = 'Search…', width = 300, children }: { t: { q: string; setQ: (v: string) => void; rows: any[]; total: number }; placeholder?: string; width?: number; children?: ReactNode }) {
  return (
    <div className="quick-search row">
      <input type="search" value={t.q} onChange={(e) => t.setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} style={{ width }} />
      {t.q && <span className="small muted">{t.rows.length} of {t.total}</span>}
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
