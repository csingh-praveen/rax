'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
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

type Row = { key: number; person: any; role_title: string; start_date: string; end_date: string; bill_rate: string; pay_rate: string; rate_unit: string; approver_contact_id: string };

/** Create or edit a contract, and put contractors on it in the same step. */
export function ContractForm({ clientId, contract, placements = [], contacts = [], onClose, onSaved }: { clientId: number; contract?: any; placements?: any[]; contacts?: any[]; onClose: () => void; onSaved: (c: any) => void }) {
  const f = useForm<any>({ name: '', billing_model: 'monthly', po_number: '', ot_multiplier: '1.5', start_date: '', end_date: '', msa_expiry: '', payout_policy: 'fixed_date', ...(contract ?? {}) });
  const a = useAction();
  const [rows, setRows] = useState<Row[]>([]);
  const [unlink, setUnlink] = useState<number[]>([]);
  const [link, setLink] = useState<number[]>([]);
  const keyRef = useRef(1);
  const unit = f.v.billing_model === 'hourly' ? 'hour' : 'month';
  const onThis = placements.filter((p) => contract && p.contract_id === contract.id);
  const others = placements.filter((p) => p.status !== 'ended' && (!contract || p.contract_id !== contract.id));
  const approver = String(contacts.find((c) => c.role === 'approver')?.id ?? '');
  const rateCards: any[] = contract?.rate_cards ?? [];
  const excludeIds = [...rows.map((r) => r.person.id), ...onThis.filter((p) => !unlink.includes(p.id)).map((p) => p.person_id)];
  const addPerson = (p: any) => setRows((rs) => [...rs, { key: keyRef.current++, person: p, role_title: '', start_date: f.v.start_date || new Date().toISOString().slice(0, 10), end_date: f.v.end_date || '', bill_rate: '', pay_rate: '', rate_unit: unit, approver_contact_id: approver }]);
  const setRow = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const margin = (r: Row) => (Number(r.bill_rate) > 0 && Number(r.pay_rate) > 0 ? Math.round(((Number(r.bill_rate) - Number(r.pay_rate)) / Number(r.bill_rate)) * 1000) / 10 : null);
  const save = () => a.run(async () => {
    const body = { ...f.v, ot_multiplier: Number(f.v.ot_multiplier), client_id: clientId, rate_cards: undefined, id: undefined, created_at: undefined,
      contractors: { add: rows.map(({ key, person, ...r }) => ({ ...r, person_id: person.id, bill_rate: Number(r.bill_rate), pay_rate: Number(r.pay_rate) })), link, unlink } };
    onSaved(contract ? await api(`/contracts/${contract.id}`, { method: 'PATCH', body }) : await api('/contracts', { body }));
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
      </div>

      <div className="contract-people">
        <div className="spread" style={{ marginBottom: 8 }}><b>Contractors on this contract{count ? ` (${count})` : ''}</b><span className="small muted">Saved with the contract. Their timesheets and invoices use this contract&apos;s PO and overtime rate.</span></div>

        {onThis.map((p) => {
          const off = unlink.includes(p.id);
          return <div key={p.id} className={`cp-row${off ? ' off' : ''}`}>
            <div><Link href={`/talent/${p.person_id}`} target="_blank"><b>{p.full_name}</b></Link> <span className="small muted">{p.role_title} · {rate(p.bill_rate, p.rate_unit)} · from {p.start_date}</span> <Badge>{p.status}</Badge></div>
            <Button small kind="ghost" onClick={() => setUnlink((u) => (off ? u.filter((x) => x !== p.id) : [...u, p.id]))}>{off ? 'Keep' : 'Take off this contract'}</Button>
          </div>;
        })}
        {link.map((id) => { const p = placements.find((x) => x.id === id)!; return <div key={id} className="cp-row new">
          <div><b>{p.full_name}</b> <span className="small muted">{p.role_title} · {rate(p.bill_rate, p.rate_unit)} · already working here</span> <Badge tone="blue">moving onto this contract</Badge></div>
          <Button small kind="ghost" onClick={() => setLink((l) => l.filter((x) => x !== id))}>Undo</Button></div>; })}

        {rows.map((r) => {
          const m = margin(r);
          return <div key={r.key} className="cp-new">
            <div className="spread"><div><b>{r.person.full_name}</b> <span className="small muted">{[r.person.current_designation, r.person.email].filter(Boolean).join(' · ')}</span>
              {r.person.placements?.length > 0 && <div className="small" style={{ color: 'var(--warn)' }}>Already on assignment at {r.person.placements.map((x: any) => `${x.client} (${x.role_title})`).join(', ')}</div>}</div>
              <Button small kind="ghost" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</Button></div>
            <div className="form" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', marginTop: 8 }}>
              <Field label="Role title" span={rateCards.length ? 2 : 2}><input value={r.role_title} onChange={(e) => setRow(r.key, { role_title: e.target.value })} placeholder="e.g. Oracle Fusion SCM Lead" /></Field>
              {rateCards.length > 0 && <Field label="From the rate card" span={2}><select value="" onChange={(e) => { const rc = rateCards.find((x) => String(x.id) === e.target.value); if (rc) setRow(r.key, { role_title: r.role_title || rc.role, bill_rate: String(rc.bill_rate), rate_unit: rc.unit === 'hour' ? 'hour' : 'month' }); }}>
                <option value="">Pick a role to fill the bill rate…</option>{rateCards.map((rc) => <option key={rc.id} value={rc.id}>{rc.role}{rc.exp_band ? ` (${rc.exp_band})` : ''} · {rate(rc.bill_rate, rc.unit)}</option>)}</select></Field>}
              <Field label="Start date"><input type="date" value={r.start_date} onChange={(e) => setRow(r.key, { start_date: e.target.value })} /></Field>
              <Field label="End date"><input type="date" value={r.end_date} onChange={(e) => setRow(r.key, { end_date: e.target.value })} /></Field>
              <Field label="Timesheet approver"><select value={r.approver_contact_id} onChange={(e) => setRow(r.key, { approver_contact_id: e.target.value })}><option value="">—</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.role})</option>)}</select></Field>
              <Field label="Rate unit"><select value={r.rate_unit} onChange={(e) => setRow(r.key, { rate_unit: e.target.value })}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
              <Field label="Bill rate (₹)"><input type="number" value={r.bill_rate} onChange={(e) => setRow(r.key, { bill_rate: e.target.value })} /></Field>
              <Field label="Pay rate (₹)" hint={m != null ? <span style={{ color: m < 15 ? 'var(--bad)' : undefined }}>Margin {m}% · {inr(Number(r.bill_rate) - Number(r.pay_rate))}/{r.rate_unit === 'hour' ? 'hr' : 'mo'}</span> : undefined}><input type="number" value={r.pay_rate} onChange={(e) => setRow(r.key, { pay_rate: e.target.value })} /></Field>
            </div>
          </div>;
        })}

        <div className="form" style={{ marginTop: 10 }}>
          <Field label="Add a contractor" hint="Search the contractor database by name"><PersonPicker onPick={addPerson} exclude={excludeIds} /></Field>
          {others.filter((p) => !link.includes(p.id)).length > 0 && <Field label="Or move someone already working for this client" hint="Their assignment moves onto this contract">
            <select value="" onChange={(e) => e.target.value && setLink((l) => [...l, Number(e.target.value)])}>
              <option value="">Choose…</option>{others.filter((p) => !link.includes(p.id)).map((p) => <option key={p.id} value={p.id}>{p.full_name} · {p.role_title}{p.contract_name ? ` (now on ${p.contract_name})` : ' (no contract)'}</option>)}
            </select></Field>}
        </div>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.name} onClick={save}>{contract ? 'Save contract' : 'Create contract'}{rows.length ? ` and add ${rows.length} contractor${rows.length > 1 ? 's' : ''}` : ''}</Button></div>
    </Modal>
  );
}
