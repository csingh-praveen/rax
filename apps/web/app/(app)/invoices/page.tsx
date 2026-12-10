'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Stat, date, inr, useAction, useApi } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';
import { EINV_BADGE, ProblemList, RecordIrnModal, downloadEInvoiceJson } from '@/components/EInvoice';

const monthBounds = (m: string) => { const [y, mo] = m.split('-').map(Number); return [`${m}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)]; };
const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export default function InvoicesPage() {
  const router = useRouter();
  const { data, error, reload } = useApi<any[]>('/invoices');
  const t = useTable(data, { text: (i) => [i.number, i.client, i.status, i.po_number, i.irn, i.einv_status],
    sorts: { number: (i) => i.seq ?? i.number, client: (i) => i.client, period: (i) => i.period_start, issued: (i) => i.issue_date, due: (i) => i.due_date, subtotal: (i) => Number(i.subtotal),
      gst: (i) => Number(i.cgst) + Number(i.sgst) + Number(i.igst), total: (i) => Number(i.total), outstanding: (i) => Number(i.outstanding), status: (i) => i.status, einv: (i) => i.einv_status ?? '' } });
  const ageing = useApi('/reports/ageing');
  const clients = useApi<any[]>('/clients');
  const [run, setRun] = useState(false);
  const [period, setPeriod] = useState(lastMonth());
  const [client, setClient] = useState('');
  const [made, setMade] = useState<any[] | null>(null);
  const a = useAction();
  const settings = useApi('/settings');
  const einvOn = settings.data ? settings.data.company.einvoice_enabled !== 'no' : false;
  const [sel, setSel] = useState<number[]>([]);
  const [problems, setProblems] = useState<any[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ex = useAction();
  const registrable = (i: any) => !['draft', 'cancelled'].includes(i.status) && i.einv_status !== 'registered' && i.einv_status !== 'cancelled';
  const pending = (data ?? []).filter(registrable);
  const toggle = (id: number) => setSel((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const b = ageing.data?.buckets;
  return (
    <Page title="Invoices & receivables" subtitle="Invoices are generated from approved timesheets with GST (CGST+SGST in-state, IGST inter-state)"
      actions={<>
        {einvOn && <Button onClick={() => setImporting(true)} title="Bring back the IRN, Ack No and signed QR from the IRP or your GSP">Import IRP response</Button>}
        <Button kind="primary" onClick={() => { setMade(null); setRun(true); }}>Run invoicing</Button></>}>
      <Alert>{error}</Alert><Alert>{ex.error}</Alert><Alert tone="good">{note}</Alert>
      {einvOn && pending.length > 0 && <Alert tone="info">
        <div className="spread" style={{ gap: 12 }}>
          <span><b>{pending.length}</b> issued invoice{pending.length > 1 ? 's are' : ' is'} not registered for GST e-invoicing yet. Tick them below and download one JSON for the IRP bulk upload.</span>
          <span className="row" style={{ gap: 6 }}>
            <Button small onClick={() => setSel(pending.map((i) => i.id))}>Select all {pending.length}</Button>
            <Button small kind="primary" disabled={!sel.length} busy={ex.busy} onClick={() => ex.run(async () => {
              setProblems(null); setNote(null);
              const r = await downloadEInvoiceJson(sel);
              if (r.problems) setProblems(r.problems); else if (r.error) throw new Error(r.error);
              else { setNote(`e-Invoice JSON for ${sel.length} invoice(s) downloaded. Upload it on the IRP (Bulk Upload), then use "Import IRP response" with the result.`); setSel([]); reload(); }
            })}>Download e-invoice JSON{sel.length ? ` (${sel.length})` : ''}</Button>
          </span>
        </div>
      </Alert>}
      {problems && <Alert tone="warn"><b>Not downloaded: fix these first</b> (open an invoice to see links to the fix)<div style={{ marginTop: 6 }}><ProblemList problems={problems} /></div></Alert>}
      {b && <div className="grid g4" style={{ marginBottom: 16, gridTemplateColumns: 'repeat(5, minmax(0,1fr))' }}>
        <Stat label="Not yet due" value={inr(b.current)} /><Stat label="1–30 days late" value={inr(b.d1_30)} tone={b.d1_30 ? 'warn' : undefined} />
        <Stat label="31–60 days late" value={inr(b.d31_60)} tone={b.d31_60 ? 'warn' : undefined} /><Stat label="61–90 days late" value={inr(b.d61_90)} tone={b.d61_90 ? 'bad' : undefined} />
        <Stat label="90+ days late" value={inr(b.d90_plus)} tone={b.d90_plus ? 'bad' : undefined} /></div>}
      <QuickSearch t={t} placeholder="Search invoice number, client, PO, status…" />
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No invoices yet. Approve timesheets, then run invoicing for the month.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr>{einvOn && <th style={{ width: 28 }}></th>}<t.Th k="number">Number</t.Th><t.Th k="client">Client</t.Th><t.Th k="period">Period</t.Th><t.Th k="issued">Issued</t.Th><t.Th k="due">Due</t.Th><t.Th k="subtotal" className="n">Subtotal</t.Th><t.Th k="gst" className="n">GST</t.Th><t.Th k="total" className="n">Total</t.Th><t.Th k="outstanding" className="n">Outstanding</t.Th><t.Th k="status">Status</t.Th>{einvOn && <t.Th k="einv">e-Invoice</t.Th>}</tr></thead>
            <tbody>{t.rows.map((i) => (
              <tr key={i.id} className="click" onClick={() => router.push(`/invoices/${i.id}`)}>
                {einvOn && <td onClick={(ev) => ev.stopPropagation()}>{registrable(i) && <input type="checkbox" checked={sel.includes(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.number}`} />}</td>}
                <td className="mono">{i.number}</td><td>{i.client}</td><td className="small">{date(i.period_start)} – {date(i.period_end)}</td><td className="small">{date(i.issue_date)}</td><td className="small">{date(i.due_date)}</td>
                <td className="n">{inr(i.subtotal)}</td><td className="n">{inr(i.cgst + i.sgst + i.igst)}</td><td className="n"><b>{inr(i.total)}</b></td><td className="n">{inr(i.outstanding)}</td><td><Badge>{i.status}</Badge></td>
                {einvOn && <td>{i.einv_status ? <Badge tone={EINV_BADGE[i.einv_status][0]}>{i.einv_status === 'exported' ? 'IRN pending' : i.einv_status === 'registered' ? 'IRN ✓' : 'IRN cancelled'}</Badge> : registrable(i) ? <span className="small muted">not registered</span> : null}</td>}
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {importing && <RecordIrnModal onClose={() => setImporting(false)} onDone={(m) => { setImporting(false); setNote(m); reload(); }} />}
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
