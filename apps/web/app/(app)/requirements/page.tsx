'use client';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Alert, Badge, Button, Card, Empty, Loading, Page, date, rate, useApi } from '@/lib/ui';
import { RequirementForm } from '@/components/RequirementForm';

function Requirements() {
  const router = useRouter();
  const sp = useSearchParams();
  const [status, setStatus] = useState('');
  const { data, error, reload } = useApi<any[]>(`/requirements${status ? `?status=${status}` : ''}`, [status]);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (sp.get('new')) setOpen(true); }, [sp]);
  return (
    <Page title="Requirements" subtitle="Open positions per client, with JD, SPOC and pipeline"
      actions={<><select style={{ width: 160 }} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['open', 'sourcing', 'submitted', 'interviewing', 'offer', 'filled', 'on_hold', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
        <Button kind="primary" onClick={() => setOpen(true)}>New requirement</Button></>}>
      <Alert>{error}</Alert>
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No requirements yet. Add one from a JD.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Role</th><th>Client / SPOC</th><th>Must-have skills</th><th>Exp</th><th>Mode</th><th className="n">Bill rate</th><th className="n">Pipeline</th><th>Priority</th><th>Status</th></tr></thead>
            <tbody>{data.map((r) => (
              <tr key={r.id} className="click" onClick={() => router.push(`/requirements/${r.id}`)}>
                <td><b>{r.title}</b><div className="small muted">{r.positions} position(s) · opened {date(r.created_at)}</div></td>
                <td>{r.client}<div className="small muted">{r.spoc ?? '—'}</div></td>
                <td><div className="chips">{r.must_skills.slice(0, 4).map((s: string) => <span key={s} className="chip plain">{s}</span>)}{r.must_skills.length > 4 && <span className="small muted">+{r.must_skills.length - 4}</span>}</div></td>
                <td className="small">{r.exp_min ?? '?'}–{r.exp_max ?? '?'} yrs</td><td><Badge>{r.work_mode}</Badge></td>
                <td className="n">{rate(r.bill_rate, r.rate_unit)}</td><td className="n">{r.submitted}/{r.pipeline}</td>
                <td><Badge>{r.priority}</Badge></td><td><Badge>{r.status}</Badge></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {open && <RequirementForm clientId={sp.get('client') ? Number(sp.get('client')) : undefined} onClose={() => setOpen(false)} onSaved={(r) => { setOpen(false); reload(); router.push(`/requirements/${r.id}`); }} />}
    </Page>
  );
}

export default function Page_() { return <Suspense fallback={<Loading />}><Requirements /></Suspense>; }
