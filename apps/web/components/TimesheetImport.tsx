'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, getUser } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, useAction } from '@/lib/ui';
import { TimesheetGrid, TotalsBar, type Day } from '@/components/TimesheetGrid';

/** What a file says against what its days add up to, and anything worth a look. */
export function FileChecks({ item }: { item: any }) {
  const p = item.parsed;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="small">{[p.name && <b key="n">{p.name}</b>, p.employee_ref && `ID ${p.employee_ref}`, p.project, p.manager && `manager ${p.manager}`].filter(Boolean).map((x, i) => <span key={i}>{i > 0 && ' · '}{x}</span>)}</div>
      {item.checks?.length > 0 && <div className="ts-checks">{item.checks.map((c: any) => <span key={c.label} className={`ts-check${c.ok ? '' : ' off'}`} title={c.ok ? 'Matches the file' : 'The file says something else than its days add up to'}>{c.ok ? '✓' : '✗'} {c.label}: {c.file}{c.ok ? '' : ` (days add up to ${c.counted})`}</span>)}</div>}
      {p.notes?.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18, color: 'var(--warn)' }}>{p.notes.map((n: string) => <li key={n}>{n}</li>)}</ul>}
    </div>
  );
}

type Row = { item: any; placement_id: string; approve: boolean; approver: string; approved_on: string; days: Day[]; working_days: number; show: boolean };

/** Import client timesheet files (Excel, CSV, PDF): read, check, choose who each is for, import (and approve, for admins). */
export function ImportTimesheets({ period, onClose, onDone }: { period: string; onClose: () => void; onDone: () => void }) {
  const isAdmin = getUser()?.role === 'admin';
  const [files, setFiles] = useState<File[]>([]);
  const [month, setMonth] = useState(period);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [results, setResults] = useState<any[] | null>(null);
  const a = useAction();
  const read = () => a.run(async () => {
    const fd = new FormData();
    fd.append('period', month);
    for (const f of files) fd.append('files', f, f.name);
    const r = await api('/timesheets/import/read', { form: fd });
    setRows(r.items.map((it: any) => ({ item: it, placement_id: String(it.match?.best?.placement_id ?? ''), approve: isAdmin && !it.error, approver: it.parsed?.manager ?? '',
      approved_on: new Date().toISOString().slice(0, 10), days: it.parsed?.days ?? [], working_days: it.working_days, show: false })));
  });
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs!.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const ready = (rows ?? []).filter((r) => !r.item.error && r.placement_id);
  const save = () => a.run(async () => {
    const items = ready.map((r) => {
      const p = r.item.parsed;
      return { filename: r.item.filename, path: r.item.path, format: p.format, placement_id: Number(r.placement_id), period_start: p.period_start, days: r.days, working_days: r.working_days,
        approve: isAdmin && r.approve, client_approver: r.approver, approved_on: r.approved_on,
        header: { client_employee_ref: p.employee_ref, project: p.project, client_manager: p.manager, leave_carry_in: p.leave?.carry_in, leave_allowed: p.leave?.allowed, leave_taken: p.leave?.taken, leave_lop: p.leave?.lop, leave_carry_out: p.leave?.carry_out } };
    });
    setResults((await api('/timesheets/import/apply', { body: { items } })).results);
    onDone();
  });
  return (
    <Modal title="Import client timesheets" onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      {!rows && <>
        <p className="small muted" style={{ marginTop: 0 }}>Excel, CSV or PDF timesheets as clients send them: a row per date with billed days, a task grid with hours per day, or a client&apos;s time-booking report. Each file is matched to a contractor on assignment by the name or employee ID inside it. Nothing is saved until you check and import.</p>
        <div className="form">
          <Field label="Timesheet files"><input type="file" multiple accept=".xlsx,.xls,.csv,.pdf" onChange={(e) => setFiles([...(e.target.files ?? [])])} /></Field>
          <Field label="Month" hint="Used only when a file does not say"><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        </div>
        <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!files.length} onClick={read}>Read {files.length || ''} file{files.length === 1 ? '' : 's'}</Button></div>
      </>}
      {rows && !results && <>
        {rows.map((r, i) => {
          const it = r.item;
          if (it.error) return <div key={i} className="import-file err"><b className="small">{it.filename}</b><div className="small">{it.error}</div></div>;
          const p = it.parsed;
          const chosen = it.everyone.find((x: any) => String(x.placement_id) === r.placement_id);
          const hourly = chosen?.rate_unit === 'hour';
          return (
            <div key={i} className="import-file">
              <div className="spread" style={{ alignItems: 'flex-start', gap: 12 }}>
                <div style={{ minWidth: 0 }}><b className="small">{it.filename}</b> <Badge tone="blue">{p.format_label}</Badge>
                  <div className="small muted">{new Date(p.period_start + 'T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</div></div>
                <button className="linklike small" onClick={() => set(i, { show: !r.show })}>{r.show ? 'Hide days' : 'See the days'}</button>
              </div>
              <div style={{ margin: '8px 0' }}><FileChecks item={it} /></div>
              <TotalsBar days={r.days} workingDays={r.working_days} hourly={hourly} />
              {r.show && <div style={{ maxHeight: 360, overflow: 'auto', marginBottom: 8 }}><TimesheetGrid days={r.days} hourly={hourly} onChange={(d) => set(i, { days: d })} /></div>}
              <div className="form" style={{ gridTemplateColumns: isAdmin ? '2fr 1fr 1.2fr 1fr' : '2fr 1fr' }}>
                <Field label="Contractor" hint={it.match?.best ? `Matched by ${it.match.best.by}` : 'Not matched: choose who this is for'}>
                  <select value={r.placement_id} onChange={(e) => set(i, { placement_id: e.target.value })}>
                    <option value="">Choose…</option>
                    {it.match?.candidates?.length > 0 && <optgroup label="Best matches">{it.match.candidates.map((c: any) => <option key={`c${c.placement_id}`} value={c.placement_id}>{c.full_name} · {c.client} · {c.role_title}</option>)}</optgroup>}
                    <optgroup label="Everyone on assignment that month">{it.everyone.map((c: any) => <option key={c.placement_id} value={c.placement_id}>{c.full_name} · {c.client} · {c.role_title}</option>)}</optgroup>
                  </select></Field>
                <Field label="Working days"><input type="number" min={1} max={31} step="0.5" value={r.working_days} onChange={(e) => set(i, { working_days: Number(e.target.value) })} /></Field>
                {isAdmin && <Field label="Approved at the client by"><input value={r.approver} onChange={(e) => set(i, { approver: e.target.value })} disabled={!r.approve} /></Field>}
                {isAdmin && <Field label="Approved on"><input type="date" value={r.approved_on} onChange={(e) => set(i, { approved_on: e.target.value })} disabled={!r.approve} /></Field>}
              </div>
              {chosen?.invoice_id && <Alert tone="bad">{chosen.full_name}&apos;s timesheet for this month is already invoiced: cancel the invoice first, or leave this file out.</Alert>}
              {!chosen?.invoice_id && chosen?.timesheet_status === 'approved' && <Alert tone="warn">{chosen.full_name}&apos;s timesheet for this month is already approved: importing replaces its days{isAdmin ? '' : ' (only an admin can)'}.</Alert>}
              {isAdmin && <label className="check-line"><input type="checkbox" checked={r.approve} onChange={(e) => set(i, { approve: e.target.checked })} /> The client has approved this timesheet: approve it now, ready to invoice</label>}
            </div>
          );
        })}
        <div className="modal-foot"><Button onClick={() => setRows(null)}>Back</Button>
          <Button kind="primary" busy={a.busy} disabled={!ready.length} onClick={save}>Import {ready.length} timesheet{ready.length === 1 ? '' : 's'}{isAdmin && ready.some((r) => r.approve) ? ` (${ready.filter((r) => r.approve).length} approved)` : ''}</Button></div>
      </>}
      {results && <>
        <div className="stack" style={{ gap: 6 }}>{results.map((r) => r.error
          ? <Alert key={r.filename} tone="bad">{r.filename}: {r.error}</Alert>
          : <div key={r.filename} className="import-file"><div className="spread"><span><b>{r.name}</b> <Badge>{r.status}</Badge> <span className="small muted">{r.days_worked} of {r.working_days} days · {r.hours} h · from {r.filename}</span></span><Link className="btn small" href={`/timesheets/${r.timesheet_id}`}>Open</Link></div></div>)}</div>
        <div className="modal-foot"><Button kind="primary" onClick={onClose}>Done</Button></div>
      </>}
    </Modal>
  );
}
