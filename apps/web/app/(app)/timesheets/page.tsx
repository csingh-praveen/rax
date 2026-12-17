'use client';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useNav } from '@/lib/nav';
import Link from 'next/link';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, dateTime, inr, useAction, useApi, useForm, useOpenFromUrl, CheckAll } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';
import { ImportTimesheets } from '@/components/TimesheetImport';

const thisMonth = () => new Date().toISOString().slice(0, 7);
const LIST_STATE = 'rax-timesheets-list', LIST_SCROLL = 'rax-timesheets-scroll';
const SORT_KEYS = ['name', 'client', 'qty', 'status', 'invoiced'];

/** The list's filters: from the address if it has any, otherwise as this tab last left them, otherwise this month. */
function listState(urlSearch: string): { period: string; status: string; q: string; sort?: [string, 'asc' | 'desc'] } {
  if (typeof window === 'undefined') return { period: thisMonth(), status: '', q: '' };
  let sp = new URLSearchParams(urlSearch);
  if (!sp.get('period')) { try { const saved = sessionStorage.getItem(LIST_STATE); if (saved) sp = new URLSearchParams(saved); } catch { /* storage unavailable */ } }
  const p = sp.get('period') ?? '';
  const st = sp.get('status') ?? '';
  const [sk, sd] = (sp.get('sort') ?? '').split('.');
  return {
    period: /^\d{4}-\d{2}$/.test(p) ? p : thisMonth(),
    status: ['draft', 'submitted', 'approved', 'rejected'].includes(st) ? st : '',
    q: sp.get('q') ?? '',
    sort: SORT_KEYS.includes(sk) && (sd === 'asc' || sd === 'desc') ? [sk, sd] : undefined,
  };
}

export default function TimesheetsPage() {
  return <Suspense fallback={<Page title="Timesheets"><Loading /></Page>}><TimesheetsList /></Suspense>;
}

function TimesheetsList() {
  const search = useSearchParams().toString();
  const [init] = useState(() => listState(search));
  const [period, setPeriod] = useState(init.period);
  const [importing, setImporting] = useState(false);
  useOpenFromUrl('import', () => setImporting(true));
  const [status, setStatus] = useState(init.status);
  const { data, error, reload } = useApi<any[]>(`/timesheets?period=${period}${status ? `&status=${status}` : ''}`, [period, status]);
  const tbl = useTable(data, { text: (x) => [x.full_name, x.role_title, x.client, x.status, x.approved_by], initialQ: init.q, initial: init.sort,
    persist: 'timesheets', filters: { invoiced: { get: (x) => (x.invoice_id ? 'invoiced' : 'not invoiced'), kind: 'list' } },
    sorts: { name: (x) => x.full_name, client: (x) => x.client, qty: (x) => Number(x.rate_unit === 'hour' ? x.hours : x.days_worked), status: (x) => x.status, invoiced: (x) => (x.invoice_id ? 1 : 0) } });
  // keep month, status, search and sort in the address (and this tab) so Back, the breadcrumb or the sidebar return to the same list
  const nav = useNav();
  const setHref = nav?.setHref;
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const put = (k: string, v: string) => (v ? sp.set(k, v) : sp.delete(k));
    put('period', period); put('status', status); put('q', tbl.q); put('sort', tbl.sort ? `${tbl.sort[0]}.${tbl.sort[1]}` : '');
    const href = `/timesheets?${sp.toString()}`;
    if (window.location.pathname + window.location.search !== href) window.history.replaceState(window.history.state, '', href);
    try { sessionStorage.setItem(LIST_STATE, href.slice(href.indexOf('?'))); } catch { /* storage unavailable */ }
    setHref?.('/timesheets', href);
  }, [period, status, tbl.q, tbl.sort, setHref]);
  // come back to where you were on the page
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !data) return;
    restored.current = true;
    let saved: { s?: string; y?: number } = {};
    try { saved = JSON.parse(sessionStorage.getItem(LIST_SCROLL) ?? '{}'); } catch { /* none */ }
    const y = saved.s === window.location.search ? Number(saved.y ?? 0) : 0;
    if (y > 0) requestAnimationFrame(() => window.scrollTo(0, y));
  }, [data]);
  useEffect(() => {
    const save = () => { try { sessionStorage.setItem(LIST_SCROLL, JSON.stringify({ s: window.location.search, y: window.scrollY })); } catch { /* storage unavailable */ } };
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, []);
  const [entry, setEntry] = useState<any>(null);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploadFor, setUploadFor] = useState<number | null>(null);
  const act = (fn: () => Promise<any>, msg?: string) => a.run(async () => { await fn(); if (msg) setInfo(msg); reload(); });
  const role = getUser()?.role;
  const isAdmin = role === 'admin';
  const canInvoice = ['admin', 'finance', 'account_manager'].includes(role ?? '');
  const [approveFor, setApproveFor] = useState<any>(null);
  const [adding, setAdding] = useState(false);
  const [sel, setSel] = useState<number[]>([]);
  const submitted = (data ?? []).filter((x) => x.status === 'submitted');
  const toInvoice = (data ?? []).filter((x) => x.status === 'approved' && !x.invoice_id);
  const monthBounds = () => { const [y, m] = period.split('-').map(Number); return [`${period}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)]; };
  const createInvoices = () => a.run(async () => {
    const [ps, pe] = monthBounds();
    const made = await api('/invoices/run', { body: { period_start: ps, period_end: pe } });
    setInfo(made.length ? `${made.length} draft invoice(s) created: ${made.map((m: any) => m.number).join(', ')}. Open Invoices to check and issue them.` : 'No approved, un-invoiced timesheets in this month.');
    reload();
  });
  const deleteTs = (t: any) => {
    if (!confirm(`Delete ${t.full_name}'s timesheet for this month${t.status === 'approved' ? ' (approved)' : ''}?${t.invoice_id ? ' It is taken off its draft invoice (the draft is deleted if nothing else is on it).' : ''}${t.payout_id ? ' Its unpaid payout is removed.' : ''} This cannot be undone.`)) return;
    a.run(async () => { const r = await api<any>(`/timesheets/${t.id}`, { method: 'DELETE' }); setInfo(`Deleted ${r.deleted}${r.invoices_updated.length ? `; draft ${r.invoices_updated.join(', ')} updated` : ''}${r.invoices_deleted.length ? `; empty draft ${r.invoices_deleted.join(', ')} deleted` : ''}.`); reload(); });
  };
  return (
    <Page title="Timesheets" subtitle="Monthly timesheets per contractor. Contractors submit through a WhatsApp/email link; client approvers approve by link."
      actions={<>
        <input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} style={{ width: 170 }} />
        {period !== thisMonth() && <Button kind="ghost" onClick={() => setPeriod(thisMonth())}>This month</Button>}
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 150 }}><option value="">All statuses</option>{['draft', 'submitted', 'approved', 'rejected'].map((s) => <option key={s}>{s}</option>)}</select>
        <Button onClick={() => act(() => api('/timesheets/open-period', { body: { period } }), 'Timesheets opened for every contractor on assignment this month')}>Open period</Button>
        {isAdmin && <Button onClick={() => setAdding(true)} title="Enter and approve a timesheet for someone who has none this month">Add timesheet</Button>}
        {role !== 'recruiter' && role !== 'finance' && <Button onClick={() => setImporting(true)} title="Read the Excel or PDF timesheets clients send">Import client timesheets</Button>}
        <Button kind="primary" onClick={() => a.run(async () => { const r = await api('/timesheets/run-chasers', { body: {} }); setInfo(`${r.sent} reminder message(s) sent`); reload(); })}>Send reminders now</Button></>}>
      <Alert>{error ?? a.error}</Alert>
      <Alert tone="good">{info}</Alert>
      <p className="small muted" style={{ marginTop: -6 }}>Reminders also go out automatically every day from 2 days before month end until each timesheet is submitted, and escalate to the account manager when overdue.</p>
      {(toInvoice.length > 0 || (isAdmin && submitted.length > 0)) && <Alert tone="info"><div className="spread" style={{ gap: 12 }}>
        <span>{toInvoice.length > 0 && <><b>{toInvoice.length}</b> approved timesheet{toInvoice.length > 1 ? 's are' : ' is'} ready to invoice. </>}{isAdmin && submitted.length > 0 && <><b>{submitted.length}</b> waiting for approval{sel.length ? ` · ${sel.length} ticked` : ''}.</>}</span>
        <span className="row" style={{ gap: 6 }}>
          {isAdmin && sel.length > 0 && <Button small kind="primary" busy={a.busy} onClick={() => confirm(`Approve ${sel.length} timesheet(s) as entered? Use this when the client approved them outside RAX.`) && a.run(async () => {
            const r = await api('/timesheets/admin-approve-bulk', { body: { ids: sel } }); setSel([]);
            setInfo(`${r.approved} approved${r.skipped.length ? `; skipped ${r.skipped.map((x: any) => `${x.name} (${x.why})`).join(', ')}` : ''}`); reload(); })}>Approve {sel.length} ticked</Button>}
          {canInvoice && toInvoice.length > 0 && <Button small kind="primary" busy={a.busy} onClick={createInvoices} title="Draft invoices for this month's approved timesheets, as on the Invoices page">Create invoices</Button>}
        </span></div></Alert>}
      <QuickSearch t={tbl} placeholder="Search contractor, role, client…" />
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No timesheets for this period. Click “Open period”.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr>{isAdmin && submitted.length > 0 && <th style={{ width: 28 }}><CheckAll ids={tbl.rows.filter((x) => x.status === 'submitted').map((x) => x.id)} selected={sel} onChange={setSel} label="Tick all waiting for approval" /></th>}<tbl.Th k="name">Contractor</tbl.Th><tbl.Th k="client">Client</tbl.Th><tbl.Th k="qty" className="n">Hours / days</tbl.Th><th>Proof</th><tbl.Th k="status">Status</tbl.Th><tbl.Th k="invoiced">Invoice / payout</tbl.Th><th></th></tr></thead>
            <tbody>{tbl.rows.map((t) => (
              <tr key={t.id}>
                {isAdmin && submitted.length > 0 && <td>{t.status === 'submitted' && <input type="checkbox" checked={sel.includes(t.id)} onChange={() => setSel((v) => (v.includes(t.id) ? v.filter((x) => x !== t.id) : [...v, t.id]))} aria-label={`Tick ${t.full_name}`} />}</td>}
                <td><Link href={`/timesheets/${t.id}`} title="Open the day-by-day timesheet"><b>{t.full_name}</b></Link><div className="small muted">{t.role_title}{t.source_filename ? <> · <span title={t.source_filename}>from client file</span></> : null}</div></td>
                <td>{t.client}</td>
                <td className="n">{t.rate_unit === 'hour' ? <>{t.hours} h{Number(t.ot_hours) > 0 && <> + {t.ot_hours} OT</>}</> : <>{t.days_worked} / {t.billable_days} days{!t.invoice_id && <button className="linklike small" title="Change working days for this month (client holidays)" onClick={() => { const v = prompt(`Working days in the month for ${t.full_name} (holidays at the client)`, String(t.billable_days)); if (v) act(() => api(`/timesheets/${t.id}`, { method: 'PATCH', body: { billable_days: Number(v) } }), 'Working days updated'); }}> edit</button>}</>}</td>
                <td className="small">{t.attachment_path ? <a href={fileUrl(`/timesheets/${t.id}/attachment`)}>file</a> : '—'}</td>
                <td><Badge>{t.status}</Badge>{t.approved_by && <div className="small muted">{t.approved_by}</div>}{t.rejection_reason && <div className="small" style={{ color: 'var(--bad)' }}>{t.rejection_reason}</div>}{t.submitted_at && <div className="small muted">submitted {dateTime(t.submitted_at)}</div>}</td>
                <td className="small">{t.invoice_id ? <Link href={`/invoices/${t.invoice_id}`}>invoiced</Link> : '—'}{t.payout_id ? ' · payout' : ''}</td>
                <td><div className="row" style={{ justifyContent: 'flex-end' }}>
                  {['draft', 'rejected'].includes(t.status) && <><Button small onClick={() => act(() => api(`/timesheets/${t.id}/remind`, { body: {} }), `Reminder sent to ${t.full_name}`)}>Remind</Button>
                    <Button small onClick={() => a.run(async () => { const r = await api(`/timesheets/${t.id}/link`); await navigator.clipboard?.writeText(r.link).catch(() => undefined); setInfo(`Submission link copied: ${r.link}`); })}>Copy link</Button>
                    <Button small onClick={() => setEntry(t)}>Enter</Button></>}
                  {t.status === 'submitted' && <><Button small kind="primary" onClick={() => act(() => api(`/timesheets/${t.id}/decision`, { body: { approve: true } }))}>Approve</Button>
                    <Button small kind="danger" onClick={() => { const reason = prompt('Reason for rejection?'); if (reason) act(() => api(`/timesheets/${t.id}/decision`, { body: { approve: false, reason } })); }}>Reject</Button></>}
                  <Link className="btn small" href={`/timesheets/${t.id}`} title="Day by day: edit, fill from a client file, approve">Open</Link>
                  {isAdmin && !t.invoice_id && t.status !== 'approved' && <Button small kind="primary" onClick={() => setApproveFor(t)} title="Quick: enter the month's totals the client approved, and approve">Quick approve</Button>}
                  <Button small kind="ghost" onClick={() => { setUploadFor(t.id); fileInput.current?.click(); }}>Upload</Button>
                  {isAdmin && !(t.invoice_id && t.invoice_status && t.invoice_status !== 'draft' && t.invoice_status !== 'cancelled') && <Button small kind="ghost" title={t.invoice_id ? 'Delete: it is taken off its draft invoice' : 'Delete this timesheet'} onClick={() => deleteTs(t)}>Delete</Button>}
                </div></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      <input ref={fileInput} type="file" hidden onChange={(e) => { const file = e.target.files?.[0]; if (!file || !uploadFor) return; const fd = new FormData(); fd.append('file', file); act(() => api(`/timesheets/${uploadFor}/upload`, { form: fd }), 'Timesheet file attached'); e.target.value = ''; }} />
      {importing && <ImportTimesheets period={period} onClose={() => setImporting(false)} onDone={() => reload()} />}
      {approveFor && <AdminApprove ts={approveFor} onClose={() => setApproveFor(null)} onSaved={(msg: string) => { setApproveFor(null); setInfo(msg); reload(); }} />}
      {adding && <AddTimesheet period={period} onClose={() => setAdding(false)} onCreated={(ts: any) => { setAdding(false); reload(); setApproveFor(ts); }} />}
      {entry && <EntryForm ts={entry} onClose={() => setEntry(null)} onSaved={() => { setEntry(null); reload(); }} />}
    </Page>
  );
}

function EntryForm({ ts, onClose, onSaved }: any) {
  const f = useForm({ hours: ts.hours ?? 0, ot_hours: ts.ot_hours ?? 0, days_worked: ts.days_worked || ts.billable_days, notes: ts.notes ?? '' });
  const a = useAction();
  return (
    <Modal title={`Timesheet: ${ts.full_name}`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      <p className="small muted">Entering on the contractor&apos;s behalf submits it to the client approver.</p>
      <div className="form">
        {ts.rate_unit === 'hour' ? <><Field label="Hours"><input type="number" value={f.v.hours} onChange={f.set('hours')} /></Field><Field label="Overtime hours"><input type="number" value={f.v.ot_hours} onChange={f.set('ot_hours')} /></Field></>
          : <Field label={`Days worked (of ${ts.billable_days} billable)`}><input type="number" step="0.5" value={f.v.days_worked} onChange={f.set('days_worked')} /></Field>}
        <Field label="Notes" span={2}><input value={f.v.notes} onChange={f.set('notes')} /></Field>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/timesheets/${ts.id}/submit`, { body: { hours: Number(f.v.hours), ot_hours: Number(f.v.ot_hours), days_worked: Number(f.v.days_worked), notes: f.v.notes } }); onSaved(); })}>Submit for approval</Button></div>
    </Modal>
  );
}

/** Admin: the client approved outside RAX. Enter what they approved and approve it here; nothing is sent to the client. */
function AdminApprove({ ts, onClose, onSaved }: any) {
  const hourly = ts.rate_unit === 'hour';
  const f = useForm<any>({ hours: ts.hours ?? '', ot_hours: ts.ot_hours ?? 0, days_worked: ts.status === 'draft' && !Number(ts.days_worked) ? ts.billable_days : ts.days_worked, billable_days: ts.billable_days,
    client_approver: ts.status === 'approved' ? String(ts.approved_by ?? '').split(' · ')[0] : ts.client_approver ?? '', approved_on: (ts.approved_at ?? new Date().toISOString()).slice(0, 10), notes: ts.notes ?? '' });
  const [file, setFile] = useState<File | null>(null);
  const a = useAction();
  const n = (v: any) => (v === '' || v == null ? 0 : Number(v));
  const amount = hourly ? n(f.v.hours) * n(ts.bill_rate) + n(f.v.ot_hours) * n(ts.bill_rate) * 1.5 : n(f.v.billable_days) > 0 ? (n(f.v.days_worked) / n(f.v.billable_days)) * n(ts.bill_rate) : 0;
  const save = () => a.run(async () => {
    if (file) { const fd = new FormData(); fd.append('file', file); await api(`/timesheets/${ts.id}/upload`, { form: fd }); }
    await api(`/timesheets/${ts.id}/admin-approve`, { body: { ...f.v } });
    onSaved(`${ts.full_name}'s timesheet approved${ts.status === 'approved' ? ' with the corrected numbers' : ''}. It can now be invoiced.`);
  });
  const month = new Date(ts.period_start + 'T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <Modal title={`${ts.status === 'approved' ? 'Correct' : 'Enter and approve'}: ${ts.full_name}, ${month}`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      <p className="small muted" style={{ marginTop: 0 }}>{ts.client} · {ts.role_title}. Use this when the client approved the timesheet outside RAX (email, their portal, a signed sheet). Nothing is sent to the client{ts.status === 'submitted' ? '; the contractor’s numbers are filled in, change them if the client approved different ones' : ''}.</p>
      <div className="form">
        {hourly ? <>
          <Field label="Hours approved"><input type="number" min={0} step="0.5" value={f.v.hours} onChange={f.set('hours')} autoFocus /></Field>
          <Field label="Overtime hours"><input type="number" min={0} step="0.5" value={f.v.ot_hours} onChange={f.set('ot_hours')} /></Field>
        </> : <>
          <Field label="Days worked (approved)"><input type="number" min={0} step="0.5" value={f.v.days_worked} onChange={f.set('days_worked')} autoFocus /></Field>
          <Field label="Working days in the month" hint="Less any client holidays"><input type="number" min={1} max={31} step="0.5" value={f.v.billable_days} onChange={f.set('billable_days')} /></Field>
        </>}
        <Field label="Approved at the client by"><input value={f.v.client_approver} onChange={f.set('client_approver')} placeholder="e.g. Neha Sharma" /></Field>
        <Field label="Approved on"><input type="date" value={f.v.approved_on} max={new Date().toISOString().slice(0, 10)} onChange={f.set('approved_on')} /></Field>
        <Field label="Client approval (optional)" span={2} hint={ts.attachment_path ? 'A file is already attached; a new one replaces it' : 'The email, portal screenshot or signed sheet'}><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field label="Notes" span={2}><input value={f.v.notes} onChange={f.set('notes')} /></Field>
      </div>
      {Number(ts.bill_rate) > 0 && <p className="small">Billable this month: <b>{inr(Math.round(amount * 100) / 100, 2)}</b> before GST{hourly && n(f.v.ot_hours) > 0 ? ' (overtime at 1.5× unless the contract says otherwise)' : ''}.</p>}
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={save}>{ts.status === 'approved' ? 'Save corrected timesheet' : 'Approve timesheet'}</Button></div>
    </Modal>
  );
}

/** Admin: a contractor on assignment this month who has no timesheet yet. */
function AddTimesheet({ period, onClose, onCreated }: any) {
  const missing = useApi<any[]>(`/timesheets/missing?period=${period}`, [period]);
  const [pl, setPl] = useState('');
  const a = useAction();
  const month = new Date(period + '-01T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <Modal title={`Add a timesheet for ${month}`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      {!missing.data ? <Loading /> : !missing.data.length ? <Empty>Everyone on assignment in {month} already has a timesheet. Use “Enter &amp; approve” on their row.</Empty> : <>
        <Field label="Contractor"><select value={pl} onChange={(e) => setPl(e.target.value)}><option value="">Choose…</option>{missing.data.map((m) => <option key={m.placement_id} value={m.placement_id}>{m.full_name} · {m.client} · {m.role_title}</option>)}</select></Field>
        <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!pl} busy={a.busy} onClick={() => a.run(async () => {
          const ts = await api('/timesheets/add', { body: { placement_id: Number(pl), period } });
          const m = missing.data!.find((x) => String(x.placement_id) === pl);
          onCreated({ ...ts, full_name: m.full_name, client: m.client, role_title: m.role_title, rate_unit: m.rate_unit, bill_rate: m.bill_rate });
        })}>Next: enter and approve</Button></div>
      </>}
    </Modal>
  );
}
