'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, dateTime, useAction, useApi, useForm } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';

const thisMonth = () => new Date().toISOString().slice(0, 7);

export default function TimesheetsPage() {
  const [period, setPeriod] = useState(thisMonth());
  const [status, setStatus] = useState('');
  const { data, error, reload } = useApi<any[]>(`/timesheets?period=${period}${status ? `&status=${status}` : ''}`, [period, status]);
  const tbl = useTable(data, { text: (x) => [x.full_name, x.role_title, x.client, x.status, x.approved_by],
    sorts: { name: (x) => x.full_name, client: (x) => x.client, qty: (x) => Number(x.rate_unit === 'hour' ? x.hours : x.days_worked), status: (x) => x.status, invoiced: (x) => (x.invoice_id ? 1 : 0) } });
  const [entry, setEntry] = useState<any>(null);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploadFor, setUploadFor] = useState<number | null>(null);
  const act = (fn: () => Promise<any>, msg?: string) => a.run(async () => { await fn(); if (msg) setInfo(msg); reload(); });
  return (
    <Page title="Timesheets" subtitle="Monthly timesheets per contractor. Contractors submit through a WhatsApp/email link; client approvers approve by link."
      actions={<>
        <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ width: 170 }} />
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: 150 }}><option value="">All statuses</option>{['draft', 'submitted', 'approved', 'rejected'].map((s) => <option key={s}>{s}</option>)}</select>
        <Button onClick={() => act(() => api('/timesheets/open-period', { body: { period } }), 'Timesheets opened for every contractor on assignment this month')}>Open period</Button>
        <Button kind="primary" onClick={() => a.run(async () => { const r = await api('/timesheets/run-chasers', { body: {} }); setInfo(`${r.sent} reminder message(s) sent`); reload(); })}>Send reminders now</Button></>}>
      <Alert>{error ?? a.error}</Alert>
      <Alert tone="good">{info}</Alert>
      <p className="small muted" style={{ marginTop: -6 }}>Reminders also go out automatically every day from 2 days before month end until each timesheet is submitted, and escalate to the account manager when overdue.</p>
      <QuickSearch t={tbl} placeholder="Search contractor, role, client…" />
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No timesheets for this period. Click “Open period”.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><tbl.Th k="name">Contractor</tbl.Th><tbl.Th k="client">Client</tbl.Th><tbl.Th k="qty" className="n">Hours / days</tbl.Th><th>Proof</th><tbl.Th k="status">Status</tbl.Th><tbl.Th k="invoiced">Invoice / payout</tbl.Th><th></th></tr></thead>
            <tbody>{tbl.rows.map((t) => (
              <tr key={t.id}>
                <td><Link href={`/talent/${t.person_id}`}><b>{t.full_name}</b></Link><div className="small muted">{t.role_title}</div></td>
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
                  <Button small kind="ghost" onClick={() => { setUploadFor(t.id); fileInput.current?.click(); }}>Upload</Button>
                </div></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      <input ref={fileInput} type="file" hidden onChange={(e) => { const file = e.target.files?.[0]; if (!file || !uploadFor) return; const fd = new FormData(); fd.append('file', file); act(() => api(`/timesheets/${uploadFor}/upload`, { form: fd }), 'Timesheet file attached'); e.target.value = ''; }} />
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
