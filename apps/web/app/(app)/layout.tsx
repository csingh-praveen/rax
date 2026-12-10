'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { clearSession, getToken, getUser, type User } from '@/lib/api';

const NAV: { group: string; items: { href: string; label: string; roles?: string[] }[] }[] = [
  { group: 'Overview', items: [{ href: '/', label: 'Dashboard' }] },
  { group: 'Clients', items: [{ href: '/clients', label: 'Clients & contracts' }, { href: '/requirements', label: 'Requirements' }] },
  { group: 'Talent', items: [{ href: '/sourcing', label: 'Sourcing & search' }, { href: '/talent', label: 'Contractor database' }, { href: '/roles', label: 'Browse by role' }, { href: '/duplicates', label: 'Duplicates' }, { href: '/quality', label: 'Junk clean-up' }, { href: '/linkedin', label: 'LinkedIn profiles' }, { href: '/imports', label: 'Imports & review' }, { href: '/interviews', label: 'Interviews' }] },
  { group: 'Delivery', items: [{ href: '/contractors', label: 'Contractors (HRMS)' }, { href: '/timesheets', label: 'Timesheets' }] },
  { group: 'Accounting', items: [{ href: '/invoices', label: 'Invoices & receivables', roles: ['admin', 'finance', 'account_manager'] }, { href: '/payouts', label: 'Contractor payouts', roles: ['admin', 'finance', 'account_manager'] }] },
  { group: 'System', items: [{ href: '/messages', label: 'Message log' }, { href: '/learning', label: 'Rules & learning' }, { href: '/ai-usage', label: 'AI usage & spend', roles: ['admin', 'account_manager', 'finance'] }, { href: '/settings', label: 'Settings' }] },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    if (!getToken()) { router.replace('/login'); return; }
    setUser(getUser());
  }, [router]);
  if (!user) return null;
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><div className="brand-mark">RX</div>RAX</div>
        <nav className="nav">
          {NAV.map((g) => {
            const items = g.items.filter((i) => !i.roles || i.roles.includes(user.role));
            if (!items.length) return null;
            return <div key={g.group}><div className="nav-group">{g.group}</div>{items.map((i) => <Link key={i.href} href={i.href} className={active(i.href) ? 'active' : ''}>{i.label}</Link>)}</div>;
          })}
        </nav>
        <div className="side-foot">
          <div style={{ color: '#fff' }}>{user.name}</div>
          <div style={{ marginBottom: 6 }}>{user.role.replace('_', ' ')}</div>
          <button onClick={() => { clearSession(); router.replace('/login'); }}>Sign out</button>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
