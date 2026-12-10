'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, date, inr, rate, useAction, useApi, useForm } from '@/lib/ui';
import { ClientForm } from '@/components/ClientForm';
import { ContractForm } from '@/components/ContractForm';

export default function ClientDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi(`/clients/${id}`);
  const [modal, setModal] = useState<null | 'edit' | 'contact' | 'contract' | { rate: number } | { contract: any }>(null);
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
          {data.selected.length > 0 && <Alert tone="info"><b>{data.selected.length}</b> candidate{data.selected.length > 1 ? 's' : ''} selected by {c.name} {data.selected.length > 1 ? 'are' : 'is'} waiting to be assigned to a contract ({[...new Set(data.selected.map((x: any) => x.full_name))].slice(0, 4).join(', ')}{data.selected.length > 4 ? '…' : ''}). Edit a contract, or add one, to assign them.</Alert>}
          {data.contracts.length ? data.contracts.map((ct: any) => (
            <div key={ct.id} style={{ marginBottom: 14 }}>
              <div className="spread"><b>{ct.name}</b><span className="row"><Badge tone="blue">{ct.billing_model}</Badge><Badge tone={ct.payout_policy === 'pay_when_paid' ? 'amber' : 'gray'}>{ct.payout_policy}</Badge><Button small onClick={() => setModal({ contract: ct })}>Edit</Button></span></div>
              <div className="small muted">PO {ct.po_number ?? '—'} · {date(ct.start_date)} – {date(ct.end_date)} · OT ×{ct.ot_multiplier}</div>
              <table className="t" style={{ marginTop: 6 }}><tbody>{ct.rate_cards.map((r: any) => (
                <tr key={r.id}><td>{r.role}</td><td className="small muted">{r.exp_band}</td><td className="n">{rate(r.bill_rate, r.unit)}</td></tr>
              ))}</tbody></table>
              {(() => { const people = data.placements.filter((p: any) => p.contract_id === ct.id);
                return <div className="small" style={{ marginTop: 6 }}><span className="muted">Contractors: </span>{people.length
                  ? people.map((p: any, i: number) => <span key={p.id}>{i > 0 && ', '}<Link href={`/talent/${p.person_id}`}>{p.full_name}</Link>{p.status !== 'active' && <span className="muted"> ({p.status})</span>}</span>)
                  : <span className="muted">none yet</span>} · <a href="#" onClick={(e) => { e.preventDefault(); setModal({ contract: ct }); }}>add or change</a></div>; })()}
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
      {modal === 'contract' && <ContractForm clientId={c.id} clientName={c.name} placements={data.placements} contacts={data.contacts} selected={data.selected} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'contract' in modal && <ContractForm clientId={c.id} clientName={c.name} contract={modal.contract} placements={data.placements} contacts={data.contacts} selected={data.selected} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'rate' in modal && <RateForm contractId={modal.rate} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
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


function RateForm({ contractId, onClose, onSaved }: any) {
  const f = useForm({ role: '', exp_band: '', bill_rate: '', unit: 'month' }); const a = useAction();
  return <Modal title="Rate card line" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Role"><input value={f.v.role} onChange={f.set('role')} /></Field>
    <Field label="Experience band"><input value={f.v.exp_band} onChange={f.set('exp_band')} placeholder="7-12 yrs" /></Field>
    <Field label="Bill rate (₹)"><input type="number" value={f.v.bill_rate} onChange={f.set('bill_rate')} /></Field>
    <Field label="Unit"><select value={f.v.unit} onChange={f.set('unit')}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.role || !f.v.bill_rate} onClick={() => a.run(async () => onSaved(await api('/rate-cards', { body: { ...f.v, contract_id: contractId, bill_rate: Number(f.v.bill_rate) } })))}>Save</Button></div></Modal>;
}
