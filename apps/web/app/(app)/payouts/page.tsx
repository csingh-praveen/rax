'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Stat, date, inr, useAction, useApi, CheckAll } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';

const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export default function PayoutsPage() {
  const { data, error, reload } = useApi<any[]>('/payouts');
  const t = useTable(data, { text: (p) => [p.full_name, p.client, p.invoice_number, p.status, p.reference],
    persist: 'payouts', filters: { bank: { get: (p) => !!p.bank_last4, label: (v) => (v === 'true' ? 'Bank details on file' : 'Bank details missing') } },
    sorts: { name: (p) => p.full_name, client: (p) => p.client, period: (p) => p.period_start, gross: (p) => Number(p.gross), tds: (p) => Number(p.tds), net: (p) => Number(p.net), invoice: (p) => p.invoice_number, bank: (p) => (p.bank_last4 ? 1 : 0), status: (p) => p.status } });
  const [sel, setSel] = useState<number[]>([]);
  const [run, setRun] = useState(false);
  const [period, setPeriod] = useState(lastMonth());
  const [paying, setPaying] = useState<any>(null);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const isFinance = ['admin', 'finance'].includes(getUser()?.role ?? '');
  const sum = (s: string) => (data ?? []).filter((p) => p.status === s).reduce((x, p) => x + p.net, 0);
  return (
    <Page title="Contractor payouts" subtitle="Pay rate × approved timesheet, TDS deducted. Pay-when-paid payouts stay on hold until the client pays."
      actions={<>
        {isFinance && <a className="btn" href={fileUrl('/payouts/bank-file')} onClick={(e) => { if (!(data ?? []).some((p) => p.status === 'approved')) { e.preventDefault(); setInfo('Approve payouts first; the bank file contains approved payouts.'); } }}>Download bank file</a>}
        <Button kind="primary" onClick={() => setRun(true)}>Calculate payouts</Button></>}>
      <Alert>{error ?? a.error}</Alert><Alert tone="info">{info}</Alert>
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="On hold (awaiting client payment)" value={inr(sum('on_hold'))} /><Stat label="Pending approval" value={inr(sum('pending'))} />
        <Stat label="Approved, to pay" value={inr(sum('approved'))} tone={sum('approved') ? 'warn' : undefined} /><Stat label="Paid" value={inr(sum('paid'))} tone="good" />
      </div>
      <QuickSearch t={t} placeholder="Search contractor, client, invoice, UTR…" />
      <Card pad={false} title={sel.length ? `${sel.length} selected` : undefined} actions={sel.length && isFinance ? <Button small kind="primary" onClick={() => a.run(async () => { await api('/payouts/approve', { body: { ids: sel } }); setSel([]); reload(); })}>Approve selected</Button> : undefined}>
        {!data ? <Loading /> : !data.length ? <Empty>No payouts yet. Approve timesheets, then calculate payouts for the month.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th style={{ width: 28 }}><CheckAll ids={t.rows.filter((p: any) => p.status === 'pending').map((p: any) => p.id)} selected={sel} onChange={setSel} label="Tick all pending" /></th><t.Th k="name">Contractor</t.Th><t.Th k="period">Client · period</t.Th><t.Th k="gross" className="n">Gross</t.Th><t.Th k="tds" className="n">TDS</t.Th><t.Th k="net" className="n">Net</t.Th><t.Th k="invoice">Client invoice</t.Th><t.Th k="bank">Bank</t.Th><t.Th k="status">Status</t.Th><th></th></tr></thead>
            <tbody>{t.rows.map((p) => (
              <tr key={p.id}>
                <td>{p.status === 'pending' && <input type="checkbox" checked={sel.includes(p.id)} onChange={() => setSel(sel.includes(p.id) ? sel.filter((x) => x !== p.id) : [...sel, p.id])} />}</td>
                <td><Link href={`/talent/${p.person_id}`}>{p.full_name}</Link></td><td>{p.client}<div className="small muted">{date(p.period_start)}</div></td>
                <td className="n">{inr(p.gross, 2)}</td><td className="n">{inr(p.tds, 2)} <span className="small muted">({p.tds_pct}%)</span></td><td className="n"><b>{inr(p.net, 2)}</b></td>
                <td className="small">{p.invoice_number ? <>{p.invoice_number} <Badge>{p.invoice_status}</Badge></> : 'not invoiced'}</td>
                <td className="small">{p.bank_last4 ? `••••${p.bank_last4}` : <span style={{ color: 'var(--bad)' }}>missing</span>}</td>
                <td><Badge>{p.status}</Badge>{p.reference && <div className="small muted">{p.reference}</div>}</td>
                <td>{p.status === 'approved' && isFinance && <Button small onClick={() => setPaying(p)}>Mark paid</Button>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {run && <Modal title="Calculate contractor payouts" onClose={() => setRun(false)}>
        <p className="small muted">Creates one payout per approved timesheet in the month that has no payout yet.</p>
        <Field label="Month"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
        <div className="modal-foot"><Button onClick={() => setRun(false)}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { const [y, m] = period.split('-').map(Number); const r = await api('/payouts/run', { body: { period_start: `${period}-01`, period_end: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) } }); setInfo(`${r.length} payout(s) calculated`); setRun(false); reload(); })}>Calculate</Button></div>
      </Modal>}
      {paying && <PaidForm payout={paying} onClose={() => setPaying(null)} onSaved={() => { setPaying(null); reload(); setInfo('Marked paid; remittance advice sent to the contractor.'); }} />}
    </Page>
  );
}

function PaidForm({ payout, onClose, onSaved }: any) {
  const [ref, setRef] = useState(''); const [on, setOn] = useState(new Date().toISOString().slice(0, 10)); const a = useAction();
  return <Modal title={`Mark paid: ${payout.full_name} (${inr(payout.net, 2)})`} onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="UTR / bank reference"><input value={ref} onChange={(e) => setRef(e.target.value)} /></Field><Field label="Paid on"><input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field></div>
    <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!ref} onClick={() => a.run(async () => { await api(`/payouts/${payout.id}/paid`, { body: { reference: ref, paid_on: on } }); onSaved(); })}>Mark paid & send remittance</Button></div></Modal>;
}
