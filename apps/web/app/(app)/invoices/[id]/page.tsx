'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Stat, date, inr, useAction, useApi, useForm } from '@/lib/ui';
import { EInvoiceCard } from '@/components/EInvoice';
import { InvoicePreview } from '@/components/InvoicePreview';
import { useRouter } from 'next/navigation';

export default function InvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi(`/invoices/${id}`);
  const tpl = useApi(data ? `/clients/${data.invoice.client_id}/invoice-template` : null);
  const [pay, setPay] = useState(false);
  const [preview, setPreview] = useState(false);
  const router = useRouter();
  const [info, setInfo] = useState<string | null>(null);
  const [einvWarn, setEinvWarn] = useState<string | null>(null);
  const a = useAction();
  if (error) return <Page title="Invoice"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Invoice"><Loading /></Page>;
  const i = data.invoice;
  const outstanding = i.total - i.amount_received - i.tds_received;
  return (
    <Page title={`Invoice ${i.number}`} crumb={i.number} subtitle={<><Link href={`/clients/${i.client_id}`}>{i.client}</Link> · {date(i.period_start)} – {date(i.period_end)} {i.po_number && `· PO ${i.po_number}`}</>}
      actions={<>
        <Badge>{i.status}</Badge>
        <Link className="btn" href={`/invoices/${id}/edit`}>{['draft', 'issued'].includes(i.status) && i.einv_status !== 'registered' && !(i.amount_received > 0) ? 'Edit invoice' : 'View as printed'}</Link>
        <Button onClick={() => setPreview(true)}>Preview</Button>
        <a className="btn" href={fileUrl(`/invoices/${id}/xlsx`)}>Download Excel</a>
        <a className="btn" href={fileUrl(`/invoices/${id}/pdf`)} target="_blank" rel="noreferrer">PDF</a>
        {i.status === 'draft' && <Button kind="primary" busy={a.busy} onClick={() => a.run(async () => {
          const r = await api(`/invoices/${id}/issue`, { body: {} });
          if (r?.einvoice?.ok) setInfo(`Issued and registered on the IRP: IRN ${String(r.einvoice.irn).slice(0, 12)}…, Ack No ${r.einvoice.ack_no}.`);
          else if (r?.einvoice) setEinvWarn(`Issued, but the IRN was not generated: ${r.einvoice.problems ? r.einvoice.problems.map((x: any) => String(x.message).replace(/\.$/, '')).join('; ') : r.einvoice.error}. Fix it and use Generate IRN below.`);
          reload(); })}>Issue invoice</Button>}
        {['issued', 'part_paid'].includes(i.status) && <><Button onClick={() => a.run(async () => { await api(`/invoices/${id}/remind`, { body: {} }); setInfo('Payment reminder emailed to the client AP contact'); })}>Send reminder</Button><Button kind="primary" onClick={() => setPay(true)}>Record payment</Button></>}
        {i.status === 'draft' && !i.einv_status && <Button kind="danger" onClick={() => confirm(`Delete draft invoice ${i.number}? Its timesheets can be invoiced again. This cannot be undone.`) && a.run(async () => { await api(`/invoices/${id}`, { method: 'DELETE' }); router.push('/invoices'); })}>Delete draft</Button>}
        {i.status === 'issued' && i.amount_received === 0 && i.einv_status !== 'registered' && <Button kind="danger" onClick={() => confirm('Cancel this invoice? Its timesheets become billable again.') && a.run(async () => { await api(`/invoices/${id}/cancel`, { body: {} }); reload(); })}>Cancel</Button>}
      </>}>
      <Alert>{a.error}</Alert><Alert tone="good">{info}</Alert><Alert tone="warn">{einvWarn}</Alert>
      {tpl.data && <p className="small muted" style={{ marginTop: 0 }}>Excel and PDF use the <b>{tpl.data.name}</b> template{tpl.data.is_master ? ' (master)' : ` (set for ${i.client})`}. Change it on the <Link href={`/clients/${i.client_id}`}>client</Link> or in <Link href="/settings">Settings</Link>.</p>}
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Total (incl. GST)" value={inr(i.total, 2)} /><Stat label="Received" value={inr(i.amount_received, 2)} />
        <Stat label="TDS deducted by client" value={inr(i.tds_received, 2)} hint="Reconcile with Form 26AS" /><Stat label="Outstanding" value={inr(outstanding, 2)} tone={outstanding > 1 && new Date(i.due_date) < new Date() ? 'bad' : undefined} hint={`due ${date(i.due_date)}`} />
      </div>
      <div style={{ marginBottom: 16 }}><EInvoiceCard invoiceId={Number(id)} clientId={i.client_id} invoiceStatus={i.status} onChanged={reload} /></div>
      <div className="grid g2">
        <Card title="Lines" pad={false}>
          <table className="t"><thead><tr><th>Description</th><th className="n">Qty</th><th className="n">Rate</th><th className="n">Amount</th></tr></thead><tbody>
            {data.lines.map((l: any) => <tr key={l.id}><td>{l.timesheet_id ? <Link href={`/timesheets/${l.timesheet_id}`} title="Open the timesheet">{l.description}</Link> : l.description}</td><td className="n">{l.qty} {l.unit}</td><td className="n">{inr(l.rate, 2)}</td><td className="n">{inr(l.amount, 2)}</td></tr>)}
            <tr><td colSpan={3}>Subtotal</td><td className="n">{inr(i.subtotal, 2)}</td></tr>
            {i.igst > 0 ? <tr><td colSpan={3}>IGST</td><td className="n">{inr(i.igst, 2)}</td></tr> : <><tr><td colSpan={3}>CGST</td><td className="n">{inr(i.cgst, 2)}</td></tr><tr><td colSpan={3}>SGST</td><td className="n">{inr(i.sgst, 2)}</td></tr></>}
            <tr><td colSpan={3}><b>Total</b></td><td className="n"><b>{inr(i.total, 2)}</b></td></tr>
          </tbody></table>
        </Card>
        <Card title="Payments" pad={false}>
          {data.payments.length ? <table className="t"><tbody>{data.payments.map((p: any) => <tr key={p.id}><td>{date(p.paid_on)}<div className="small muted">{p.reference}</div></td><td className="n">{inr(p.amount, 2)}{p.tds_amount > 0 && <div className="small muted">+ TDS {inr(p.tds_amount, 2)}</div>}</td></tr>)}</tbody></table> : <Empty>No payments recorded</Empty>}
        </Card>
      </div>
      {preview && <InvoicePreview id={Number(id)} number={i.number} onClose={() => setPreview(false)} />}
      {pay && <PaymentForm invoiceId={Number(id)} outstanding={outstanding} onClose={() => setPay(false)} onSaved={() => { setPay(false); reload(); setInfo('Payment recorded. Any pay-when-paid contractor payouts for this invoice are now released.'); }} />}
    </Page>
  );
}

function PaymentForm({ invoiceId, outstanding, onClose, onSaved }: any) {
  const f = useForm({ amount: String(Math.round(outstanding * 100) / 100), tds_amount: '0', paid_on: new Date().toISOString().slice(0, 10), reference: '' });
  const a = useAction();
  return (
    <Modal title="Record client payment" onClose={onClose}>
      <Alert>{a.error}</Alert>
      <div className="form">
        <Field label="Amount received (₹)"><input type="number" value={f.v.amount} onChange={f.set('amount')} /></Field>
        <Field label="TDS deducted by client (₹)" hint="Counts towards settling the invoice"><input type="number" value={f.v.tds_amount} onChange={f.set('tds_amount')} /></Field>
        <Field label="Received on"><input type="date" value={f.v.paid_on} onChange={f.set('paid_on')} /></Field>
        <Field label="UTR / reference"><input value={f.v.reference} onChange={f.set('reference')} /></Field>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/invoices/${invoiceId}/payments`, { body: { amount: Number(f.v.amount), tds_amount: Number(f.v.tds_amount), paid_on: f.v.paid_on, reference: f.v.reference } }); onSaved(); })}>Save payment</Button></div>
    </Modal>
  );
}
