'use client';
import { use, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, useAction, useApi } from '@/lib/ui';
import { TimesheetGrid, TotalsBar, dayTotals, fillWeekdays, type Day } from '@/components/TimesheetGrid';

/** Contractor-facing timesheet (opened from the WhatsApp / email reminder): one row per day. */
export default function TimesheetSubmit({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { data, error, setData } = useApi(`/public/timesheet/${token}`);
  const [days, setDays] = useState<Day[] | null>(null);
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [editing, setEditing] = useState(false);
  const a = useAction();
  useEffect(() => { if (data) { setDays(data.days); setNotes(data.notes ?? ''); } }, [data]);
  if (error) return <div className="public"><Alert>{error}</Alert></div>;
  if (!data || !days) return <div className="public"><Loading /></div>;
  const hourly = data.rate_unit === 'hour';
  const done = data.status === 'approved' || (data.status === 'submitted' && !editing);
  const t = dayTotals(days);
  const submit = () => a.run(async () => {
    const fd = new FormData();
    fd.append('days', JSON.stringify(days)); fd.append('notes', notes);
    if (file) fd.append('file', file, file.name);
    setData(await api(`/public/timesheet/${token}`, { form: fd })); setEditing(false);
  });
  return (
    <div className="public" style={{ maxWidth: 1000 }}>
      <Card title={`Timesheet · ${data.period_label}`} actions={<Badge>{data.status}</Badge>}>
        <p style={{ marginTop: 0 }}>Hi {data.full_name.split(' ')[0]}, please fill in your time for <b>{data.client}</b> ({data.role_title}). Mark leave and holidays; weekends are off unless you worked.</p>
        <Alert>{a.error}</Alert>
        {data.status === 'rejected' && <Alert tone="warn">Your approver sent this back: {data.rejection_reason}</Alert>}
        {done && <Alert tone="good">Thanks, your timesheet is {data.status}{data.status === 'submitted' ? ' and with your client approver' : ''}: {hourly ? `${data.hours} hours${Number(data.ot_hours) ? ` + ${data.ot_hours} overtime` : ''}` : `${data.days_worked} of ${data.billable_days} working days`}.
          {data.status === 'submitted' && data.editable && <> <button className="linklike" onClick={() => setEditing(true)}>Change it</button></>}</Alert>}
        <TotalsBar days={days} workingDays={t.working_days} hourly={hourly} />
        <TimesheetGrid days={days} onChange={done ? undefined : setDays} hourly={hourly} editable={!done} />
        {!done && <div className="stack" style={{ marginTop: 12 }}>
          <div className="row"><Button small kind="ghost" onClick={() => setDays(fillWeekdays(days, hourly))}>Fill every weekday as a full day</Button></div>
          <div className="form">
            <Field label="Client timesheet / proof (optional)"><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
            <Field label="Notes"><input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          </div>
          <Button kind="primary" busy={a.busy} onClick={submit}>Submit timesheet ({hourly ? `${t.hours} h` : `${t.days_worked} days`})</Button>
        </div>}
      </Card>
    </div>
  );
}
