'use client';
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { KycDocuments } from '@/components/KycDocuments';
import { useSearchParams } from 'next/navigation';
import { getUser, api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, date, rate, useAction, useApi, useForm } from '@/lib/ui';
import { useTable } from '@/lib/table';

const CHECKS: [string, string][] = [['id_proof', 'ID proof'], ['pan', 'PAN'], ['bank_details', 'Bank details'], ['signed_contract', 'Signed contract'], ['client_nda', 'Client NDA'], ['bgv', 'Background check']];

function Contractors() {
  const sp = useSearchParams();
  const [status, setStatus] = useState('active');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(text.trim()), 300); return () => clearTimeout(t); }, [text]);
  const qs = [status && `status=${status}`, q && `q=${encodeURIComponent(q)}`].filter(Boolean).join('&');
  const { data, error, reload } = useApi<any[]>(`/placements${qs ? `?${qs}` : ''}`, [status, q]);
  const t = useTable(data, { text: () => [], persist: 'contractors', filters: { onboarding: { get: (p) => Object.values(p.onboarding ?? {}).filter(Boolean).length, kind: 'list', label: (v) => `${v} of 6 done` } },
    sorts: { name: (p) => p.full_name, client: (p) => p.client, start: (p) => p.start_date, end: (p) => p.end_date,
    bill: (p) => (p.rate_unit === 'hour' ? Number(p.bill_rate) * 168 : Number(p.bill_rate)), pay: (p) => (p.rate_unit === 'hour' ? Number(p.pay_rate) * 168 : Number(p.pay_rate)),
    margin: (p) => Number(p.margin_pct), approver: (p) => p.approver, onboarding: (p) => Object.values(p.onboarding ?? {}).filter(Boolean).length, status: (p) => p.status } });
  const [newFor, setNewFor] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const a = useAction();
  useEffect(() => { if (sp.get('new')) setNewFor(sp.get('new')); }, [sp]);
  const toggle = (pl: any, k: string) => a.run(async () => { await api(`/placements/${pl.id}`, { method: 'PATCH', body: { onboarding: { ...pl.onboarding, [k]: !pl.onboarding[k] } } }); reload(); });
  return (
    <Page title="Contractors (HRMS)" subtitle="Everyone on assignment across clients: rates, approvers, onboarding and contract dates"
      actions={<div className="seg">{['active', 'upcoming', 'ended', ''].map((s) => <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s || 'All'}</button>)}</div>}>
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="search-box" style={{ position: 'relative' }}>
          <input type="search" style={{ width: 340 }} placeholder="Search by name (or email, phone, client, role, contract)" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search contractors" autoFocus />
        </div>
        {q && data && <span className="small muted">{data.length} match{data.length === 1 ? '' : 'es'} for “{q}”{status ? ` among ${status} contractors` : ''} · <a href="#" onClick={(e) => { e.preventDefault(); setText(''); }}>clear</a>{status && data.length === 0 ? <> · <a href="#" onClick={(e) => { e.preventDefault(); setStatus(''); }}>search all</a></> : null}</span>}
      </div>
      <Alert>{error ?? a.error}</Alert>
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>{q ? `No contractor matches “${q}”.` : 'No contractors here. Create a placement from a selected candidate in a requirement pipeline, or add contractors to a contract on the client page.'}</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><t.Th k="name">Contractor</t.Th><t.Th k="client">Client · role</t.Th><t.Th k="start">Dates</t.Th><t.Th k="bill" className="n">Bill</t.Th><t.Th k="pay" className="n">Pay</t.Th><t.Th k="margin" className="n">Margin</t.Th><t.Th k="approver">Approver</t.Th><t.Th k="onboarding">Onboarding</t.Th><t.Th k="status">Status</t.Th><th></th></tr></thead>
            <tbody>{t.rows.map((pl) => {
              const done = CHECKS.filter(([k]) => pl.onboarding?.[k]).length;
              const ending = pl.end_date && (new Date(pl.end_date).getTime() - Date.now()) / 864e5 <= 30 && pl.status === 'active';
              return (
                <tr key={pl.id}>
                  <td><Link href={`/talent/${pl.person_id}`}><b>{pl.full_name}</b></Link><div className="small muted">{pl.phone}</div></td>
                  <td><Link href={`/clients/${pl.client_id}`}>{pl.client}</Link><div className="small muted">{pl.role_title}</div>{pl.contract_name ? <div className="small muted">Contract: {pl.contract_name}</div> : <div className="small" style={{ color: 'var(--warn)' }}>no contract</div>}</td>
                  <td className="small">{date(pl.start_date)} → {date(pl.end_date)}{ending && <div><Badge tone="amber">ends soon</Badge></div>}</td>
                  <td className="n">{rate(pl.bill_rate, pl.rate_unit)}</td><td className="n">{rate(pl.pay_rate, pl.rate_unit)}</td>
                  <td className="n" style={{ color: pl.margin_pct < 15 ? 'var(--bad)' : undefined }}>{pl.margin_pct}%</td>
                  <td className="small">{pl.approver ?? <span style={{ color: 'var(--warn)' }}>not set</span>}</td>
                  <td><details><summary className="small">{done}/{CHECKS.length} done</summary>
                    <div className="stack" style={{ gap: 4, marginTop: 6 }}>{CHECKS.map(([k, l]) => <label key={k} className="row small"><input type="checkbox" checked={!!pl.onboarding?.[k]} onChange={() => toggle(pl, k)} />{l}</label>)}</div></details>
                    <Link className="small" href={`/talent/${pl.person_id}?tab=kyc`} title="ID, address and education documents">{pl.kyc_docs ? `${pl.kyc_docs} document${pl.kyc_docs > 1 ? 's' : ''}` : <span style={{ color: 'var(--warn)' }}>no documents</span>}</Link></td>
                  <td><Badge>{pl.status}</Badge><div className="small muted">{pl.payout_policy.replace(/_/g, ' ')}</div></td>
                  <td><Button small onClick={() => setEdit(pl)}>Edit</Button></td>
                </tr>);
            })}</tbody>
          </table></div>
        )}
      </Card>
      {newFor && <PlacementForm submissionId={Number(newFor)} onClose={() => setNewFor(null)} onSaved={() => { setNewFor(null); setStatus(''); reload(); }} />}
      {edit && <PlacementForm placement={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </Page>
  );
}

function PlacementForm({ submissionId, placement, onClose, onSaved }: { submissionId?: number; placement?: any; onClose: () => void; onSaved: () => void }) {
  const canKyc = ['admin', 'hr_ops', 'account_manager', 'finance'].includes(getUser()?.role ?? '');
  const [ctx, setCtx] = useState<any>(null);
  const f = useForm<any>({ start_date: '', end_date: '', bill_rate: '', pay_rate: '', rate_unit: 'month', approver_contact_id: '', payout_policy: '', tds_pct: '10', role_title: '', ...(placement ?? {}) });
  const a = useAction();
  useEffect(() => {
    (async () => {
      if (placement) { setCtx({ contacts: (await api(`/clients/${placement.client_id}`)).contacts }); return; }
      const d = await api(`/submissions/${submissionId}`);
      setCtx({ sub: d.submission, req: d.requirement, contacts: d.contacts });
      f.patch({ bill_rate: d.requirement.bill_rate ?? '', pay_rate: d.submission.offered_pay ?? '', rate_unit: d.submission.pay_unit ?? d.requirement.rate_unit ?? 'month',
        role_title: d.requirement.title, approver_contact_id: String(d.contacts.find((x: any) => x.role === 'approver')?.id ?? '') });
    })().catch((e) => a.setError(e.message));
  }, []); // eslint-disable-line
  const save = () => a.run(async () => {
    const body = { ...f.v, bill_rate: Number(f.v.bill_rate), pay_rate: Number(f.v.pay_rate), tds_pct: Number(f.v.tds_pct), approver_contact_id: f.v.approver_contact_id ? Number(f.v.approver_contact_id) : null,
      end_date: f.v.end_date || null, payout_policy: f.v.payout_policy || undefined };
    if (placement) await api(`/placements/${placement.id}`, { method: 'PATCH', body }); else await api('/placements', { body: { ...body, submission_id: submissionId } });
    onSaved();
  });
  return (
    <Modal title={placement ? `Edit ${placement.full_name}` : `New placement${ctx?.sub ? `: ${ctx.sub.full_name}` : ''}`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      {!placement && !ctx ? <Loading /> : (
        <div className="form">
          <Field label="Role title" span={2}><input value={f.v.role_title} onChange={f.set('role_title')} /></Field>
          <Field label="Start date"><input type="date" value={f.v.start_date ?? ''} onChange={f.set('start_date')} /></Field>
          <Field label="End date"><input type="date" value={f.v.end_date ?? ''} onChange={f.set('end_date')} /></Field>
          <Field label="Bill rate (₹)"><input type="number" value={f.v.bill_rate} onChange={f.set('bill_rate')} /></Field>
          <Field label="Pay rate (₹)"><input type="number" value={f.v.pay_rate} onChange={f.set('pay_rate')} /></Field>
          <Field label="Rate unit"><select value={f.v.rate_unit} onChange={f.set('rate_unit')}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
          <Field label="TDS on payouts (%)"><input type="number" value={f.v.tds_pct} onChange={f.set('tds_pct')} /></Field>
          <Field label="Client timesheet approver"><select value={f.v.approver_contact_id ?? ''} onChange={f.set('approver_contact_id')}><option value="">—</option>{(ctx?.contacts ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.role})</option>)}</select></Field>
          <Field label="Payout policy"><select value={f.v.payout_policy ?? ''} onChange={f.set('payout_policy')}><option value="">From contract</option><option value="fixed_date">Fixed date</option><option value="pay_when_paid">Pay when client pays</option></select></Field>
          {placement && <Field label="Status"><select value={f.v.status} onChange={f.set('status')}><option value="upcoming">Upcoming</option><option value="active">Active</option><option value="ended">Ended</option></select></Field>}
        </div>)}
      {(placement?.person_id ?? ctx?.sub?.person_id) && canKyc && <details className="kyc-section" open={!placement}>
        <summary><b>ID, address &amp; education documents</b> <span className="small muted">Aadhaar, PAN, passport, certificates · saved as soon as uploaded</span></summary>
        <div style={{ marginTop: 10 }}><KycDocuments personId={placement?.person_id ?? ctx.sub.person_id} name={placement?.full_name ?? ctx?.sub?.full_name} compact /></div></details>}
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.start_date || !f.v.pay_rate} onClick={save}>{placement ? 'Save' : 'Create placement'}</Button></div>
    </Modal>
  );
}

export default function Page_() { return <Suspense fallback={<Loading />}><Contractors /></Suspense>; }
