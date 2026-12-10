'use client';
import { useCallback, useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import { api } from './api';
import Link from 'next/link';
import { useCrumb } from './nav';

// ------------------------------------------------------------------ data hooks
export function useApi<T = any>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const load = useCallback(async () => {
    if (!path) return;
    setLoading(true); setError(null);
    try { setData(await api<T>(path)); } catch (e: any) { setError(e.message); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ...deps]);
  useEffect(() => { load(); }, [load]);
  return { data, error, loading, reload: load, setData };
}

/** Wrap an async action with busy state and error capture. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e: any) { setError(e.message); return undefined; } finally { setBusy(false); }
  }, []);
  return { busy, error, run, setError };
}

/** Open a dialog when the page is opened with ?param=1 (from the New menu or search), then tidy the address. */
export function useOpenFromUrl(param: string, open: () => void) {
  useEffect(() => {
    const u = new URL(window.location.href);
    if (!u.searchParams.get(param)) return;
    open();
    u.searchParams.delete(param);
    window.history.replaceState(window.history.state, '', u.pathname + (u.search ? u.search : '') + u.hash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * The box at the top of a column of row checkboxes: ticks or clears every row that can be ticked.
 * Shows a dash when only some are ticked. Works with an array or a Set of ids.
 */
export function CheckAll<T>({ ids, selected, onChange, label = 'Select all' }: { ids: T[]; selected: T[] | Set<T>; onChange: (next: T[]) => void; label?: string }) {
  const sel = Array.isArray(selected) ? selected : [...selected];
  const on = ids.filter((i) => sel.includes(i)).length;
  const ref = (el: HTMLInputElement | null) => { if (el) el.indeterminate = on > 0 && on < ids.length; };
  if (!ids.length) return null;
  return <input ref={ref} type="checkbox" className="check-all" aria-label={`${label} (${ids.length})`} title={on === ids.length ? 'Clear all' : `${label} (${ids.length})`}
    checked={on === ids.length} onChange={(e) => onChange(e.target.checked ? [...new Set([...sel, ...ids])] : sel.filter((x) => !ids.includes(x)))} />;
}

// ------------------------------------------------------------------ formatting
export const inr = (n?: number | null, digits = 0) => n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits })}`;
export const num = (n?: number | null) => n == null ? '—' : Number(n).toLocaleString('en-IN');
export const date = (d?: string | null) => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const dateTime = (d?: string | null) => d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
export const years = (months?: number | null) => months == null ? '—' : `${(months / 12).toFixed(1)} yrs`;
export const label = (s?: string | null) => s ? s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : '—';
export const rate = (v?: number | null, unit?: string | null) => v == null ? '—' : `${inr(v)}/${unit === 'hour' ? 'hr' : 'mo'}`;

// ------------------------------------------------------------------ layout
/** A page: title, subtitle, actions. `crumb` names it in the breadcrumb (defaults to the title). */
export function Page({ title, subtitle, actions, children, crumb }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; crumb?: string }) {
  useCrumb(crumb ?? title);
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>{title}</h1>{subtitle && <p className="muted">{subtitle}</p>}</div>
        {actions && <div className="row">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

export function Card({ title, actions, children, pad = true, style }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean; style?: CSSProperties }) {
  return (
    <section className="card" style={style}>
      {(title || actions) && <div className="card-head"><h2>{title}</h2><div className="row">{actions}</div></div>}
      <div className={pad ? 'card-body' : ''}>{children}</div>
    </section>
  );
}

export function Stat({ label: l, value, hint, tone, href }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'warn' | 'bad'; href?: string }) {
  const body = <><div className="stat-label">{l}</div><div className="stat-value">{value}</div>{hint && <div className="stat-hint">{hint}</div>}</>;
  return href ? <Link href={href} className={`stat link ${tone ?? ''}`}>{body}<span className="stat-go" aria-hidden>→</span></Link> : <div className={`stat ${tone ?? ''}`}>{body}</div>;
}

const TONES: Record<string, string> = {
  open: 'blue', sourcing: 'blue', submitted: 'violet', interviewing: 'violet', offer: 'amber', filled: 'green', on_hold: 'gray', cancelled: 'gray',
  sourced: 'gray', screened: 'blue', shortlisted: 'blue', client_interview: 'violet', selected: 'green', offered: 'amber', joined: 'green', dropped: 'gray',
  candidate: 'gray', active: 'green', bench: 'amber', alumni: 'gray', do_not_engage: 'red',
  scheduled: 'blue', confirmed: 'green', reschedule_requested: 'amber', completed: 'gray', no_show: 'red',
  draft: 'gray', approved: 'green', rejected: 'red', issued: 'blue', part_paid: 'amber', paid: 'green',
  pending: 'amber', processed: 'green', review: 'amber', failed: 'red', duplicate: 'gray', done: 'green', running: 'blue', queued: 'gray',
  simulated: 'gray', sent: 'blue', delivered: 'green', read: 'green', replied: 'violet',
  critical: 'red', high: 'amber', medium: 'blue', low: 'gray', upcoming: 'blue', ended: 'gray',
  remote: 'violet', hybrid: 'blue', onsite: 'gray', given: 'green', withdrawn: 'red',
};
export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  const t = tone ?? (typeof children === 'string' ? TONES[children] : undefined) ?? 'gray';
  return <span className={`badge ${t}`}>{typeof children === 'string' ? label(children) : children}</span>;
}

export function Button({ children, onClick, kind = 'secondary', busy, disabled, type = 'button', small, title }: { children: ReactNode; onClick?: () => void; kind?: 'primary' | 'secondary' | 'ghost' | 'danger'; busy?: boolean; disabled?: boolean; type?: 'button' | 'submit'; small?: boolean; title?: string }) {
  return <button type={type} title={title} className={`btn ${kind}${small ? ' small' : ''}`} onClick={onClick} disabled={busy || disabled}>{busy ? 'Working…' : children}</button>;
}

export function Field({ label: l, children, hint, span }: { label: string; children: ReactNode; hint?: ReactNode; span?: number }) {
  return <label className="field" style={span ? { gridColumn: `span ${span}` } : undefined}><span className="field-label">{l}</span>{children}{hint && <span className="field-hint">{hint}</span>}</label>;
}

export function Alert({ children, tone = 'bad' }: { children: ReactNode; tone?: 'bad' | 'warn' | 'good' | 'info' }) {
  if (!children) return null;
  return <div className={`alert ${tone}`}>{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) { return <div className="empty">{children}</div>; }
export function Loading() { return <div className="empty loading"><span className="spinner" />Loading…</div>; }

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="btn ghost small" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: ReactNode }[]; value: string; onChange: (id: string) => void }) {
  return <div className="tabs">{tabs.map((t) => <button key={t.id} className={t.id === value ? 'tab active' : 'tab'} onClick={() => onChange(t.id)}>{t.label}</button>)}</div>;
}

/** Chip input for skill lists. */
export function ChipInput({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const items = raw.split(',').map((s) => s.trim()).filter(Boolean).filter((s) => !value.some((v) => v.toLowerCase() === s.toLowerCase()));
    if (items.length) onChange([...value, ...items]);
    setText('');
  };
  return (
    <div className="chips-input">
      {value.map((v) => <span key={v} className="chip">{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>×</button></span>)}
      <input value={text} placeholder={value.length ? '' : placeholder} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(text); } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1)); }}
        onBlur={() => text && add(text)} />
    </div>
  );
}

/** Generic form state helper. */
export function useForm<T extends Record<string, any>>(initial: T) {
  const [v, setV] = useState<T>(initial);
  const set = (k: keyof T) => (e: { target: { value: any; type?: string; checked?: boolean } }) =>
    setV((s) => ({ ...s, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  return { v, setV, set, patch: (p: Partial<T>) => setV((s) => ({ ...s, ...p })) };
}

/** Renders "[[term]]" markers from search snippets as highlights. */
export function Snippet({ text }: { text?: string }) {
  if (!text) return null;
  const parts = text.split(/\[\[|\]\]/);
  return <span className="snippet">{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}</span>;
}
