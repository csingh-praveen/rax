'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api, clearSession, getToken, getUser, type User } from '@/lib/api';
import { ALL_ITEMS, Icon, NAV, NavProvider, recentRecords, useNav, type IconName } from '@/lib/nav';

const FIN = ['admin', 'finance', 'account_manager'];
/** Quick create: straight to the form, from anywhere */
const CREATE: { label: string; href: string; icon: IconName; roles?: string[]; keywords?: string }[] = [
  { label: 'New requirement', href: '/requirements?new=1', icon: 'briefcase', keywords: 'job opening jd' },
  { label: 'New client', href: '/clients?new=1', icon: 'building', keywords: 'account' },
  { label: 'Upload resumes', href: '/imports?upload=1', icon: 'upload', keywords: 'import cv folder' },
  { label: 'Import client timesheets', href: '/timesheets?import=1', icon: 'clock', keywords: 'excel pdf' },
  { label: 'Run invoicing', href: '/invoices?run=1', icon: 'receipt', roles: FIN, keywords: 'create invoices bill' },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    if (!getToken()) { router.replace('/login'); return; }
    setUser(getUser());
  }, [router]);
  if (!user) return null;
  return <NavProvider><Shell user={user}>{children}</Shell></NavProvider>;
}

function Shell({ user, children }: { user: User; children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const nav = useNav()!;
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [palette, setPalette] = useState(false);
  const [newMenu, setNewMenu] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem('rax-side') === 'min'); setOpenGroups(JSON.parse(localStorage.getItem('rax-groups') ?? '{}')); } catch { /* private mode */ }
  }, []);
  useEffect(() => { setMobile(false); setNewMenu(false); setUserMenu(false); }, [path]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v); }
      else if (e.key === '/' && !palette && !/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement)?.tagName) && !(e.target as HTMLElement)?.isContentEditable) { e.preventDefault(); setPalette(true); }
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [palette]);

  const allowed = (r?: string[]) => !r || r.includes(user.role);
  const active = (href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(href + '/'));
  const toggleGroup = (k: string, open: boolean) => setOpenGroups((g) => { const n = { ...g, [k]: open }; try { localStorage.setItem('rax-groups', JSON.stringify(n)); } catch {} return n; });
  const toggleSide = () => setCollapsed((c) => { try { localStorage.setItem('rax-side', c ? 'full' : 'min'); } catch {} return !c; });
  const go = useCallback((href: string) => { nav.jump(); router.push(href); }, [nav, router]);
  const [expand, setExpand] = useState(false);
  useEffect(() => setExpand(false), [path]);
  const full = nav.trail;
  // long trails: first crumb, … , last three (click … to see them all)
  const trail = !expand && full.length > 5 ? [full[0], { path: '…', href: '', label: '…' }, ...full.slice(-3)] : full;
  const back = full.length > 1 ? full[full.length - 2] : null;
  const initials = user.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className={`shell${collapsed ? ' min' : ''}${mobile ? ' mobile-open' : ''}`}>
      <aside className="side" aria-label="Main menu">
        <div className="brand">
          <Link href="/" className="brand-link" onClick={() => nav.jump()}><span className="brand-mark">RX</span><span className="brand-name">RAX</span></Link>
          <button className="side-toggle" onClick={toggleSide} title={collapsed ? 'Expand menu' : 'Collapse menu'} aria-label={collapsed ? 'Expand menu' : 'Collapse menu'}><Icon name={collapsed ? 'chevron' : 'back'} size={16} /></button>
        </div>
        <button className="side-search" onClick={() => setPalette(true)} title="Search or jump to (Ctrl/⌘ K)"><Icon name="search" size={16} /><span>Search or jump to…</span><kbd>⌘K</kbd></button>
        <nav className="nav">
          {NAV.map((g) => {
            const items = g.items.filter((i) => allowed(i.roles));
            if (!items.length) return null;
            const hasActive = items.some((i) => active(i.href));
            const open = !g.collapsible || hasActive || openGroups[g.key] === true;
            return (
              <div key={g.key} className="nav-sec">
                {g.label && (g.collapsible
                  ? <button className="nav-group click" onClick={() => toggleGroup(g.key, !open)} aria-expanded={open}>{g.label}<Icon name="chevron" size={12} className={open ? 'rot' : ''} /></button>
                  : <div className="nav-group">{g.label}</div>)}
                {open && items.map((i) => (
                  <Link key={i.href} href={i.href} onClick={() => nav.jump()} className={active(i.href) ? 'active' : ''} title={collapsed ? i.label : undefined}>
                    <Icon name={i.icon} /><span>{i.label}</span>
                  </Link>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          <div className="me"><span className="me-avatar">{initials}</span><span className="me-text"><b>{user.name}</b><span>{user.role.replace(/_/g, ' ')}</span></span></div>
        </div>
      </aside>
      {mobile && <div className="side-scrim" onClick={() => setMobile(false)} />}

      <div className="main">
        <header className="topbar">
          <button className="icon-btn only-mobile" onClick={() => setMobile(true)} aria-label="Open menu"><Icon name="menu" /></button>
          {back && <button className="icon-btn" onClick={() => router.push(back.href)} title={`Back to ${back.label}`} aria-label={`Back to ${back.label}`}><Icon name="back" /></button>}
          <nav className="crumbs" aria-label="You are here">
            {trail.map((c, i) => (
              <span key={c.path + i} className="crumb">
                {i > 0 && <Icon name="chevron" size={14} className="crumb-sep" />}
                {c.path === '…' ? <button className="crumb-more" onClick={() => setExpand(true)} title={full.slice(1, -3).map((x) => x.label).join(' › ')}>…</button>
                  : i === trail.length - 1
                  ? <span className="crumb-here" aria-current="page">{i === 0 ? <><Icon name="home" size={15} /> {c.label}</> : c.label}</span>
                  : <Link href={c.href}>{i === 0 ? <><Icon name="home" size={15} /><span className="crumb-home-label"> {c.label}</span></> : c.label}</Link>}
              </span>
            ))}
          </nav>
          <div className="topbar-right">
            <button className="top-search" onClick={() => setPalette(true)}><Icon name="search" size={16} /><span>Search</span><kbd>⌘K</kbd></button>
            <div className="menu-wrap">
              <button className="btn primary" onClick={() => { setNewMenu(!newMenu); setUserMenu(false); }} aria-expanded={newMenu}><Icon name="plus" size={16} /> New</button>
              {newMenu && <div className="menu" onMouseLeave={() => setNewMenu(false)}>
                {CREATE.filter((c) => allowed(c.roles)).map((c) => <button key={c.href} onClick={() => go(c.href)}><Icon name={c.icon} size={16} />{c.label}</button>)}
              </div>}
            </div>
            <div className="menu-wrap">
              <button className="avatar-btn" onClick={() => { setUserMenu(!userMenu); setNewMenu(false); }} aria-label="Account" title={user.name}>{initials}</button>
              {userMenu && <div className="menu right" onMouseLeave={() => setUserMenu(false)}>
                <div className="menu-head"><b>{user.name}</b><span>{user.email} · {user.role.replace(/_/g, ' ')}</span></div>
                <button onClick={() => go('/settings')}><Icon name="gear" size={16} />Settings</button>
                <button onClick={() => { clearSession(); router.replace('/login'); }}><Icon name="logout" size={16} />Sign out</button>
              </div>}
            </div>
          </div>
        </header>
        {children}
      </div>
      {palette && <Palette user={user} onClose={() => setPalette(false)} go={(h) => { setPalette(false); go(h); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- search or jump to (Ctrl/Cmd+K)
type Hit = { kind: string; label: string; sub?: string; href: string; icon: IconName };
const KIND_ICON: Record<string, IconName> = { Client: 'building', Contractor: 'idcard', Person: 'user', Requirement: 'briefcase', Invoice: 'receipt', Timesheet: 'clock', Profile: 'user' };

function Palette({ user, onClose, go }: { user: User; onClose: () => void; go: (href: string) => void }) {
  const [q, setQ] = useState('');
  const [records, setRecords] = useState<Hit[]>([]);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setRecords([]); return; }
    let stop = false; setBusy(true);
    const h = setTimeout(() => api<any>(`/search?q=${encodeURIComponent(t)}`).then((r) => { if (!stop) setRecords(r.results.map((x: any) => ({ ...x, icon: KIND_ICON[x.kind] ?? 'file' }))); }).catch(() => {}).finally(() => !stop && setBusy(false)), 180);
    return () => { stop = true; clearTimeout(h); };
  }, [q]);
  const allowed = (r?: string[]) => !r || r.includes(user.role);
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase();
    const match = (s: string) => !t || s.toLowerCase().includes(t);
    const pages: Hit[] = ALL_ITEMS.filter((i) => allowed(i.roles) && match(`${i.label} ${i.keywords ?? ''}`)).map((i) => ({ kind: 'Page', label: i.label, href: i.href, icon: i.icon }));
    const actions: Hit[] = CREATE.filter((c) => allowed(c.roles) && match(`${c.label} ${c.keywords ?? ''}`)).map((c) => ({ kind: 'Action', label: c.label, href: c.href, icon: c.icon }));
    const recent: Hit[] = !t ? recentRecords().slice(0, 6).map((r) => ({ kind: r.kind, label: r.label, sub: 'recently opened', href: r.href, icon: KIND_ICON[r.kind] ?? 'file' })) : [];
    const out: { title: string; hits: Hit[] }[] = [];
    if (recent.length) out.push({ title: 'Recent', hits: recent });
    if (records.length) out.push({ title: 'Records', hits: records });
    if (actions.length) out.push({ title: 'Create', hits: actions });
    if (pages.length) out.push({ title: 'Go to', hits: t ? pages : pages.slice(0, 8) });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, records]);
  const flat = groups.flatMap((g) => g.hits);
  useEffect(() => { setSel(0); }, [q, records]);
  useEffect(() => { list.current?.querySelector('.pal-item.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(flat.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter' && flat[sel]) { e.preventDefault(); go(flat[sel].href); }
    else if (e.key === 'Escape') onClose();
  };
  let n = -1;
  return (
    <div className="pal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pal" role="dialog" aria-label="Search or jump to">
        <div className="pal-input"><Icon name="search" /><input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder="Search clients, people, requirements, invoices… or type a page name" aria-label="Search" />{busy && <span className="pal-busy" />}<kbd>Esc</kbd></div>
        <div className="pal-list" ref={list}>
          {groups.map((g) => (
            <div key={g.title}>
              <div className="pal-group">{g.title}</div>
              {g.hits.map((h) => { n++; const i = n; return (
                <button key={g.title + h.href + h.label} className={`pal-item${i === sel ? ' on' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(h.href)}>
                  <span className="pal-ico"><Icon name={h.icon} size={16} /></span>
                  <span className="pal-text"><b>{h.label}</b>{h.sub && <span>{h.sub}</span>}</span>
                  <span className="pal-kind">{h.kind}</span>
                </button>
              ); })}
            </div>
          ))}
          {!flat.length && <div className="pal-empty">{q.trim().length < 2 ? 'Type to search' : busy ? 'Searching…' : `Nothing matches “${q}”`}</div>}
        </div>
        <div className="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>/</kbd> or <kbd>⌘K</kbd> to open search anywhere</span></div>
      </div>
    </div>
  );
}
