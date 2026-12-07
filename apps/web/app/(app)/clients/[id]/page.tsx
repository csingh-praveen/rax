'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, date, inr, rate, useAction, useApi, useForm } from '@/lib/ui';
import { ClientForm } from '@/components/ClientForm';

export default function ClientDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi(`/clients/${id}`);
  const [modal, setModal] = useState<null | 'edit' | 'contact' | 'contract' | { rate: number }>(null);
  if (error) return <Page title="Client"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Client"><Loading /></Page>;
  const c = data.client;
  return (
    <Page title={c.name} subtitle={<>{c.legal_name ?? ''} {c.gstin && <span className="mono">· GSTIN {c.gstin}</span>} · {c.payment_terms_days}-day terms</>}
      actions={<><Button onClick={() => setModal('edit')}>Edit</Button><Link className="btn primary" href={`/requirements?new=1&client=${c.id}`}>New requirement</Link></>}>
      <div className="grid g2">
        <Card title="Contacts & SPOCs" actions={<Button small onClick={() => setModal('contact')}>Add contact</Button>} pad={false}>
          {data.contacts.length ? <table className="t"><tbody>{data.contacts.map((ct: any) => (
            <tr key={ct.id}><td><b>{ct.name}</b><div className="small muted">{ct.email} {ct.phone && `· ${ct.phone}`}</div></td><td><Badge tone="blue">{ct.role}</Badge></td></tr>
          ))}</tbody></table> : <Empty>Add the hiring manager, timesheet approver and AP contact</Empty>}
        </Card>
        <Card title="Contracts & rate cards" actions={<Button small onClick={() => setModal('contract')}>Add contract</Button>}>
          {data.contracts.length ? data.contracts.map((ct: any) => (
            <div key={ct.id} style={{ marginBottom: 14 }}>
              <div className="spread"><b>{ct.name}</b><span className="row"><Badge tone="blue">{ct.billing_model}</Badge><Badge tone={ct.payout_policy === 'pay_when_paid' ? 'amber' : 'gray'}>{ct.payout_policy}</Badge></span></div>
              <div className="small muted">PO {ct.po_number ?? '—'} · {date(ct.start_date)} – {date(ct.end_date)} · OT ×{ct.ot_multiplier}</div>
              <table className="t" style={{ marginTop: 6 }}><tbody>{ct.rate_cards.map((r: any) => (
                <tr key={r.id}><td>{r.role}</td><td className="small muted">{r.exp_band}</td><td className="n">{rate(r.bill_rate, r.unit)}</td></tr>
              ))}</tbody></table>
              <Button small kind="ghost" onClick={() => setModal({ rate: ct.id })}>+ Rate card line</Button>
            </div>
          )) : <Empty>No contracts yet</Empty>}
        </Card>
        <Card title="Requirements" pad={false}>
          {data.requirements.length ? <table className="t"><tbody>{data.requirements.map((r: any) => (
            <tr key={r.id}><td><Link href={`/requirements/${r.id}`}>{r.title}</Link><div className="small muted">{r.positions} position(s)</div></td><td><Badge>{r.status}</Badge></td></tr>
          ))}</tbody></table> : <Empty>No requirements</Empty>}
        </Card>
        <Card title="Contractors & invoices" pad={false}>
          <table className="t"><tbody>
            {data.placements.map((p: any) => <tr key={`p${p.id}`}><td><Link href={`/talent/${p.person_id}`}>{p.full_name}</Link><div className="small muted">{p.role_title}</div></td><td className="n">{rate(p.bill_rate, p.rate_unit)}</td><td><Badge>{p.status}</Badge></td></tr>)}
            {data.invoices.map((i: any) => <tr key={`i${i.id}`}><td><Link href={`/invoices/${i.id}`}>{i.number}</Link><div className="small muted">{date(i.issue_date)}</div></td><td className="n">{inr(i.total)}</td><td><Badge>{i.status}</Badge></td></tr>)}
            {!data.placements.length && !data.invoices.length && <tr><td><Empty>Nothing yet</Empty></td></tr>}
          </tbody></table>
        </Card>
      </div>
      {modal === 'edit' && <ClientForm initial={c} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'contact' && <ContactForm clientId={c.id} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'contract' && <ContractForm clientId={c.id} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && <RateForm contractId={modal.rate} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
    </Page>
  );
}

function ContactForm({ clientId, onClose, onSaved }: any) {
  const f = useForm({ name: '', email: '', phone: '', role: 'hiring' }); const a = useAction();
  return <Modal title="Add contact" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Name"><input value={f.v.name} onChange={f.set('name')} /></Field>
    <Field label="Role"><select value={f.v.role} onChange={f.set('role')}><option value="hiring">Hiring manager / SPOC</option><option value="approver">Timesheet approver</option><option value="finance">Finance / AP</option><option value="procurement">Procurement</option><option value="other">Other</option></select></Field>
    <Field label="Email"><input type="email" value={f.v.email} onChange={f.set('email')} /></Field>
    <Field label="Phone"><input value={f.v.phone} onChange={f.set('phone')} /></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.name} onClick={() => a.run(async () => onSaved(await api('/contacts', { body: { ...f.v, client_id: clientId } })))}>Save</Button></div></Modal>;
}

function ContractForm({ clientId, onClose, onSaved }: any) {
  const f = useForm({ name: '', billing_model: 'monthly', po_number: '', ot_multiplier: '1.5', start_date: '', end_date: '', msa_expiry: '', payout_policy: 'fixed_date' }); const a = useAction();
  return <Modal title="Add contract" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Name" span={2}><input value={f.v.name} onChange={f.set('name')} placeholder="e.g. MSA 2027 – monthly billing" /></Field>
    <Field label="Billing model"><select value={f.v.billing_model} onChange={f.set('billing_model')}><option value="monthly">Monthly (prorated by days)</option><option value="hourly">Hourly (timesheet hours)</option></select></Field>
    <Field label="PO number"><input value={f.v.po_number} onChange={f.set('po_number')} /></Field>
    <Field label="Start"><input type="date" value={f.v.start_date} onChange={f.set('start_date')} /></Field>
    <Field label="End"><input type="date" value={f.v.end_date} onChange={f.set('end_date')} /></Field>
    <Field label="Overtime multiplier"><input type="number" step="0.1" value={f.v.ot_multiplier} onChange={f.set('ot_multiplier')} /></Field>
    <Field label="Contractor payout policy"><select value={f.v.payout_policy} onChange={f.set('payout_policy')}><option value="fixed_date">Fixed date</option><option value="pay_when_paid">Pay when client pays</option></select></Field>
    <Field label="MSA expiry"><input type="date" value={f.v.msa_expiry} onChange={f.set('msa_expiry')} /></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.name} onClick={() => a.run(async () => onSaved(await api('/contracts', { body: { ...f.v, client_id: clientId, ot_multiplier: Number(f.v.ot_multiplier) } })))}>Save</Button></div></Modal>;
}

function RateForm({ contractId, onClose, onSaved }: any) {
  const f = useForm({ role: '', exp_band: '', bill_rate: '', unit: 'month' }); const a = useAction();
  return <Modal title="Rate card line" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Role"><input value={f.v.role} onChange={f.set('role')} /></Field>
    <Field label="Experience band"><input value={f.v.exp_band} onChange={f.set('exp_band')} placeholder="7-12 yrs" /></Field>
    <Field label="Bill rate (₹)"><input type="number" value={f.v.bill_rate} onChange={f.set('bill_rate')} /></Field>
    <Field label="Unit"><select value={f.v.unit} onChange={f.set('unit')}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.role || !f.v.bill_rate} onClick={() => a.run(async () => onSaved(await api('/rate-cards', { body: { ...f.v, contract_id: contractId, bill_rate: Number(f.v.bill_rate) } })))}>Save</Button></div></Modal>;
}
