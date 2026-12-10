'use client';
import { use, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useNav } from '@/lib/nav';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, Modal, Page, dateTime, inr, useAction, useApi } from '@/lib/ui';
import { TimesheetGrid, TotalsBar, dayTotals, fillWeekdays, type Day } from '@/components/TimesheetGrid';
import { FileChecks } from '@/components/TimesheetImport';
import { TimesheetCalendar } from '@/components/TimesheetCalendar';
import { applyPaid, monthAccount } from '@/lib/leave';
import { useRouter } from 'next/navigation';

const HEADER_KEYS = ['client_employee_ref', 'project', 'client_manager', 'notes', 'leave_carry_in', 'leave_allowed', 'leave_taken', 'leave_lop', 'leave_carry_out'] as const;

/** One contractor's month: header, leave balance, a row per day, totals; fill from a client file, save, submit, approve. */
export default function TimesheetFormPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload, setData } = useApi<any>(`/timesheets/${id}/form`, [id]);
  const [days, setDays] = useState<Day[] | null>(null);
  const [head, setHead] = useState<Record<string, any>>({});
  const [workingDays, setWorkingDays] = useState<string>('');
  const [source, setSource] = useState<any>(null);
  const [fileInfo, setFileInfo] = useState<any>(null);
  const [dirty, setDirty] = useState(false);
  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const fileRef = useRef<HTMLInputElement>(null);
  const role = getUser()?.role;
  const router = useRouter();
  const appNav = useNav();
  const nav = useApi<any>(`/timesheets/${id}/nav`, [id]);
  const [view, setView] = useState<'calendar' | 'list'>('calendar');
  const [over, setOver] = useState(false);
  const [lm, setLm] = useState<{ carry_in?: boolean; allowed?: boolean }>({});
  useEffect(() => { try { const v = localStorage.getItem('rax-ts-view'); if (v === 'list' || v === 'calendar') setView(v); } catch {} }, []);
  const pickView = (v: 'calendar' | 'list') => { setView(v); try { localStorage.setItem('rax-ts-view', v); } catch {} };
  const go = (to: { id?: number | null; period?: string }) => a.run(async () => {
    if (dirty && !confirm('You have unsaved changes on this timesheet. Leave without saving?')) return;
    if (to.id) { router.push(`/timesheets/${to.id}`); return; }
    const t = await api<any>('/timesheets/add', { body: { placement_id: nav.data.placement_id, period: to.period } });
    router.push(`/timesheets/${t.id}`);
  });

  // load (and reload after saving) into the editable state
  useEffect(() => {
    if (!data) return;
    setDays(data.days);
    setHead(Object.fromEntries(HEADER_KEYS.map((k) => [k, data[k] ?? (k === 'client_employee_ref' ? data.pl_employee_ref ?? '' : k === 'client_manager' ? data.client_approver ?? '' : '')])));
    setWorkingDays(String(Number(data.billable_days) || data.totals.working_days));
    setLm(data.leave?.month?.manual ?? {});
    setDirty(false); setSource(null);
  }, [data]);
  useEffect(() => { const h = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); }; window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h); }, [dirty]);

  if (error) return <Page title="Timesheet"><Alert>{error}</Alert></Page>;
  if (!data || !days) return <Page title="Timesheet"><Loading /></Page>;
  const hourly = data.rate_unit === 'hour';
  const can = data.can_edit;
  // paid leave from the contract: the month's account, worked out live; paid leave days are billed, LOP days are not
  const L = data.leave;
  const frozen = !!L?.month?.frozen;
  const autoCarry = Number(L?.month?.auto_carry_in ?? 0), autoAllowed = Number(L?.policy?.allowed ?? 0);
  const carryIn = lm.carry_in ? Number(head.leave_carry_in || 0) : autoCarry;
  const allowedNow = lm.allowed ? Number(head.leave_allowed || 0) : autoAllowed;
  const acct = L && !frozen ? monthAccount(days, carryIn, allowedNow, L.policy) : L?.month ?? null;
  const shown = L && !frozen && acct ? applyPaid(days, acct.paid) : days;
  const t = dayTotals(shown);
  const counted = t.working_days;
  const change = (d: Day[]) => { setDays(d); setDirty(true); if (Number(workingDays) === Number(data.totals.working_days) || !workingDays) setWorkingDays(String(dayTotals(d).working_days)); };
  const setH = (k: string) => (e: any) => { setHead({ ...head, [k]: e.target.value }); setDirty(true); };
  const body = () => ({ header: { ...head, ...(L ? { leave_manual: lm, leave_carry_in: lm.carry_in ? head.leave_carry_in : null, leave_allowed: lm.allowed ? head.leave_allowed : null } : {}) }, days: shown, working_days: Number(workingDays) || counted, source });
  const amount = hourly ? (t.hours + t.ot_hours * 1.5) * Number(data.bill_rate) : (Number(workingDays) || counted) ? (t.days_worked / (Number(workingDays) || counted)) * Number(data.bill_rate) : 0;
  const run = (path: string, extra: any, msg: string, after?: () => void) => a.run(async () => {
    const r = await api(path, { method: path.endsWith('/form') ? 'PUT' : 'POST', body: { ...body(), ...extra } });
    setData(r); setInfo(msg); setFileInfo(null); nav.reload(); after?.();
  });

  /** Fill the form from a client file: shows what the file says, nothing is saved until Save. */
  const readFile = (file: File) => a.run(async () => {
    const fd = new FormData();
    fd.append('period', data.period_start.slice(0, 7)); fd.append('timesheet_id', String(data.id)); fd.append('files', file, file.name);
    const r = (await api('/timesheets/import/read', { form: fd })).items[0];
    if (r.error) throw new Error(`${file.name}: ${r.error}`);
    if (r.same_month === false) throw new Error(`${file.name} is for ${r.parsed.period_start.slice(0, 7)}, not this month`);
    const p = r.parsed;
    setDays(p.days); setWorkingDays(String(r.working_days)); setDirty(true);
    setHead({ ...head, client_employee_ref: p.employee_ref ?? head.client_employee_ref, project: p.project ?? head.project, client_manager: p.manager ?? head.client_manager,
      ...(p.leave?.carry_in != null ? { leave_carry_in: p.leave.carry_in } : {}), ...(p.leave?.allowed != null ? { leave_allowed: p.leave.allowed } : {}), ...(p.leave?.taken != null ? { leave_taken: p.leave.taken } : {}),
      ...(p.leave?.lop != null ? { leave_lop: p.leave.lop } : {}), ...(p.leave?.carry_out != null ? { leave_carry_out: p.leave.carry_out } : {}) });
    setSource({ path: r.path, filename: r.filename, format: p.format });
    setFileInfo(r);
  });
  const leaveSuggest = () => {
    const taken = t.leave_days, lop = t.leave_unpaid;
    const out = head.leave_carry_in !== '' || head.leave_allowed !== '' ? Math.max(0, Number(head.leave_carry_in || 0) + Number(head.leave_allowed || 0) - (taken - lop)) : '';
    setHead({ ...head, leave_taken: taken, leave_lop: lop, leave_carry_out: out }); setDirty(true);
  };
  const month = new Date(data.period_start + 'T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  // the list as it was when this timesheet was opened from it; otherwise the list for this timesheet's month
  const backToList = () => {
    const listCrumb = appNav?.trail.find((c) => c.path === '/timesheets');
    router.push(listCrumb?.href && listCrumb.href.includes('period=') ? listCrumb.href : `/timesheets?period=${data.period_start.slice(0, 7)}`);
  };

  return (
    <Page title={`${data.full_name} · ${month}`} subtitle={<>{data.client} · {data.role_title} · billed {hourly ? 'by the hour' : 'by the month'}{data.invoice_number && <> · invoiced on <Link href={`/invoices/${data.invoice_id}`}>{data.invoice_number}</Link></>}</>}
      actions={<>
        <Button kind="ghost" onClick={backToList} title="Back to the Timesheets list as you left it">← Timesheets</Button>
        <a className="btn" href={fileUrl(`/timesheets/${data.id}/form.xlsx`)} title="Download in the daily layout, to print and sign">Excel</a>
        {role === 'admin' && !(data.invoice_id && data.invoice_status && !['draft', 'cancelled'].includes(data.invoice_status)) && <Button kind="danger" busy={a.busy} onClick={() => {
          if (!confirm(`Delete ${data.full_name}'s timesheet for ${month}${data.status === 'approved' ? ' (approved)' : ''}?${data.invoice_id ? ` It is taken off draft invoice ${data.invoice_number ?? ''}.` : ''} This cannot be undone.`)) return;
          a.run(async () => { await api(`/timesheets/${data.id}`, { method: 'DELETE' }); backToList(); });
        }}>Delete</Button>}
        {can && <><input ref={fileRef} type="file" hidden accept=".xlsx,.xls,.csv,.pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = ''; }} /></>}
      </>}>
      <Alert>{a.error}</Alert><Alert tone="good">{info}</Alert>
      {data.edit_problem && <Alert tone="info">{data.edit_problem}</Alert>}
      {nav.data && <div className="ts-nav">
        {(() => { const ms = nav.data.months; const k = ms.findIndex((m: any) => m.period === data.period_start.slice(0, 7)); return <>
          <Button small disabled={k <= 0} onClick={() => go(ms[k - 1])} title="Previous month">← {k > 0 ? monthName(ms[k - 1].period) : ''}</Button>
          <select value={data.period_start.slice(0, 7)} onChange={(e) => go(ms.find((m: any) => m.period === e.target.value))} aria-label="Month">
            {ms.map((m: any) => <option key={m.period} value={m.period}>{monthName(m.period)}{m.id ? ` · ${m.status}` : ' · not started'}</option>)}</select>
          <Button small disabled={k < 0 || k >= ms.length - 1} onClick={() => go(ms[k + 1])} title="Next month">{k >= 0 && k < ms.length - 1 ? monthName(ms[k + 1].period) : ''} →</Button>
        </>; })()}
        <span className="muted small" style={{ marginLeft: 8 }}>Contractor</span>
        <select value={data.id} onChange={(e) => go({ id: Number(e.target.value) })} aria-label="Contractor">
          {nav.data.others.map((o: any) => <option key={o.id} value={o.id}>{o.full_name} · {o.client} ({o.status})</option>)}</select>
      </div>}
      {can && <div className={`ts-drop${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) readFile(f); }}>
        <span className="ts-drop-icon" aria-hidden>⤓</span>
        <div style={{ flex: 1 }}><b>Fill from the client&apos;s timesheet</b><div className="small muted">Drop the Excel or PDF here, or choose it: daily timesheet (one row per date), task grid (hours per task per day), or the client&apos;s time booking report PDF. The days are filled in for you to check; nothing is saved until you click Save.</div></div>
        <Button busy={a.busy} onClick={() => fileRef.current?.click()}>Choose file</Button>
      </div>}
      {data.prefilled && can && <Alert tone="info">Not filled in yet: every weekday is shown as a full working day. Mark leave and holidays, or fill it from the client&apos;s file.</Alert>}
      {fileInfo && <Card title={<span className="row" style={{ gap: 8 }}>Read from {fileInfo.filename} <Badge tone="blue">{fileInfo.parsed.format_label}</Badge></span>}>
        <FileChecks item={fileInfo} />
        <p className="small muted" style={{ marginBottom: 0 }}>Check the days below, then save{data.can_approve ? ' or approve' : ''}. The file is kept with the timesheet as proof.</p>
      </Card>}

      <div className="row" style={{ alignItems: 'center', gap: 10, margin: '4px 0 12px' }}>
        <Badge>{data.status}</Badge>
        {data.approved_by && data.status === 'approved' && <span className="small muted">approved by {data.approved_by}{data.approved_at ? `, ${dateTime(data.approved_at)}` : ''}</span>}
        {data.rejection_reason && data.status === 'rejected' && <span className="small" style={{ color: 'var(--bad)' }}>sent back: {data.rejection_reason}</span>}
        {data.source_filename && <span className="small muted">from <a href={fileUrl(`/timesheets/${data.id}/source`)}>{data.source_filename}</a></span>}
        {!data.source_filename && data.attachment_path && <span className="small muted"><a href={fileUrl(`/timesheets/${data.id}/attachment`)}>proof file</a></span>}
        {dirty && <span className="small" style={{ color: 'var(--warn)' }}>● unsaved changes</span>}
      </div>

      <TotalsBar days={shown} workingDays={Number(workingDays) || counted} hourly={hourly} />

      <Card title="Days" pad={false} style={{ marginBottom: 16 }} actions={<span className="row" style={{ gap: 6 }}>
        <span className="tabs" style={{ margin: 0 }}><button className={view === 'calendar' ? 'tab active' : 'tab'} onClick={() => pickView('calendar')}>Calendar</button><button className={view === 'list' ? 'tab active' : 'tab'} onClick={() => pickView('list')}>Day list</button></span>
        {can && <Button small kind="ghost" onClick={() => change(fillWeekdays(days, hourly))} title="Every weekday as a full working day, weekends off">Fill weekdays</Button>}</span>}>
        {view === 'calendar' ? <TimesheetCalendar days={shown} onChange={can ? change : undefined} hourly={hourly} editable={can} leaveManaged={!!L} />
          : <TimesheetGrid days={shown} onChange={can ? change : undefined} hourly={hourly} editable={can} />}
      </Card>

      <div className="grid g2" style={{ marginBottom: 16 }}>
        <Card title="Details">
          <div className="form">
            <Field label="Client's employee ID"><input value={head.client_employee_ref ?? ''} onChange={setH('client_employee_ref')} disabled={!can} /></Field>
            <Field label="Approving manager (client)"><input value={head.client_manager ?? ''} onChange={setH('client_manager')} disabled={!can} /></Field>
            <Field label="Account / project" span={2}><input value={head.project ?? ''} onChange={setH('project')} disabled={!can} /></Field>
            <Field label="Working days in the month" hint={Number(workingDays) !== counted ? `The days add up to ${counted}; the client's figure is used to work out the month` : 'From the days: weekdays less holidays'}>
              <input type="number" min={1} max={31} step="0.5" value={workingDays} onChange={(e) => { setWorkingDays(e.target.value); setDirty(true); }} disabled={!can} /></Field>
            <Field label="Billable this month" hint={hourly ? 'Hours × rate, overtime at 1.5×' : 'Billable days ÷ working days × monthly rate'}><input value={Number(data.bill_rate) ? inr(Math.round(amount)) : '—'} disabled /></Field>
            <Field label="Notes" span={2}><input value={head.notes ?? ''} onChange={setH('notes')} disabled={!can} /></Field>
          </div>
        </Card>
        {L ? (
          <Card title="Paid leave" actions={<span className="small muted">{L.policy.allowed} a month{L.policy.carryForward ? `, accumulates${L.policy.carryMax != null ? ` up to ${L.policy.carryMax}` : ''}` : ', does not carry over'}</span>}>
            {frozen && <Alert tone="info">Invoiced: these are the figures it was billed with.</Alert>}
            <div className="leave-acct">
              <div><span>Accumulated (carried in)</span><b>{acct?.carry_in ?? carryIn}</b></div>
              <div><span>Allowed this month</span><b>{acct?.allowed ?? allowedNow}</b></div>
              <div><span>Comp-off earned</span><b>{acct?.comp_earned ?? 0}</b></div>
              <div><span>Available</span><b>{acct?.available ?? 0}</b></div>
              <div><span>Leave &amp; comp-off taken</span><b>{acct?.taken ?? 0}</b></div>
              <div className="paid"><span>Paid</span><b>{acct?.paid ?? 0}</b></div>
              <div className="lop"><span>Loss of pay (LOP)</span><b>{acct?.lop ?? 0}</b></div>
              <div><span>Carried forward</span><b>{acct?.carry_out ?? 0}</b></div>
            </div>
            {can && !frozen && <div className="form" style={{ marginTop: 12 }}>
              <Field label="Accumulated paid leave" hint={lm.carry_in ? `Typed in. Worked out: ${autoCarry}` : `Worked out from earlier months${L.opening ? ` (balance from ${monthName(L.opening)})` : ''}`}>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <input type="number" step="0.5" min={0} value={lm.carry_in ? head.leave_carry_in ?? '' : autoCarry} disabled={!lm.carry_in} onChange={setH('leave_carry_in')} />
                  <label className="check-line" style={{ whiteSpace: 'nowrap' }}><input type="checkbox" checked={!!lm.carry_in} onChange={(e) => { setLm({ ...lm, carry_in: e.target.checked }); if (e.target.checked) setHead({ ...head, leave_carry_in: String(autoCarry) }); setDirty(true); }} />Override</label>
                </div></Field>
              <Field label="Allowed this month" hint={lm.allowed ? `Typed in. Contract: ${autoAllowed}` : 'From the contract'}>
                <div className="row" style={{ flexWrap: 'nowrap' }}>
                  <input type="number" step="0.5" min={0} value={lm.allowed ? head.leave_allowed ?? '' : autoAllowed} disabled={!lm.allowed} onChange={setH('leave_allowed')} />
                  <label className="check-line" style={{ whiteSpace: 'nowrap' }}><input type="checkbox" checked={!!lm.allowed} onChange={(e) => { setLm({ ...lm, allowed: e.target.checked }); if (e.target.checked) setHead({ ...head, leave_allowed: String(autoAllowed) }); setDirty(true); }} />Override</label>
                </div></Field>
            </div>}
            <p className="small muted" style={{ marginBottom: 0 }}>Mark days as <b>Leave</b> or <b>Comp-off</b>; weekend or holiday work can earn a comp-off. Leave is paid while the balance lasts (comp-off days first), the rest is loss of pay and is not billed. Later months update when this one changes.</p>
          </Card>
        ) : (
        <Card title="Leave" actions={can && <Button small kind="ghost" onClick={leaveSuggest} title="Leave taken and LOP from the days; carry forward = carried in + allowed − paid leave">Work out from the days</Button>}>
          <div className="form" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            <Field label="Carried in"><input type="number" step="0.5" value={head.leave_carry_in ?? ''} onChange={setH('leave_carry_in')} disabled={!can} /></Field>
            <Field label="Allowed this month"><input type="number" step="0.5" value={head.leave_allowed ?? ''} onChange={setH('leave_allowed')} disabled={!can} /></Field>
            <Field label="Taken"><input type="number" step="0.5" value={head.leave_taken ?? ''} onChange={setH('leave_taken')} disabled={!can} /></Field>
            <Field label="Loss of pay (LOP)"><input type="number" step="0.5" value={head.leave_lop ?? ''} onChange={setH('leave_lop')} disabled={!can} /></Field>
            <Field label="Carried forward"><input type="number" step="0.5" value={head.leave_carry_out ?? ''} onChange={setH('leave_carry_out')} disabled={!can} /></Field>
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>{t.leave_days} leave day{t.leave_days === 1 ? '' : 's'} marked in the days{t.leave_unpaid ? `, ${t.leave_unpaid} not billed` : ''}. Set paid leave per month on the contract to have this worked out.</p>
        </Card>)}
      </div>


      {can && <div className="row sticky-actions" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        {['submitted', 'approved'].includes(data.status) && <Button kind="danger" onClick={() => setRejecting(true)}>{data.status === 'approved' ? 'Reopen' : 'Send back'}</Button>}
        <Button busy={a.busy} onClick={() => run(`/timesheets/${id}/form`, {}, 'Saved')}>Save</Button>
        {!['approved', 'submitted'].includes(data.status) && <Button busy={a.busy} onClick={() => run(`/timesheets/${id}/form/submit`, {}, 'Saved and sent to the client approver')} title="Save and email the client approver for approval">Submit for approval</Button>}
        {data.can_approve && <Button kind="primary" onClick={() => setApproving(true)}>{data.status === 'approved' ? 'Save and keep approved' : 'Approve'}</Button>}
      </div>}

      {approving && <ApproveModal data={data} defaultApprover={head.client_manager || data.client_approver || ''} totals={t} workingDays={Number(workingDays) || counted} hourly={hourly}
        onClose={() => setApproving(false)} onApprove={(v: any) => run(`/timesheets/${id}/form/approve`, v, `Approved: ${t.days_worked} billable day${t.days_worked === 1 ? '' : 's'}${hourly ? `, ${t.hours} h` : ''}. It can be invoiced now.`, () => setApproving(false))} busy={a.busy} />}
      {rejecting && <Modal title={data.status === 'approved' ? 'Reopen this timesheet' : 'Send back'} onClose={() => setRejecting(false)}>
        <RejectForm busy={a.busy} onCancel={() => setRejecting(false)} onSend={(reason: string) => a.run(async () => { setData(await api(`/timesheets/${id}/form/reject`, { body: { reason } })); setRejecting(false); setInfo('Sent back'); })} />
      </Modal>}
    </Page>
  );
}

function ApproveModal({ data, defaultApprover, totals, workingDays, hourly, onClose, onApprove, busy }: any) {
  const [by, setBy] = useState(defaultApprover);
  const [on, setOn] = useState(new Date().toISOString().slice(0, 10));
  return (
    <Modal title={`Approve ${data.full_name}'s timesheet`} onClose={onClose}>
      <p className="small" style={{ marginTop: 0 }}>{hourly ? <><b>{totals.hours} hours</b>{totals.ot_hours ? ` + ${totals.ot_hours} overtime` : ''}</> : <><b>{totals.days_worked} billable days</b> of {workingDays} working days</>}. Record who approved it at the client (it is not sent to them).</p>
      {totals.pending.length > 0 && <Alert tone="warn">{totals.pending.length} day(s) still pending at the client are not billed. Mark them “approved now” in the days first if the client has approved them.</Alert>}
      <div className="form">
        <Field label="Approved at the client by"><input value={by} onChange={(e) => setBy(e.target.value)} placeholder="e.g. the approving manager" /></Field>
        <Field label="Approved on"><input type="date" value={on} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setOn(e.target.value)} /></Field>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} onClick={() => onApprove({ client_approver: by, approved_on: on })}>Save and approve</Button></div>
    </Modal>
  );
}

function RejectForm({ busy, onCancel, onSend }: any) {
  const [reason, setReason] = useState('');
  return <>
    <Field label="Why"><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="e.g. 16 Nov is missing" /></Field>
    <div className="modal-foot"><Button onClick={onCancel}>Cancel</Button><Button kind="danger" busy={busy} disabled={!reason.trim()} onClick={() => onSend(reason)}>Send back</Button></div>
  </>;
}

const monthName = (p: string) => new Date(`${p}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
