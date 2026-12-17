'use client';
/**
 * App navigation: the sections, how pages sit under each other, and the trail of pages that led to the current one.
 *
 * The trail is what the breadcrumb shows. Opening a page from another page adds it to the trail; going back to a
 * page already in it (breadcrumb, browser Back, or a link) cuts the trail there; opening a section from the sidebar,
 * search or the New menu starts a new trail. A page opened directly (bookmark, reload) gets the trail of where it
 * sits in the app, e.g. Dashboard › Invoices › RAX/26-27/001.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';

export type IconName = 'home' | 'building' | 'briefcase' | 'search' | 'users' | 'grid' | 'calendar' | 'upload' | 'copy' | 'sparkle' | 'link' | 'idcard' | 'clock' | 'receipt'
  | 'wallet' | 'chat' | 'brain' | 'chip' | 'gear' | 'plus' | 'chevron' | 'back' | 'menu' | 'logout' | 'file' | 'user' | 'doc' | 'bolt' | 'x';

export interface NavItem { href: string; label: string; icon: IconName; roles?: string[]; keywords?: string }
export interface NavGroup { key: string; label: string; items: NavItem[]; collapsible?: boolean }

const FIN = ['admin', 'finance', 'account_manager'];
export const NAV: NavGroup[] = [
  { key: 'main', label: '', items: [{ href: '/', label: 'Dashboard', icon: 'home', keywords: 'home overview' }] },
  { key: 'clients', label: 'Clients', items: [
    { href: '/clients', label: 'Clients & contracts', icon: 'building', keywords: 'accounts msa rate card po' },
    { href: '/requirements', label: 'Requirements', icon: 'briefcase', keywords: 'jobs openings jd pipeline' },
  ] },
  { key: 'talent', label: 'Talent', items: [
    { href: '/sourcing', label: 'Search talent', icon: 'search', keywords: 'sourcing boolean skills' },
    { href: '/talent', label: 'Talent database', icon: 'users', keywords: 'contractor database candidates profiles' },
    { href: '/roles', label: 'Browse by role', icon: 'grid' },
    { href: '/interviews', label: 'Interviews', icon: 'calendar', keywords: 'schedule reminders' },
    { href: '/offers', label: 'Offer letters', icon: 'doc', roles: ['admin', 'recruiter', 'account_manager', 'hr_ops'], keywords: 'offer letter selected candidates ref' },
  ] },
  { key: 'data', label: 'Talent data', collapsible: true, items: [
    { href: '/imports', label: 'Imports & review', icon: 'upload', keywords: 'resumes upload folder' },
    { href: '/duplicates', label: 'Duplicates', icon: 'copy', keywords: 'merge' },
    { href: '/quality', label: 'Junk clean-up', icon: 'sparkle', keywords: 'quality' },
    { href: '/linkedin', label: 'LinkedIn profiles', icon: 'link' },
  ] },
  { key: 'delivery', label: 'Delivery', items: [
    { href: '/contractors', label: 'Contractors', icon: 'idcard', keywords: 'hrms placements assignments' },
    { href: '/timesheets', label: 'Timesheets', icon: 'clock', keywords: 'hours days approve' },
  ] },
  { key: 'accounting', label: 'Accounting', items: [
    { href: '/invoices', label: 'Invoices', icon: 'receipt', roles: FIN, keywords: 'receivables billing gst e-invoice' },
    { href: '/payouts', label: 'Payouts', icon: 'wallet', roles: FIN, keywords: 'contractor payments tds' },
  ] },
  { key: 'system', label: 'System', collapsible: true, items: [
    { href: '/messages', label: 'Message log', icon: 'chat', keywords: 'whatsapp sms email' },
    { href: '/learning', label: 'Rules & learning', icon: 'brain' },
    { href: '/ai-usage', label: 'AI usage', icon: 'chip', roles: FIN, keywords: 'spend credits' },
    { href: '/settings', label: 'Settings', icon: 'gear', keywords: 'company templates users' },
  ] },
];
export const ALL_ITEMS = NAV.flatMap((g) => g.items);

/** Pages under other pages: the route pattern, its parent pattern and a label to use until the page names itself. */
const ROUTES: { re: RegExp; parent: (m: RegExpExecArray) => string; label: string }[] = [
  { re: /^\/invoices\/(\d+)\/edit$/, parent: (m) => `/invoices/${m[1]}`, label: 'Edit' },
  { re: /^\/invoices\/(\d+)$/, parent: () => '/invoices', label: 'Invoice' },
  { re: /^\/clients\/(\d+)$/, parent: () => '/clients', label: 'Client' },
  { re: /^\/requirements\/(\d+)$/, parent: () => '/requirements', label: 'Requirement' },
  { re: /^\/talent\/(\d+)\/edit$/, parent: (m) => `/talent/${m[1]}`, label: 'Edit profile' },
  { re: /^\/talent\/(\d+)$/, parent: () => '/talent', label: 'Profile' },
  { re: /^\/timesheets\/(\d+)$/, parent: () => '/timesheets', label: 'Timesheet' },
];
/** "/invoices/12" and "/invoices/15" are the same kind of page */
export const patternOf = (path: string) => path.replace(/\/\d+(?=\/|$)/g, '/:id');
export const sectionOf = (path: string) => ALL_ITEMS.filter((i) => i.href !== '/' && (path === i.href || path.startsWith(i.href + '/'))).sort((a, b) => b.href.length - a.href.length)[0];

export interface Crumb { path: string; href: string; label: string }

// ---------------------------------------------------------------- remembered labels and recent records
const LABELS = 'rax-crumb-labels', RECENT = 'rax-recent', TRAIL = 'rax-trail';
const read = <T,>(k: string, store: Storage | undefined, dflt: T): T => { try { const v = store?.getItem(k); return v ? JSON.parse(v) : dflt; } catch { return dflt; } };
const write = (k: string, store: Storage | undefined, v: unknown) => { try { store?.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
const ls = () => (typeof window === 'undefined' ? undefined : window.localStorage);
const ss = () => (typeof window === 'undefined' ? undefined : window.sessionStorage);

function labelFor(path: string): string {
  const known = read<Record<string, string>>(LABELS, ls(), {})[path];
  if (known) return known;
  const item = ALL_ITEMS.find((i) => i.href === path);
  if (item) return item.label;
  return ROUTES.find((r) => r.re.test(path))?.label ?? path.split('/').filter(Boolean).pop() ?? 'Page';
}
function rememberLabel(path: string, label: string) {
  const all = read<Record<string, string>>(LABELS, ls(), {});
  if (all[path] === label) return;
  delete all[path]; all[path] = label;
  const keys = Object.keys(all); if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete all[k];
  write(LABELS, ls(), all);
}
export interface Recent { href: string; label: string; kind: string; at: number }
export const recentRecords = (): Recent[] => read<Recent[]>(RECENT, ls(), []);
function rememberRecent(path: string, href: string, label: string) {
  const r = ROUTES.find((x) => x.re.test(path));
  if (!r || /\/edit$/.test(path)) return;
  const list = recentRecords().filter((x) => x.href !== href && x.href.split('?')[0] !== path);
  list.unshift({ href, label, kind: r.label, at: Date.now() });
  write(RECENT, ls(), list.slice(0, 12));
}

/** Where a page sits in the app: Dashboard › section › … › page */
export function logicalTrail(path: string): Crumb[] {
  const chain: string[] = [];
  let p: string | null = path;
  for (let guard = 0; p && guard < 6; guard++) {
    chain.unshift(p);
    if (p === '/') break;
    const r = ROUTES.map((x) => ({ x, m: x.re.exec(p!) })).find((y) => y.m);
    p = r ? r.x.parent(r.m!) : '/';
  }
  if (chain[0] !== '/') chain.unshift('/');
  return chain.map((c) => ({ path: c, href: c, label: labelFor(c) }));
}

// ---------------------------------------------------------------- the trail
interface NavCtx { trail: Crumb[]; jump: () => void; setLabel: (path: string, label: string) => void; setHref: (path: string, href: string) => void }
const Ctx = createContext<NavCtx | null>(null);
export const useNav = () => useContext(Ctx);

export function NavProvider({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [trail, setTrail] = useState<Crumb[]>([]);
  const reset = useRef(false);
  const first = useRef(true);
  const jump = useCallback(() => { reset.current = true; }, []);

  useEffect(() => {
    const href = path + (typeof window !== 'undefined' ? window.location.search : '');
    const doReset = reset.current;
    const initial = first.current;
    reset.current = false; first.current = false;
    setTrail((cur0) => {
      const cur = cur0.length ? cur0 : read<Crumb[]>(TRAIL, ss(), []);
      let next: Crumb[];
      const at = cur.findIndex((c) => c.path === path);
      // a page loaded from the address bar or a bookmark (not a reload of a page in the trail) starts afresh
      if (doReset || !cur.length || path === '/' || (initial && at < 0)) next = logicalTrail(path);
      else if (at >= 0) next = [...cur.slice(0, at), { ...cur[at], href }];
      else {
        const last = cur[cur.length - 1];
        const crumb = { path, href, label: labelFor(path) };
        // another record of the same kind (next month's timesheet, another invoice): swap, don't stack
        next = last && last.path !== '/' && patternOf(last.path) === patternOf(path) && /:id/.test(patternOf(path)) ? [...cur.slice(0, -1), crumb] : [...cur, crumb];
        if (next.length > 7) next = [next[0], ...next.slice(next.length - 6)];
      }
      write(TRAIL, ss(), next);
      return next;
    });
  }, [path]);

  const setLabel = useCallback((p: string, label: string) => { // eslint-disable-line prefer-const
    if (!label) return;
    const item = ALL_ITEMS.find((i) => i.href === p);
    if (item) label = item.label; // sections keep their short menu name in the breadcrumb
    rememberLabel(p, label);
    rememberRecent(p, p + (typeof window !== 'undefined' && window.location.pathname === p ? window.location.search : ''), label);
    setTrail((cur) => {
      const i = cur.findIndex((c) => c.path === p);
      if (i < 0 || cur[i].label === label) return cur;
      const next = cur.map((c, k) => (k === i ? { ...c, label } : c));
      write(TRAIL, ss(), next);
      return next;
    });
  }, []);

  /** A page that keeps its filters in the address (e.g. the Timesheets month) updates its crumb so going back returns to them. */
  const setHref = useCallback((p: string, href: string) => {
    setTrail((cur) => {
      const i = cur.findIndex((c) => c.path === p);
      if (i < 0 || cur[i].href === href) return cur;
      const next = cur.map((c, k) => (k === i ? { ...c, href } : c));
      write(TRAIL, ss(), next);
      return next;
    });
  }, []);

  const value = useMemo(() => ({ trail, jump, setLabel, setHref }), [trail, jump, setLabel, setHref]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** A page names itself for the breadcrumb (e.g. the invoice number instead of "Invoice"). */
export function useCrumb(label: string | undefined) {
  const nav = useNav();
  const path = usePathname();
  useEffect(() => { if (nav && label) nav.setLabel(path, label); }, [nav, path, label]);
}

// ---------------------------------------------------------------- icons (24px outline set)
const P: Record<IconName, string> = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  building: 'M4 21V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v17M15 9h4a1 1 0 0 1 1 1v11M3 21h18M8 7h3M8 11h3M8 15h3',
  briefcase: 'M3 8a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM8 7V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M3 13h18',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 3.5a4 4 0 0 1 0 7.5M19 14a6 6 0 0 1 3 7',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  calendar: 'M4 6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM4 10h16M8 3v4M16 3v4',
  upload: 'M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3',
  copy: 'M8 8h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM4 16V5a1 1 0 0 1 1-1h11',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  idcard: 'M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM9 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5.5 16a3.5 3.5 0 0 1 7 0M15 10h3M15 14h3',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h4',
  wallet: 'M4 7a2 2 0 0 1 2-2h12v4M4 7v11a2 2 0 0 0 2 2h14V9H6a2 2 0 0 1-2-2zM16 14h.01',
  chat: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  brain: 'M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1',
  chip: 'M7 7h10v10H7zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  logout: 'M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l-4-4 4-4M6 12h10',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  x: 'M6 6l12 12M18 6 6 18',
};
export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={P[name]} /></svg>;
}
