'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Stat, date, inr, useAction, useApi } from '@/lib/ui';

const monthBounds = (m: string) => { const [y, mo] = m.split('-').map(Number); return [`${m}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)]; };
const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export default function InvoicesPage() {
  const router = useRouter();
  const { data, error, reload } = useApi<any[]>('/invoices');
  const ageing = useApi('/reports/ageing');
  const clients = useApi<any[]>('/clients');
  const [run, setRun] = useState(false);
  const [period, setPeriod] = useState(lastMonth());
  const [client, setClient] = useState('');
  const [made, setMade] = useState<any[] | null>(null);
  const a = useAction();
  const b = ageing.data?.buckets;
  return (
    <Page title="Invoices & receivables" subtitle="Invoices are generated from approved timesheets with GST (CGST+SGST in-state, IGST inter-state)"
      actions={<Button kind="primary" onClick={() => { setMade(null); setRun(true); }}>Run invoicing</Button>}>
      <Alert>{error}</Alert>
      {b && <div className="grid g4" style={{ marginBottom: 16, gridTemplateColumns: 'repeat(5, minmax(0,1fr))' }}>
        <Stat label="Not yet due" value={inr(b.current)} /><Stat label="1–30 days late" value={inr(b.d1_30)} tone={b.d1_30 ? 'warn' : undefined} />
        <Stat label="31–60 days late" value={inr(b.d31_60)} tone={b.d31_60 ? 'warn' : undefined} /><Stat label="61–90 days late" value={inr(b.d61_90)} tone={b.d61_90 ? 'bad' : undefined} />
        <Stat label="90+ days late" value={inr(b.d90_plus)} tone={b.d90_plus ? 'bad' : undefined} /></div>}
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No invoices yet. Approve timesheets, then run invoicing for the month.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Number</th><th>Client</th><th>Period</th><th>Issued</th><th>Due</th><th className="n">Subtotal</th><th className="n">GST</th><th className="n">Total</th><th className="n">Outstanding</th><th>Status</th></tr></thead>
            <tbody>{data.map((i) => (
              <tr key={i.id} className="click" onClick={() => router.push(`/invoices/${i.id}`)}>
                <td className="mono">{i.number}</td><td>{i.client}</td><td className="small">{date(i.period_start)} – {date(i.period_end)}</td><td className="small">{date(i.issue_date)}</td><td className="small">{date(i.due_date)}</td>
                <td className="n">{inr(i.subtotal)}</td><td className="n">{inr(i.cgst + i.sgst + i.igst)}</td><td className="n"><b>{inr(i.total)}</b></td><td className="n">{inr(i.outstanding)}</td><td><Badge>{i.status}</Badge></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {run && (
        <Modal title="Run invoicing" onClose={() => setRun(false)}>
          <Alert>{a.error}</Alert>
          {!made ? <>
            <p className="small muted">Creates draft invoices for every approved timesheet in the month that is not yet invoiced: one invoice per client and PO. Hourly contracts bill hours and overtime; monthly contracts bill the month prorated by days worked.</p>
            <div className="form"><Field label="Month"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
              <Field label="Client"><select value={client} onChange={(e) => setClient(e.target.value)}><option value="">All clients</option>{(clients.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field></div>
            <div className="modal-foot"><Button onClick={() => setRun(false)}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { const [ps, pe] = monthBounds(period); setMade(await api('/invoices/run', { body: { period_start: ps, period_end: pe, client_id: client ? Number(client) : undefined } })); reload(); ageing.reload(); })}>Create draft invoices</Button></div>
          </> : <>
            {made.length ? <Alert tone="good">{made.length} draft invoice(s) created: {made.map((m) => m.number).join(', ')}</Alert> : <Alert tone="warn">No approved, un-invoiced timesheets in that month.</Alert>}
            <div className="modal-foot"><Button kind="primary" onClick={() => setRun(false)}>Done</Button></div></>}
        </Modal>
      )}
    </Page>
  );
}
