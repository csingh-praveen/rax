'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Stat, date, inr, rate, useAction, useApi, useForm } from '@/lib/ui';
import { ClientForm } from '@/components/ClientForm';
import { ContractForm } from '@/components/ContractForm';
import { OfferLetterModal } from '@/components/OfferLetterModal';

export default function ClientDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi(`/clients/${id}`);
  const [modal, setModal] = useState<null | 'edit' | 'contact' | 'contract' | 'order' | { extend: any } | { docs: any } | { rate: number } | { rateEdit: any } | { contract: any }>(null);
  const [offerFor, setOfferFor] = useState<number[] | null>(null);
  const a = useAction();
  const role = getUser()?.role ?? '';
  const canRates = ['admin', 'account_manager', 'finance'].includes(role);
  const canOffer = ['admin', 'recruiter', 'account_manager', 'hr_ops'].includes(role);
  if (error) return <Page title="Client"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Client"><Loading /></Page>;
  const c = data.client;
  return (
    <Page title={c.name} subtitle={<span className="row" style={{ gap: 6, display: 'inline-flex' }}>{c.code && <Badge tone="blue">{c.code}</Badge>}<Badge tone={c.stage === 'active' ? 'green' : c.stage === 'dormant' ? 'gray' : 'amber'}>{STAGE[c.stage] ?? c.stage}</Badge>{c.legal_name && c.legal_name !== c.name && <span className="muted">{c.legal_name}</span>}</span>}
      actions={<><Button onClick={() => setModal('edit')}>Edit</Button><Link className="btn primary" href={`/requirements?new=1&client=${c.id}`}>New requirement</Link></>}>
      {!c.code && <Alert tone="warn">No client code yet: invoices use the company number format from Settings. <a href="#" onClick={(e) => { e.preventDefault(); setModal('edit'); }}>Add a client code (2 or more letters) and starting number</a> to number them like {suggestCode(c.name)}/26-27/1.</Alert>}
      <Alert>{a.error}</Alert>
      <ClientDetails c={c} d={data.details} onEdit={() => setModal('edit')} />
      <div className="grid g2">
        <Card title="Contacts & SPOCs" actions={<Button small onClick={() => setModal('contact')}>Add contact</Button>} pad={false}>
          {data.contacts.length ? <table className="t"><tbody>{data.contacts.map((ct: any) => (
            <tr key={ct.id}><td><b>{ct.name}</b><div className="small muted">{ct.email} {ct.phone && `· ${ct.phone}`}</div></td><td><Badge tone="blue">{ct.role}</Badge></td></tr>
          ))}</tbody></table> : <Empty>Add the hiring manager, timesheet approver and AP contact</Empty>}
        </Card>
        <Card title="Contracts & rate cards" actions={<span className="row" style={{ gap: 6 }}>{data.contracts.length > 1 && <Button small onClick={() => setModal('order')}>Change order</Button>}<Button small onClick={() => setModal('contract')}>Add contract</Button></span>}>
          {data.selected.length > 0 && <Alert tone="info"><b>{data.selected.length}</b> candidate{data.selected.length > 1 ? 's' : ''} selected by {c.name} {data.selected.length > 1 ? 'are' : 'is'} waiting to be assigned to a contract ({[...new Set(data.selected.map((x: any) => x.full_name))].slice(0, 4).join(', ')}{data.selected.length > 4 ? '…' : ''}). Edit a contract, or add one, to assign them.</Alert>}
          {data.contracts.length ? data.contracts.map((ct: any) => (
            <div key={ct.id} style={{ marginBottom: 14 }}>
              <div className="spread"><b>{data.contracts.length > 1 && <span className="muted">{data.contracts.indexOf(ct) + 1}. </span>}{ct.name}</b><span className="row"><Badge tone="blue">{ct.billing_model}</Badge><Badge tone={ct.payout_policy === 'pay_when_paid' ? 'amber' : 'gray'}>{ct.payout_policy}</Badge><Button small onClick={() => setModal({ contract: ct })}>Edit</Button></span></div>
              <div className="small muted">PO {ct.po_number ?? '—'} · {date(ct.start_date)} – {date(ct.end_date)} · OT ×{ct.ot_multiplier}
                {' · '}{ct.paid_leave_per_month != null ? <>{Number(ct.paid_leave_per_month)} paid leave/month{ct.leave_carry_forward ? `, accumulates${ct.leave_carry_max != null ? ` (max ${Number(ct.leave_carry_max)})` : ''}` : ', lapses monthly'}</> : 'no paid leave set'}</div>
              <div className="row" style={{ gap: 6, margin: '6px 0' }}>
                <Button small onClick={() => setModal({ extend: ct })}>Extend</Button>
                <Button small kind="ghost" onClick={() => setModal({ docs: ct })}>SoW &amp; documents ({ct.documents.length})</Button>
              </div>
              {ct.extensions.length > 0 && <div className="small muted">Extended {ct.extensions.map((e: any) => `${date(e.previous_end)} → ${date(e.new_end)}${e.po_number ? ` (PO ${e.po_number})` : ''}`).join('; ')}</div>}
              <table className="t" style={{ marginTop: 6 }}><tbody>{ct.rate_cards.map((r: any) => (
                <tr key={r.id}><td>{r.role}</td><td className="small muted">{r.exp_band}</td><td className="n">{rate(r.bill_rate, r.unit)}</td>
                  {canRates && <td className="n nowrap" style={{ width: 1 }}><button className="link small" onClick={() => setModal({ rateEdit: r })}>Edit</button>{' · '}
                    <button className="link small" style={{ color: 'var(--bad)' }} onClick={() => { if (confirm(`Delete the rate card line "${r.role}"? Contractors' own rates don't change.`)) a.run(async () => { await api(`/rate-cards/${r.id}`, { method: 'DELETE' }); reload(); }); }}>Delete</button></td>}</tr>
              ))}</tbody></table>
              {(() => { const people = data.placements.filter((p: any) => p.contract_id === ct.id);
                return <div className="small" style={{ marginTop: 6 }}><span className="muted">Contractors: </span>{people.length
                  ? people.map((p: any, i: number) => <span key={p.id}>{i > 0 && ', '}<Link href={`/talent/${p.person_id}`}>{p.full_name}</Link>{p.status !== 'active' && <span className="muted"> ({p.status})</span>}
                      {p.offer && !['declined', 'withdrawn'].includes(p.offer.status) ? <span className="muted" title={`Offer letter ${p.offer.ref_no} (${p.offer.status})`}> · offer {p.offer.ref_no.split('/').pop()}</span>
                        : canOffer ? <> · <button className="link small" onClick={() => setOfferFor([p.id])}>offer letter</button></> : null}</span>)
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
      {modal && typeof modal === 'object' && 'extend' in modal && <ExtendContract contract={modal.extend} placements={data.placements} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'docs' in modal && <ContractDocs contract={data.contracts.find((x: any) => x.id === modal.docs.id) ?? modal.docs} onChanged={reload} onClose={() => setModal(null)} />}
      {modal === 'order' && <ContractOrder clientId={c.id} contracts={data.contracts} placements={data.placements} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'contact' && <ContactForm clientId={c.id} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal === 'contract' && <ContractForm clientId={c.id} clientName={c.name} placements={data.placements} contacts={data.contacts} selected={data.selected} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'contract' in modal && <ContractForm clientId={c.id} clientName={c.name} contract={modal.contract} placements={data.placements} contacts={data.contacts} selected={data.selected} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'rate' in modal && <RateForm contractId={modal.rate} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && 'rateEdit' in modal && <RateForm line={modal.rateEdit} onClose={() => setModal(null)} onSaved={() => { setModal(null); reload(); }} />}
      {offerFor && <OfferLetterModal placementIds={offerFor} onClose={() => setOfferFor(null)} onDone={reload} />}
    </Page>
  );
}

const STAGE: Record<string, string> = { lead: 'Lead', qualified: 'Qualified', msa_signed: 'MSA signed', active: 'Active', dormant: 'Dormant' };
const SUPPLY: Record<string, string> = { B2B: 'Registered business in India (B2B)', SEZWP: 'SEZ unit, with IGST', SEZWOP: 'SEZ unit, without IGST (LUT)', EXPWP: 'Export, with IGST', EXPWOP: 'Export, without IGST (LUT)', DEXP: 'Deemed export' };
const GROUPING: Record<string, string> = { per_contractor: 'One invoice per contractor', per_po: 'One invoice per PO, all contractors' };

/** Everything recorded about the client, readable without opening Edit; anything missing links to Edit. */
function ClientDetails({ c, d, onEdit }: { c: any; d: any; onEdit: () => void }) {
  const missing = (what: string) => <a href="#" className="small" onClick={(e) => { e.preventDefault(); onEdit(); }}>Add {what}</a>;
  const s = d?.stats ?? {};
  return <>
    <div className="grid g4" style={{ marginBottom: 16 }}>
      <Stat label="Open requirements" value={s.open_requirements ?? 0} href={`/requirements?client=${c.id}`} />
      <Stat label="Contractors" value={s.active_contractors ?? 0} hint={s.upcoming_contractors ? `+${s.upcoming_contractors} starting soon` : 'active now'} href="/contractors" />
      <Stat label={`Billed in FY ${d?.fy ?? ''}`} value={inr(s.billed_this_fy ?? 0)} hint={s.last_invoice ? `last: ${s.last_invoice.number}, ${date(s.last_invoice.date)}` : 'no invoices yet'} href="/invoices" />
      <Stat label="Outstanding" value={inr(s.outstanding ?? 0)} tone={s.outstanding > 0 ? 'warn' : undefined} hint={`${c.payment_terms_days}-day payment terms`} href="/invoices" />
    </div>
    <Card title="Client details" actions={<Button small onClick={onEdit}>Edit details</Button>}>
      <div className="details-cols">
        <section><h4>Company</h4><dl className="kv">
          <dt>Client name</dt><dd>{c.name}</dd>
          <dt>Legal entity</dt><dd>{c.legal_name || missing('legal name')}</dd>
          <dt>Client code</dt><dd>{c.code ? <span className="mono">{c.code}</span> : missing('a client code')}</dd>
          <dt>Stage</dt><dd>{STAGE[c.stage] ?? c.stage}</dd>
          <dt>Account manager</dt><dd>{d?.account_manager ? <>{d.account_manager.name}<div className="small muted">{d.account_manager.email}</div></> : missing('an account manager')}</dd>
          {c.notes && <><dt>Notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{c.notes}</dd></>}
        </dl></section>
        <section><h4>Tax &amp; billing address</h4><dl className="kv">
          <dt>GSTIN</dt><dd>{c.gstin ? <span className="mono">{c.gstin}</span> : missing('the GSTIN')}</dd>
          <dt>State</dt><dd>{d?.state ? <>{d.state} <span className="muted small">({String(c.state_code).padStart(2, '0')})</span></> : c.state_code ?? '—'}</dd>
          <dt>PAN</dt><dd>{c.pan ? <span className="mono">{c.pan}</span> : missing('the PAN')}</dd>
          <dt>GST supply type</dt><dd>{SUPPLY[c.gst_supply_type ?? 'B2B'] ?? c.gst_supply_type}</dd>
          <dt>Billing address</dt><dd>{c.billing_address ? <span style={{ whiteSpace: 'pre-wrap' }}>{c.billing_address}</span> : missing('the billing address')}
            {(c.billing_city || c.billing_pincode) && <div>{[c.billing_city, c.billing_pincode].filter(Boolean).join(' – ')}</div>}
            {c.billing_address && (!c.billing_city || !c.billing_pincode) && <div>{missing(!c.billing_city ? 'the city' : 'the PIN code')} <span className="small muted">(needed for e-invoices)</span></div>}</dd>
        </dl></section>
        <section><h4>Invoicing &amp; numbering</h4><dl className="kv">
          <dt>Payment terms</dt><dd>{c.payment_terms_days} days</dd>
          <dt>Invoices</dt><dd>{GROUPING[c.invoice_grouping] ?? 'Company default (Settings)'}</dd>
          <dt>Invoice template</dt><dd>{d?.invoice_template ? <>{d.invoice_template.name}{d.invoice_template.master && <span className="muted small"> (master)</span>}</> : 'Master template'}</dd>
          <dt>Next invoice no.</dt><dd>{d?.next_invoice_number ? <span className="mono">{d.next_invoice_number}</span> : '—'}{c.invoice_start_seq ? <div className="small muted">starting number {c.invoice_start_seq} ({c.invoice_start_fy ? `FY ${c.invoice_start_fy}` : 'this FY'})</div> : null}</dd>
          <dt>Next offer letter</dt><dd>{d?.next_offer_ref ? <span className="mono">{d.next_offer_ref}</span> : c.code ? '—' : missing('a client code')}{c.offer_start_seq ? <div className="small muted">starting number {c.offer_start_seq} ({c.offer_start_fy ? `FY ${c.offer_start_fy}` : 'this FY'})</div> : null}</dd>
          <dt>Currency</dt><dd>{c.currency ?? 'INR'}</dd>
          <dt>Client since</dt><dd>{date(c.created_at)}</dd>
        </dl></section>
      </div>
    </Card>
    <div style={{ height: 16 }} />
  </>;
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


function RateForm({ contractId, line, onClose, onSaved }: any) {
  const f = useForm(line ? { role: line.role, exp_band: line.exp_band ?? '', bill_rate: String(Number(line.bill_rate)), unit: line.unit ?? 'month' } : { role: '', exp_band: '', bill_rate: '', unit: 'month' }); const a = useAction();
  return <Modal title={line ? 'Edit rate card line' : 'Rate card line'} onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Role"><input value={f.v.role} onChange={f.set('role')} /></Field>
    <Field label="Experience band"><input value={f.v.exp_band} onChange={f.set('exp_band')} placeholder="7-12 yrs" /></Field>
    <Field label="Bill rate (₹)"><input type="number" value={f.v.bill_rate} onChange={f.set('bill_rate')} /></Field>
    <Field label="Unit"><select value={f.v.unit} onChange={f.set('unit')}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.role || !f.v.bill_rate} onClick={() => a.run(async () => onSaved(line ? await api(`/rate-cards/${line.id}`, { method: 'PATCH', body: { ...f.v, bill_rate: Number(f.v.bill_rate) } })
      : await api('/rate-cards', { body: { ...f.v, contract_id: contractId, bill_rate: Number(f.v.bill_rate) } })))}>Save</Button></div>
    {line && <p className="small muted" style={{ margin: '0 0 4px' }}>The rate card is the client's price list. Changing it doesn't change the rates of contractors already on the contract; edit those on the contract.</p>}</Modal>;
}

const suggestCode = (name: string) => (name.replace(/[^a-z ]/gi, '').split(/\s+/).filter(Boolean).map((w) => w[0]).join('') + name.replace(/[^a-z]/gi, '')).slice(0, 3).toUpperCase() || 'ABC';

/** Order of the client's contracts: invoices are created and numbered in this order, and contracts are listed in it. */
function ContractOrder({ clientId, contracts, placements, onClose, onSaved }: any) {
  const [list, setList] = useState<any[]>(contracts);
  const a = useAction();
  const move = (i: number, d: number) => setList((l) => { const n = [...l]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n; });
  const [drag, setDrag] = useState<number | null>(null);
  return (
    <Modal title="Order of contracts" onClose={onClose}>
      <Alert>{a.error}</Alert>
      <p className="small muted" style={{ marginTop: 0 }}>Invoices for this client are created in this order, so the first contract gets the first invoice number of the month. Drag a contract, or use the arrows.</p>
      <div>{list.map((ct, i) => {
        const people = placements.filter((p: any) => p.contract_id === ct.id).map((p: any) => p.full_name);
        return (
          <div key={ct.id} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => { e.preventDefault(); if (drag !== null && drag !== i) { move(drag, i - drag); setDrag(i); } }} onDragEnd={() => setDrag(null)}
            className="spread" style={{ padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, marginBottom: 6, background: drag === i ? 'var(--accent-soft)' : '#fff', cursor: 'grab' }}>
            <span><span className="muted">⋮⋮ {i + 1}.</span> <b>{ct.name}</b><div className="small muted">PO {ct.po_number ?? '—'}{people.length ? ` · ${people.slice(0, 3).join(', ')}${people.length > 3 ? ` +${people.length - 3}` : ''}` : ''}</div></span>
            <span className="row" style={{ gap: 4 }}><Button small kind="ghost" disabled={i === 0} onClick={() => move(i, -1)} title="Move up">↑</Button><Button small kind="ghost" disabled={i === list.length - 1} onClick={() => move(i, 1)} title="Move down">↓</Button></span>
          </div>
        );
      })}</div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/clients/${clientId}/contract-order`, { method: 'PUT', body: { ids: list.map((c) => c.id) } }); onSaved(); })}>Save order</Button></div>
    </Modal>
  );
}

/** Extend a contract: new end date, optionally a new PO and the SoW; contractors ending with the contract move with it. */
function ExtendContract({ contract, placements, onClose, onSaved }: any) {
  const cur = contract.end_date ? String(contract.end_date).slice(0, 10) : '';
  const plus = (d: string, m: number) => { const x = new Date((d || new Date().toISOString().slice(0, 10)) + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + m); return x.toISOString().slice(0, 10); };
  const [end, setEnd] = useState(cur ? plus(cur, 6) : '');
  const [po, setPo] = useState('');
  const [note, setNote] = useState('');
  const [withPeople, setWithPeople] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const a = useAction();
  const ending = placements.filter((p: any) => p.contract_id === contract.id && cur && String(p.end_date ?? '').slice(0, 10) === cur);
  const save = () => a.run(async () => {
    const ext = await api(`/contracts/${contract.id}/extend`, { body: { new_end: end, po_number: po || null, note: note || null, extend_contractors: withPeople } });
    if (file) {
      const fd = new FormData(); fd.append('kind', 'sow'); fd.append('title', `SoW ${date(cur || contract.start_date)} – ${date(end)}`); fd.append('extension_id', String(ext.id));
      if (cur) fd.append('valid_from', plus(cur, 0)); fd.append('valid_to', end); fd.append('file', file, file.name);
      await api(`/contracts/${contract.id}/documents`, { form: fd });
    }
    onSaved();
  });
  return (
    <Modal title={`Extend ${contract.name}`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      <p className="small" style={{ marginTop: 0 }}>Now ends <b>{cur ? date(cur) : 'not set'}</b>{contract.po_number ? <> · PO {contract.po_number}</> : null}. The previous end date and PO are kept in the contract&apos;s history.</p>
      <div className="form">
        <Field label="New end date"><input type="date" value={end} min={cur || undefined} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="New PO number (optional)" hint="Leave empty to keep the current PO"><input value={po} onChange={(e) => setPo(e.target.value)} /></Field>
        <Field label="Note" span={2}><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. renewed for H1 2027, same rates" /></Field>
        <Field label="SoW for the extension (optional)" span={2} hint="PDF, Word or a scan; you can add more documents later"><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
      </div>
      {cur && <label className="check-line" style={{ marginTop: 10 }}><input type="checkbox" checked={withPeople} onChange={(e) => setWithPeople(e.target.checked)} />
        <span>Also extend the {ending.length} contractor{ending.length === 1 ? '' : 's'} whose assignment ends with the contract{ending.length ? ` (${ending.map((p: any) => p.full_name).join(', ')})` : ''}</span></label>}
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!end || (!!cur && end <= cur)} onClick={save}>Extend to {end ? date(end) : '…'}</Button></div>
    </Modal>
  );
}

const KIND_LABEL: Record<string, string> = { sow: 'SoW', msa: 'MSA', po: 'PO', amendment: 'Amendment', other: 'Other' };
/** SoWs and other documents kept with a contract. */
function ContractDocs({ contract, onChanged, onClose }: any) {
  const [kind, setKind] = useState('sow');
  const [title, setTitle] = useState('');
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const a = useAction();
  const upload = () => a.run(async () => {
    const fd = new FormData(); fd.append('kind', kind); if (title) fd.append('title', title); if (from) fd.append('valid_from', from); if (to) fd.append('valid_to', to); fd.append('file', file!, file!.name);
    await api(`/contracts/${contract.id}/documents`, { form: fd }); setFile(null); setTitle(''); onChanged();
  });
  return (
    <Modal title={`${contract.name}: SoW & documents`} onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      {contract.documents.length ? <table className="t"><thead><tr><th>Document</th><th>Type</th><th>Valid</th><th>Added</th><th></th></tr></thead><tbody>
        {contract.documents.map((d: any) => <tr key={d.id}>
          <td><a href={fileUrl(`/contracts/${contract.id}/documents/${d.id}/file`)} target="_blank" rel="noreferrer"><b>{d.title || d.filename}</b></a>{d.title && <div className="small muted">{d.filename}</div>}</td>
          <td><Badge tone="blue">{KIND_LABEL[d.kind] ?? d.kind}</Badge>{d.extension_id && <div className="small muted">with an extension</div>}</td>
          <td className="small">{d.valid_from || d.valid_to ? `${date(d.valid_from)} – ${date(d.valid_to)}` : '—'}</td>
          <td className="small">{date(d.created_at)}</td>
          <td style={{ whiteSpace: 'nowrap' }}><a className="btn small" href={fileUrl(`/contracts/${contract.id}/documents/${d.id}/file?download=1`)}>Download</a> <Button small kind="ghost" onClick={() => confirm(`Delete ${d.title || d.filename}?`) && a.run(async () => { await api(`/contracts/${contract.id}/documents/${d.id}`, { method: 'DELETE' }); onChanged(); })}>Delete</Button></td>
        </tr>)}</tbody></table> : <Empty>No documents yet. Add the SoW below.</Empty>}
      <div className="card" style={{ marginTop: 14, boxShadow: 'none' }}><div className="card-body">
        <b className="small">Add a document</b>
        <div className="form" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', marginTop: 8 }}>
          <Field label="Type"><select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Title (optional)"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. SoW Jan–Jun 2027" /></Field>
          <Field label="Valid from"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Valid to"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="File" span={3}><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <div style={{ alignSelf: 'end' }}><Button kind="primary" busy={a.busy} disabled={!file} onClick={upload}>Upload</Button></div>
        </div>
      </div></div>
      <div className="modal-foot"><Button onClick={onClose}>Done</Button></div>
    </Modal>
  );
}
