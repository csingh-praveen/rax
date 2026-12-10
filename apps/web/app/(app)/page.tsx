'use client';
import Link from 'next/link';
import { Badge, Card, Empty, Loading, Page, Stat, dateTime, inr, useApi } from '@/lib/ui';

import { getUser } from '@/lib/api';
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const firstName = () => getUser()?.name?.split(/\s+/)[0] ?? '';
const STAGES = ['sourced', 'screened', 'shortlisted', 'submitted', 'client_interview', 'selected', 'offered', 'joined'];

export default function Dashboard() {
  const { data, error } = useApi('/dashboard');
  if (error) return <Page title="Dashboard"><div className="alert bad">{error}</div></Page>;
  if (!data) return <Page title="Dashboard"><Loading /></Page>;
  const c = data.counts;
  const funnel = Object.fromEntries(data.funnel.map((f: any) => [f.stage, Number(f.n)]));
  const maxF = Math.max(1, ...STAGES.map((s) => funnel[s] ?? 0));
  return (
    <Page title={`${greeting()}${firstName() ? `, ${firstName()}` : ''}`} crumb="Dashboard" subtitle="Requirements, pipeline, delivery and cash at a glance. Click any number to open it.">
      <div className="grid g6" style={{ marginBottom: 16 }}>
        <Stat href="/requirements" label="Open requirements" value={c.open_requirements} hint={`${c.open_positions} positions`} />
        <Stat href="/requirements" label="Submissions this month" value={c.submissions_mtd} />
        <Stat href="/interviews" label="Interviews next 7 days" value={c.interviews_7d} />
        <Stat href="/contractors" label="Active contractors" value={c.active_contractors} hint={`${c.bench} on bench · ${c.ending_30d} ending in 30d`} tone={Number(c.ending_30d) ? 'warn' : undefined} />
        <Stat href={Number(c.needs_review) ? '/imports' : '/talent'} label="Talent pool" value={c.talent_pool} hint={Number(c.needs_review) ? `${c.needs_review} need review` : 'all reviewed'} />
        <Stat href="/timesheets" label="Overdue timesheets" value={c.overdue_timesheets} tone={Number(c.overdue_timesheets) ? 'bad' : 'good'} />
      </div>
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat href="/invoices" label="Revenue this month (pre-GST)" value={inr(c.revenue_mtd)} />
        <Stat href="/invoices" label="Receivables outstanding" value={inr(c.receivables)} />
        <Stat href="/invoices?run=1" label="Approved, not yet invoiced" value={`${c.unbilled_timesheets} timesheets`} tone={Number(c.unbilled_timesheets) ? 'warn' : undefined} />
        <Stat href="/payouts" label="Contractor payouts due" value={inr(c.payouts_due)} />
      </div>
      <div className="grid g3">
        <Card title="Pipeline funnel">
          {STAGES.map((s) => (
            <div key={s} style={{ marginBottom: 8 }}>
              <div className="spread small"><span>{s.replace('_', ' ')}</span><b>{funnel[s] ?? 0}</b></div>
              <div className="bar"><div style={{ width: `${((funnel[s] ?? 0) / maxF) * 100}%` }} /></div>
            </div>
          ))}
        </Card>
        <Card title="Upcoming interviews" actions={<Link href="/interviews" className="small">All</Link>} pad={false}>
          {data.upcoming.length ? (
            <table className="t"><tbody>{data.upcoming.map((i: any) => (
              <tr key={i.id}><td><Link href={`/talent/${i.person_id}`}><b>{i.full_name}</b></Link><div className="small muted">{i.round} · {i.title} · {i.client}</div></td><td className="small">{dateTime(i.start_at)}<div><Badge>{i.status}</Badge></div></td></tr>
            ))}</tbody></table>
          ) : <Empty>No interviews scheduled</Empty>}
        </Card>
        <Card title="Margin by client (active)" pad={false}>
          {data.margins.length ? (
            <table className="t"><thead><tr><th>Client</th><th className="n">Contractors</th><th className="n">Avg margin</th></tr></thead>
              <tbody>{data.margins.map((m: any) => <tr key={m.client}><td>{m.client}</td><td className="n">{m.contractors}</td><td className="n">{m.avg_margin_pct ?? '—'}%</td></tr>)}</tbody></table>
          ) : <Empty>No active placements yet</Empty>}
        </Card>
      </div>
    </Page>
  );
}
