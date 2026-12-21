'use client';
import Link from 'next/link';
import { useState } from 'react';
import { OfferLetterModal } from '@/components/OfferLetterModal';
import { Badge, Button, Card, Empty, Loading, Page, Stat, dateTime, inr, useApi } from '@/lib/ui';

import { getUser } from '@/lib/api';
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const firstName = () => getUser()?.name?.split(/\s+/)[0] ?? '';
const STAGES = ['sourced', 'screened', 'shortlisted', 'submitted', 'client_interview', 'selected', 'offered', 'joined'];

export default function Dashboard() {
  const { data, error, reload } = useApi('/dashboard');
  const [renew, setRenew] = useState<any>(null);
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
      {(data.terms_ending.length > 0 || data.contracts_ending.length > 0) && <EndingSoon terms={data.terms_ending} contracts={data.contracts_ending} onRenew={setRenew} />}
      {renew && <OfferLetterModal renew {...(renew.placement_id ? { placementIds: [renew.placement_id] } : { submissionIds: [renew.submission_id] })} onClose={() => setRenew(null)} onDone={reload} />}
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

const day = (d?: string | null) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
const left = (n: any) => { const d = Number(n); return d < 0 ? <Badge tone="red">{`ended ${-d}d ago`}</Badge> : d === 0 ? <Badge tone="red">today</Badge> : <Badge tone={d <= 7 ? 'red' : 'amber'}>{`${d} day${d === 1 ? '' : 's'}`}</Badge>; };

/** Contractors' engagement terms (offer letters) and client contracts that end within a month. */
function EndingSoon({ terms, contracts, onRenew }: { terms: any[]; contracts: any[]; onRenew: (t: any) => void }) {
  return (
    <div className="grid g2" style={{ marginBottom: 16 }}>
      <Card title={`Contractor terms ending within a month (${terms.length})`} actions={<Link href="/offers" className="small">Offer letters</Link>} pad={false}>
        {terms.length ? <table className="t"><thead><tr><th>Contractor</th><th>Joined</th><th>Current term</th><th>Ends in</th><th /></tr></thead><tbody>
          {terms.map((t) => (
            <tr key={t.id}>
              <td><Link href={`/talent/${t.person_id}`}><b>{t.full_name}</b></Link><div className="small muted">{t.designation} · {t.client}</div>
                {t.contract_end && <div className="small muted">Client contract ends {day(t.contract_end)}</div>}</td>
              <td className="small nowrap">{day(t.joining_date)}</td>
              <td className="small nowrap">{day(t.term_start)} –<br />{day(t.term_end)}<div className="muted mono">{t.ref_no}</div></td>
              <td>{left(t.days_left)}</td>
              <td className="n"><Button small kind="primary" onClick={() => onRenew(t)}>Renew</Button></td>
            </tr>))}
        </tbody></table> : <Empty>No contractor terms end in the next month</Empty>}
      </Card>
      <Card title={`Client contracts ending within a month (${contracts.length})`} pad={false}>
        {contracts.length ? <table className="t"><thead><tr><th>Contract</th><th>Period</th><th>Ends in</th></tr></thead><tbody>
          {contracts.map((k) => (
            <tr key={k.id}>
              <td><Link href={`/clients/${k.client_id}`}><b>{k.name}</b></Link><div className="small muted">{k.client}{k.po_number ? ` · PO ${k.po_number}` : ''}</div>
                {k.contractors.map((p: any) => <div key={p.placement_id} className="small"><Link href={`/talent/${p.person_id}`}>{p.name}</Link>
                  <span className="muted"> · joined {day(p.joining_date)}{p.term_end ? ` · term to ${day(p.term_end)}` : ' · no offer letter'}</span></div>)}</td>
              <td className="small nowrap">{day(k.start_date)} –<br />{day(k.end_date)}</td>
              <td>{left(k.days_left)}</td>
            </tr>))}
        </tbody></table> : <Empty>No client contracts end in the next month</Empty>}
      </Card>
    </div>
  );
}
