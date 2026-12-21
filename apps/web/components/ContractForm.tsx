'use client';
import { KycDocuments } from './KycDocuments';
import { OfferLetterModal, OfferDownloads } from './OfferLetterModal';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { getUser } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, inr, rate, useAction, useForm } from '@/lib/ui';

/** Type a name, pick a person. Shows where they are already working so nobody is double-booked by accident. */
export function PersonPicker({ onPick, exclude = [], placeholder = 'Type a name, email or phone…' }: { onPick: (p: any) => void; exclude?: number[]; placeholder?: string }) {
  const [text, setText] = useState('');
  const [hits, setHits] = useState<any[] | null>(null);
  const [active, setActive] = useState(0);
  const timer = useRef<any>(null);
  useEffect(() => {
    clearTimeout(timer.current);
    if (text.trim().length < 2) { setHits(null); return; }
    timer.current = setTimeout(async () => {
      try { setHits(((await api(`/persons/lookup?q=${encodeURIComponent(text.trim())}`)) as any[]).filter((p) => !exclude.includes(p.id))); setActive(0); } catch { setHits([]); }
    }, 250);
    return () => clearTimeout(timer.current);
  }, [text]); // eslint-disable-line
  const pick = (p: any) => { onPick(p); setText(''); setHits(null); };
  return (
    <div className="picker">
      <input value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} aria-label="Find a contractor by name"
        onKeyDown={(e) => {
          if (!hits?.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter') { e.preventDefault(); pick(hits[active]); }
          if (e.key === 'Escape') setHits(null);
        }} />
      {hits && <div className="picker-menu" role="listbox">
        {!hits.length ? <div className="picker-empty small muted">No one by that name. Add them to the contractor database first.</div>
          : hits.map((p, i) => (
            <button type="button" key={p.id} role="option" aria-selected={i === active} className={`picker-item${i === active ? ' on' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => pick(p)}>
              <b>{p.full_name}</b> <span className="small muted">{[p.current_designation, p.current_org, p.city].filter(Boolean).join(' · ')}</span>
              <div className="small muted">{[p.email, p.phone].filter(Boolean).join(' · ')}{p.placements?.length ? <> · <span style={{ color: 'var(--warn)' }}>on assignment at {p.placements.map((x: any) => x.client).join(', ')}</span></> : ''}</div>
            </button>))}
      </div>}
    </div>
  );
}

type Row = { key: number; person: any; role_title: string; start_date: string; client_employee_ref?: string; leave_opening_balance?: string; leave_opening_month?: string; end_date: string; bill_rate: string; pay_rate: string; rate_unit: string; approver_contact_id: string; submission_id?: number; requirement?: string; margin_approved?: boolean };

const today = () => new Date().toISOString().slice(0, 10);
const addMonths = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + n); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };
const HOURS = 168;

/** A row pre-filled from a selected candidate: requirement role and bill rate, the pay offered, their start date. */
function rowFromPool(item: any, key: number, contractStart: string, approver: string): Row {
  const unit = item.rate_unit === 'hour' ? 'hour' : 'month';
  let pay = item.offered_pay != null ? Number(item.offered_pay) : null;
  if (pay != null && item.pay_unit && item.pay_unit !== unit) pay = unit === 'month' ? Math.round(pay * HOURS) : Math.round((pay / HOURS) * 100) / 100;
  const avail = item.available_from && String(item.available_from).slice(0, 10);
  const start = [avail, item.requirement_start && String(item.requirement_start).slice(0, 10), contractStart].find((d) => d && d >= today()) ?? today();
  return {
    key, submission_id: item.submission_id, requirement: item.requirement, margin_approved: item.margin_approved,
    person: { id: item.person_id, full_name: item.full_name, email: item.email, current_designation: item.current_designation },
    role_title: item.requirement ?? '', start_date: start, end_date: item.duration_months ? addMonths(start, Number(item.duration_months)) : '',
    bill_rate: item.bill_rate != null ? String(item.bill_rate) : '', pay_rate: pay != null ? String(pay) : '', rate_unit: unit, approver_contact_id: approver,
  };
}

/** Create or edit a contract, and put contractors on it in the same step: from the client's selected pool or the whole database. */
export function ContractForm({ clientId, clientName, contract, defaults, placements = [], contacts = [], selected = [], preselect = [], onClose, onSaved }: {
  clientId: number; clientName?: string; contract?: any; defaults?: any; placements?: any[]; contacts?: any[]; selected?: any[]; preselect?: number[]; onClose: () => void; onSaved: (c: any) => void;
}) {
  const canKyc = ['admin', 'hr_ops', 'account_manager', 'finance'].includes(getUser()?.role ?? '');
  const [kycFor, setKycFor] = useState<{ id: number; name: string } | null>(null);
  const f = useForm<any>({ name: '', billing_model: 'monthly', po_number: '', ot_multiplier: '1.5', start_date: '', end_date: '', msa_expiry: '', payout_policy: 'fixed_date', paid_leave_per_month: '', leave_carry_forward: true, leave_carry_max: '', ...(contract ?? defaults ?? {}) });
  const [edits, setEdits] = useState<Record<number, any>>({});
  const setEdit = (id: number, patch: any) => setEdits((e) => ({ ...e, [id]: { ...(e[id] ?? {}), ...patch } }));
  const num = (v: any) => (v === '' || v == null ? '' : String(Number(v)));
  const thisMonth = () => new Date().toISOString().slice(0, 7);
  /** The earliest sensible month for new rates: not before today, the start, or the last change on record. */
  const defaultFrom = (p: any) => [thisMonth(), p.start_date ? String(p.start_date).slice(0, 7) : '', p.last_rate_change ?? ''].sort().pop()!;
  const ratesChanged = (p: any) => { const e = edits[p.id] ?? {}; return ['bill_rate', 'pay_rate', 'rate_unit'].some((k) => k in e && String(Number(e[k])) !== String(Number(p[k]))); };
  const canOffer = ['admin', 'recruiter', 'account_manager', 'hr_ops'].includes(getUser()?.role ?? '');
  const [offerFor, setOfferFor] = useState<number[] | null>(null);
  const [after, setAfter] = useState<{ res: any; ids: number[]; notes: string[] } | null>(null);
  const a = useAction();
  const approverDefault = String(contacts.find((c) => c.role === 'approver')?.id ?? '');
  const [rows, setRows] = useState<Row[]>(() => selected.filter((x) => preselect.includes(x.submission_id)).map((x, i) => rowFromPool(x, 1000 + i, f.v.start_date ?? '', approverDefault)));
  const [unlink, setUnlink] = useState<number[]>([]);
  const [link, setLink] = useState<number[]>([]);
  const keyRef = useRef(1);
  const unit = f.v.billing_model === 'hourly' ? 'hour' : 'month';
  const onThis = placements.filter((p) => contract && p.contract_id === contract.id);
  const others = placements.filter((p) => p.status !== 'ended' && (!contract || p.contract_id !== contract.id));
  const approver = String(contacts.find((c) => c.role === 'approver')?.id ?? '');
  const rateCards: any[] = contract?.rate_cards ?? [];
  const excludeIds = [...rows.map((r) => r.person.id), ...onThis.filter((p) => !unlink.includes(p.id)).map((p) => p.person_id)];
  const pool = selected.filter((x) => !rows.some((r) => r.submission_id === x.submission_id) && !excludeIds.includes(x.person_id));
  const addFromPool = (items: any[]) => setRows((rs) => [...rs, ...items.map((x) => rowFromPool(x, keyRef.current++, f.v.start_date ?? '', approver))]);
  const addPerson = (p: any) => setRows((rs) => [...rs, { key: keyRef.current++, person: p, role_title: '', start_date: f.v.start_date || new Date().toISOString().slice(0, 10), end_date: f.v.end_date || '', bill_rate: '', pay_rate: '', rate_unit: unit, approver_contact_id: approver }]);
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const margin = (r: Row) => (Number(r.bill_rate) > 0 && Number(r.pay_rate) > 0 ? Math.round(((Number(r.bill_rate) - Number(r.pay_rate)) / Number(r.bill_rate)) * 1000) / 10 : null);
  const save = () => a.run(async () => {
    const num = (v: any) => (v === '' || v == null ? null : Number(v));
    const body = { ...f.v, ot_multiplier: Number(f.v.ot_multiplier), client_id: clientId, rate_cards: undefined, id: undefined, created_at: undefined, extensions: undefined, documents: undefined, sort_order: undefined,
      paid_leave_per_month: num(f.v.paid_leave_per_month), leave_carry_max: num(f.v.leave_carry_max), leave_carry_forward: f.v.leave_carry_forward !== false && f.v.leave_carry_forward !== 'false',
      contractors: { add: rows.map(({ key, person, requirement, margin_approved, ...r }) => ({ ...r, person_id: person.id, bill_rate: Number(r.bill_rate), pay_rate: Number(r.pay_rate) })), link, unlink,
        update: Object.entries(edits).map(([id, e]) => {
          const pl = placements.find((x: any) => x.id === Number(id));
          const out: any = { id: Number(id), ...e };
          for (const k of ['bill_rate', 'pay_rate']) if (k in out) out[k] = Number(out[k]);
          if (pl && ratesChanged(pl)) out.rates_from = out.rates_from ?? defaultFrom(pl); else { delete out.rates_from; for (const k of ['bill_rate', 'pay_rate', 'rate_unit']) delete out[k]; }
          return out;
        }) } };
    const res = contract ? await api(`/contracts/${contract.id}`, { method: 'PATCH', body }) : await api('/contracts', { body });
    const ids: number[] = res?.contractors?.added_ids ?? [];
    const notes: string[] = res?.rate_notes ?? [];
    if ((ids.length && canOffer) || notes.length) setAfter({ res, ids: canOffer ? ids : [], notes }); else onSaved(res);
  });
  const count = onThis.length - unlink.length + link.length + rows.length;
  return (
    <Modal title={contract ? `Edit ${contract.name}` : 'Add contract'} onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      <div className="form">
        <Field label="Name" span={2}><input value={f.v.name} onChange={f.set('name')} placeholder="e.g. MSA 2027 – monthly billing" /></Field>
        <Field label="Billing model"><select value={f.v.billing_model} onChange={f.set('billing_model')}><option value="monthly">Monthly (prorated by days)</option><option value="hourly">Hourly (timesheet hours)</option></select></Field>
        <Field label="PO number"><input value={f.v.po_number ?? ''} onChange={f.set('po_number')} /></Field>
        <Field label="Start"><input type="date" value={f.v.start_date ?? ''} onChange={f.set('start_date')} /></Field>
        <Field label="End"><input type="date" value={f.v.end_date ?? ''} onChange={f.set('end_date')} /></Field>
        <Field label="Overtime multiplier"><input type="number" step="0.1" value={f.v.ot_multiplier} onChange={f.set('ot_multiplier')} /></Field>
        <Field label="Contractor payout policy"><select value={f.v.payout_policy} onChange={f.set('payout_policy')}><option value="fixed_date">Fixed date</option><option value="pay_when_paid">Pay when client pays</option></select></Field>
        <Field label="MSA expiry"><input type="date" value={f.v.msa_expiry ?? ''} onChange={f.set('msa_expiry')} /></Field>
        <Field label="Paid leave per month" hint="Days each contractor may take as paid leave. Leave empty if the contract has no paid leave."><input type="number" min={0} max={31} step="0.5" value={f.v.paid_leave_per_month ?? ''} onChange={f.set('paid_leave_per_month')} placeholder="e.g. 1" /></Field>
        <Field label="Unused paid leave" hint="Accumulated leave pays for leave in later months">
          <select value={String(f.v.leave_carry_forward !== false && f.v.leave_carry_forward !== 'false')} onChange={(e) => f.patch({ leave_carry_forward: e.target.value === 'true' })} disabled={f.v.paid_leave_per_month === '' || f.v.paid_leave_per_month == null}>
            <option value="true">Accumulates month to month</option><option value="false">Lapses at month end</option></select></Field>
        {(f.v.leave_carry_forward !== false && f.v.leave_carry_forward !== 'false') && f.v.paid_leave_per_month !== '' && f.v.paid_leave_per_month != null &&
          <Field label="Maximum accumulated (optional)" hint="Leave above this is not carried forward"><input type="number" min={0} step="0.5" value={f.v.leave_carry_max ?? ''} onChange={f.set('leave_carry_max')} placeholder="no limit" /></Field>}
      </div>

      <div className="contract-people">
        <div className="spread" style={{ marginBottom: 8 }}><b>Contractors on this contract{count ? ` (${count})` : ''}</b><span className="small muted">Saved with the contract. Their timesheets and invoices use this contract&apos;s PO and overtime rate.</span></div>

        {onThis.map((p) => {
          const off = unlink.includes(p.id);
          const e = edits[p.id] ?? {};
          const v = (k: string) => (k in e ? e[k] : k === 'leave_opening_month' ? (p[k] ? String(p[k]).slice(0, 7) : '') : p[k] ?? '');
          return <div key={p.id} className={`cp-row${off ? ' off' : ''}`} style={{ flexWrap: 'wrap' }}>
            <div className="spread" style={{ width: '100%' }}><div><Link href={`/talent/${p.person_id}`} target="_blank"><b>{p.full_name}</b></Link> <span className="small muted">{p.role_title} · {rate(p.bill_rate, p.rate_unit)}{p.end_date ? ` · until ${p.end_date}` : ''}</span> <Badge>{p.status}</Badge></div>
              <span className="row" style={{ gap: 4 }}>{canKyc && <Button small kind="ghost" title="Aadhaar, PAN, address proof, certificates" onClick={() => setKycFor({ id: p.person_id, name: p.full_name })}>ID documents</Button>}
              <Button small kind="ghost" onClick={() => setUnlink((u) => (off ? u.filter((x) => x !== p.id) : [...u, p.id]))}>{off ? 'Keep' : 'Take off this contract'}</Button></span></div>
            {!off && <div className="form" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', width: '100%', marginTop: 6 }}>
              <Field label="Date of joining"><input type="date" value={v('start_date')} onChange={(ev) => setEdit(p.id, { start_date: ev.target.value })} /></Field>
              <Field label="Client's employee ID"><input value={v('client_employee_ref')} onChange={(ev) => setEdit(p.id, { client_employee_ref: ev.target.value })} placeholder="if the client gave one" /></Field>
              <Field label="Accumulated paid leave" hint="Balance brought in from before RAX"><input type="number" min={0} step="0.5" value={v('leave_opening_balance')} onChange={(ev) => setEdit(p.id, { leave_opening_balance: ev.target.value })} placeholder="e.g. 4" /></Field>
              <Field label="…available from month"><input type="month" value={v('leave_opening_month')} onChange={(ev) => setEdit(p.id, { leave_opening_month: ev.target.value })} /></Field>
              <Field label="Role"><input value={v('role_title')} onChange={(ev) => setEdit(p.id, { role_title: ev.target.value })} /></Field>
              <Field label={`Bill rate (₹/${v('rate_unit') === 'hour' ? 'hour' : 'month'})`}><input type="number" min={0} value={num(v('bill_rate'))} onChange={(ev) => setEdit(p.id, { bill_rate: ev.target.value })} /></Field>
              <Field label={`Pay rate (₹/${v('rate_unit') === 'hour' ? 'hour' : 'month'})`} hint={(() => { const m = Number(v('bill_rate')) > 0 ? Math.round(((Number(v('bill_rate')) - Number(v('pay_rate'))) / Number(v('bill_rate'))) * 1000) / 10 : null; return m === null ? undefined : `Margin ${m}%`; })()}><input type="number" min={0} value={num(v('pay_rate'))} onChange={(ev) => setEdit(p.id, { pay_rate: ev.target.value })} /></Field>
              <Field label="Ends on" hint="Empty: runs with the contract"><input type="date" value={v('end_date') ? String(v('end_date')).slice(0, 10) : ''} onChange={(ev) => setEdit(p.id, { end_date: ev.target.value })} /></Field>
              {ratesChanged(p) && <Field label="New rates apply from" span={2} hint="Months before keep the old rates; invoices already issued never change">
                <input type="month" min={p.last_rate_change ?? undefined} value={e.rates_from ?? defaultFrom(p)} onChange={(ev) => setEdit(p.id, { rates_from: ev.target.value })} /></Field>}
            </div>}
            {!off && <div className="row small" style={{ gap: 8, marginTop: 6 }}>
              {p.offer ? <><span className="muted">Offer letter</span> <span className="mono">{p.offer.ref_no}</span> <Badge tone={p.offer.status === 'accepted' ? 'green' : p.offer.status === 'issued' ? 'blue' : 'gray'}>{p.offer.status}</Badge> <OfferDownloads id={p.offer.id} /></> : <span className="muted">No offer letter yet</span>}
              {canOffer && (!p.offer || ['declined', 'withdrawn'].includes(p.offer.status)) && <Button small kind="ghost" onClick={() => setOfferFor([p.id])}>Issue offer letter</Button>}
              {p.rate_changes > 0 && <span className="muted">· {p.rate_changes} rate change{p.rate_changes > 1 ? 's' : ''} on record</span>}
            </div>}
          </div>;
        })}
        {link.map((id) => { const p = placements.find((x) => x.id === id)!; return <div key={id} className="cp-row new">
          <div><b>{p.full_name}</b> <span className="small muted">{p.role_title} · {rate(p.bill_rate, p.rate_unit)} · already working here</span> <Badge tone="blue">moving onto this contract</Badge></div>
          <Button small kind="ghost" onClick={() => setLink((l) => l.filter((x) => x !== id))}>Undo</Button></div>; })}

        {rows.map((r) => {
          const m = margin(r);
          return <div key={r.key} className="cp-new">
            <div className="spread"><div><b>{r.person.full_name}</b> {r.submission_id && <Badge tone="green">{`selected for ${r.requirement}`}</Badge>} <span className="small muted">{[r.person.current_designation, r.person.email].filter(Boolean).join(' · ')}</span>
              {r.person.placements?.length > 0 && <div className="small" style={{ color: 'var(--warn)' }}>Already on assignment at {r.person.placements.map((x: any) => `${x.client} (${x.role_title})`).join(', ')}</div>}</div>
              <span className="row" style={{ gap: 4 }}>{canKyc && <Button small kind="ghost" title="Aadhaar, PAN, address proof, certificates" onClick={() => setKycFor({ id: r.person.id, name: r.person.full_name })}>ID documents</Button>}
              <Button small kind="ghost" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</Button></span></div>
            <div className="form" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', marginTop: 8 }}>
              <Field label="Role title" span={rateCards.length ? 2 : 2}><input value={r.role_title} onChange={(e) => setRow(r.key, { role_title: e.target.value })} placeholder="e.g. Oracle Fusion SCM Lead" /></Field>
              {rateCards.length > 0 && <Field label="From the rate card" span={2}><select value="" onChange={(e) => { const rc = rateCards.find((x) => String(x.id) === e.target.value); if (rc) setRow(r.key, { role_title: r.role_title || rc.role, bill_rate: String(rc.bill_rate), rate_unit: rc.unit === 'hour' ? 'hour' : 'month' }); }}>
                <option value="">Pick a role to fill the bill rate…</option>{rateCards.map((rc) => <option key={rc.id} value={rc.id}>{rc.role}{rc.exp_band ? ` (${rc.exp_band})` : ''} · {rate(rc.bill_rate, rc.unit)}</option>)}</select></Field>}
              <Field label="Date of joining"><input type="date" value={r.start_date} onChange={(e) => setRow(r.key, { start_date: e.target.value })} /></Field>
              <Field label="End date"><input type="date" value={r.end_date} onChange={(e) => setRow(r.key, { end_date: e.target.value })} /></Field>
              <Field label="Timesheet approver"><select value={r.approver_contact_id} onChange={(e) => setRow(r.key, { approver_contact_id: e.target.value })}><option value="">—</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.role})</option>)}</select></Field>
              <Field label="Rate unit"><select value={r.rate_unit} onChange={(e) => setRow(r.key, { rate_unit: e.target.value })}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
              <Field label="Bill rate (₹)"><input type="number" value={r.bill_rate} onChange={(e) => setRow(r.key, { bill_rate: e.target.value })} /></Field>
              <Field label="Client's employee ID"><input value={r.client_employee_ref ?? ''} onChange={(e) => setRow(r.key, { client_employee_ref: e.target.value })} placeholder="if the client gave one" /></Field>
              <Field label="Accumulated paid leave" hint="Only for someone already working here before RAX"><input type="number" min={0} step="0.5" value={r.leave_opening_balance ?? ''} onChange={(e) => setRow(r.key, { leave_opening_balance: e.target.value })} placeholder="0" /></Field>
              <Field label="…available from month"><input type="month" value={r.leave_opening_month ?? ''} onChange={(e) => setRow(r.key, { leave_opening_month: e.target.value })} /></Field>
              <Field label="Pay rate (₹)" hint={m != null ? <span style={{ color: m < 15 ? 'var(--bad)' : undefined }}>Margin {m}% · {inr(Number(r.bill_rate) - Number(r.pay_rate))}/{r.rate_unit === 'hour' ? 'hr' : 'mo'}</span> : undefined}><input type="number" value={r.pay_rate} onChange={(e) => setRow(r.key, { pay_rate: e.target.value })} /></Field>
            </div>
          </div>;
        })}

        {pool.length > 0 && <div className="cp-pool">
          <div className="spread"><span className="small"><b>Selected by {clientName ?? 'this client'}</b> · not assigned yet</span>{pool.length > 1 && <Button small onClick={() => addFromPool(pool)}>Add all {pool.length}</Button>}</div>
          {pool.map((x) => <div key={x.submission_id} className="cp-pool-item">
            <div><b>{x.full_name}</b> <span className="small muted">{x.requirement} · {rate(x.bill_rate, x.rate_unit)}{x.offered_pay ? ` · offer ${rate(x.offered_pay, x.pay_unit ?? x.rate_unit)}` : ''}{x.margin_pct != null ? ` · ${x.margin_pct}%` : ''}</span> <Badge tone={x.stage === 'offered' ? 'blue' : 'green'}>{x.stage}</Badge></div>
            <Button small onClick={() => addFromPool([x])}>Add</Button></div>)}
        </div>}
        <div className="form" style={{ marginTop: 10 }}>
          <Field label={pool.length ? 'Or add anyone from the contractor database' : 'Add a contractor'} hint="For people the client chose outside a requirement: search by name"><PersonPicker onPick={addPerson} exclude={excludeIds} /></Field>
          {others.filter((p) => !link.includes(p.id)).length > 0 && <Field label="Or move someone already working for this client" hint="Their assignment moves onto this contract">
            <select value="" onChange={(e) => e.target.value && setLink((l) => [...l, Number(e.target.value)])}>
              <option value="">Choose…</option>{others.filter((p) => !link.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.full_name} · {p.role_title}{p.contract_name ? ` (now on ${p.contract_name})` : ' (no contract)'}</option>)}
            </select></Field>}
        </div>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.name} onClick={save}>{contract ? 'Save contract' : 'Create contract'}{rows.length ? ` and add ${rows.length} contractor${rows.length > 1 ? 's' : ''}` : ''}</Button></div>
      {kycFor && <Modal title={`ID & certificates: ${kycFor.name}`} onClose={() => setKycFor(null)}>
        <p className="small muted" style={{ marginTop: 0 }}>Documents are saved to {kycFor.name}'s profile as soon as they are uploaded, and stay with them on later contracts.</p>
        <KycDocuments personId={kycFor.id} name={kycFor.name} compact />
        <div className="modal-foot"><Button kind="primary" onClick={() => setKycFor(null)}>Done</Button></div></Modal>}
      {offerFor && <OfferLetterModal placementIds={offerFor} onClose={() => { setOfferFor(null); if (after) onSaved(after.res); }} onDone={() => { /* refreshed when the contract closes */ }} />}
      {after && !offerFor && <Modal title="Contract saved" onClose={() => onSaved(after.res)}>
        {after.notes.map((n) => <Alert key={n} tone="warn">{n}</Alert>)}
        {after.ids.length > 0 && <p>{after.ids.length === 1 ? 'One contractor was' : `${after.ids.length} contractors were`} added to this contract. Issue {after.ids.length === 1 ? 'their offer letter' : 'their offer letters'} now?</p>}
        <div className="modal-foot"><Button onClick={() => onSaved(after.res)}>{after.ids.length ? 'Not now' : 'Done'}</Button>
          {after.ids.length > 0 && <Button kind="primary" onClick={() => setOfferFor(after.ids)}>Issue offer letter{after.ids.length > 1 ? 's' : ''}</Button>}</div>
      </Modal>}
    </Modal>
  );
}

/**
 * Flow 2: requirement pipeline -> selected candidates -> contract.
 * Pick the candidates and an existing contract of the client (or a new one), then finish in the contract form.
 */
export function AssignToContract({ requirement, preselect, onClose, onDone }: { requirement: any; preselect?: number[]; onClose: () => void; onDone: () => void }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>(preselect ?? []);
  const [choice, setChoice] = useState<string>('');
  const [step, setStep] = useState<'choose' | 'form'>('choose');
  useEffect(() => {
    api(`/clients/${requirement.client_id}`).then((d) => {
      setData(d);
      const pool = d.selected.filter((x: any) => x.requirement_id === requirement.id);
      if (!preselect?.length) setPicked(pool.map((x: any) => x.submission_id));
      setChoice(requirement.contract_id && d.contracts.some((c: any) => c.id === requirement.contract_id) ? String(requirement.contract_id) : d.contracts[0] ? String(d.contracts[0].id) : 'new');
    }).catch((e) => setErr(e.message));
  }, []); // eslint-disable-line
  if (!data) return <Modal title="Assign to a contract" onClose={onClose}>{err ? <Alert>{err}</Alert> : <div className="empty">Loading…</div>}</Modal>;
  const pool = data.selected.filter((x: any) => x.requirement_id === requirement.id);
  const others = data.selected.filter((x: any) => x.requirement_id !== requirement.id);
  if (step === 'form') {
    const contract = choice === 'new' ? undefined : data.contracts.find((c: any) => String(c.id) === choice);
    const defaults = { name: `${requirement.title} – ${data.client.name}`, billing_model: requirement.rate_unit === 'hour' ? 'hourly' : 'monthly', start_date: requirement.start_date ?? '',
      end_date: requirement.start_date && requirement.duration_months ? addMonths(String(requirement.start_date).slice(0, 10), Number(requirement.duration_months)) : '' };
    return <ContractForm clientId={data.client.id} clientName={data.client.name} contract={contract} defaults={defaults} placements={data.placements} contacts={data.contacts}
      selected={data.selected} preselect={picked} onClose={onClose} onSaved={onDone} />;
  }
  return (
    <Modal title={`Assign selected candidates to a contract · ${requirement.title}`} onClose={onClose} wide>
      {!pool.length ? <Alert tone="info">No one is waiting to be assigned for this requirement. Move candidates to <b>selected</b> (or <b>offered</b>) in the pipeline first; anyone already assigned has moved to <b>joined</b>.</Alert> : <>
        <p className="small" style={{ marginTop: 0 }}><b>1. Who</b>: candidates {data.client.name} selected for this requirement</p>
        {pool.map((x: any) => <label key={x.submission_id} className={`assign-pick${picked.includes(x.submission_id) ? ' on' : ''}`}>
          <input type="checkbox" checked={picked.includes(x.submission_id)} onChange={() => setPicked((p) => (p.includes(x.submission_id) ? p.filter((y) => y !== x.submission_id) : [...p, x.submission_id]))} />
          <div><b>{x.full_name}</b> <Badge tone={x.stage === 'offered' ? 'blue' : 'green'}>{x.stage}</Badge>
            <div className="small muted">{x.offered_pay ? `Offer ${rate(x.offered_pay, x.pay_unit ?? x.rate_unit)} · bill ${rate(x.bill_rate, x.rate_unit)}${x.margin_pct != null ? ` · margin ${x.margin_pct}%` : ''}` : 'No pay offered yet: add it on the next step'}{x.available_from ? ` · available ${x.available_from.slice(0, 10)}` : ''}</div></div>
        </label>)}
        {others.length > 0 && <p className="small muted">{others.length} more selected candidate(s) from {data.client.name}&apos;s other requirements can be added on the next step.</p>}
        <p className="small" style={{ marginTop: 14 }}><b>2. Which contract</b></p>
        {data.contracts.map((c: any) => <label key={c.id} className={`assign-pick${choice === String(c.id) ? ' on' : ''}`}>
          <input type="radio" name="contract" checked={choice === String(c.id)} onChange={() => setChoice(String(c.id))} />
          <div><b>{c.name}</b>{c.id === requirement.contract_id && <> <Badge tone="blue">this requirement&apos;s contract</Badge></>}
            <div className="small muted">{c.billing_model} · PO {c.po_number ?? '—'}{c.end_date ? ` · until ${c.end_date.slice(0, 10)}` : ''} · {data.placements.filter((p: any) => p.contract_id === c.id && p.status !== 'ended').length} contractor(s) on it</div></div>
        </label>)}
        <label className={`assign-pick${choice === 'new' ? ' on' : ''}`}><input type="radio" name="contract" checked={choice === 'new'} onChange={() => setChoice('new')} /><div><b>New contract</b><div className="small muted">Filled in from the requirement: you add the PO and dates</div></div></label>
      </>}
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button>{pool.length > 0 && <Button kind="primary" disabled={!picked.length || !choice} onClick={() => setStep('form')}>Next: rates and dates</Button>}</div>
    </Modal>
  );
}
