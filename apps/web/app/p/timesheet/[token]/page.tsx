'use client';
import { use, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, useAction, useApi } from '@/lib/ui';

/** Contractor-facing timesheet submission (opened from the WhatsApp / email reminder). */
export default function TimesheetSubmit({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { data, error, setData } = useApi(`/public/timesheet/${token}`);
  const [hours, setHours] = useState(''); const [ot, setOt] = useState('0'); const [days, setDays] = useState(''); const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const a = useAction();
  if (error) return <div className="public"><Alert>{error}</Alert></div>;
  if (!data) return <div className="public"><Loading /></div>;
  const hourly = data.rate_unit === 'hour';
  const done = ['submitted', 'approved'].includes(data.status);
  const submit = () => a.run(async () => {
    const fd = new FormData();
    if (hourly) { fd.append('hours', hours); fd.append('ot_hours', ot || '0'); } else fd.append('days_worked', days);
    fd.append('notes', notes);
    if (file) fd.append('file', file, file.name);
    setData({ ...(await api(`/public/timesheet/${token}`, { form: fd })), period_label: data.period_label });
  });
  return (
    <div className="public">
      <Card title={`Timesheet · ${data.period_label}`} actions={<Badge>{data.status}</Badge>}>
        <p style={{ marginTop: 0 }}>Hi {data.full_name.split(' ')[0]}, please submit your time for <b>{data.client}</b> ({data.role_title}).</p>
        <Alert>{a.error}</Alert>
        {data.status === 'rejected' && <Alert tone="warn">Your approver sent this back: {data.rejection_reason}</Alert>}
        {done ? <Alert tone="good">Thanks, your timesheet is {data.status}{data.status === 'submitted' ? ' and with your client approver' : ''}. {hourly ? `${data.hours} hours${Number(data.ot_hours) ? ` + ${data.ot_hours} overtime` : ''}` : `${data.days_worked} of ${data.billable_days} days`}.</Alert> : (
          <div className="stack">
            {hourly ? <div className="form"><Field label="Hours worked"><input type="number" value={hours} onChange={(e) => setHours(e.target.value)} /></Field><Field label="Overtime hours"><input type="number" value={ot} onChange={(e) => setOt(e.target.value)} /></Field></div>
              : <Field label={`Days worked (${data.billable_days} working days this month)`}><input type="number" step="0.5" value={days} onChange={(e) => setDays(e.target.value)} /></Field>}
            <Field label="Client timesheet / proof (optional)"><input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
            <Field label="Notes (leave, holidays…)"><input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            <Button kind="primary" busy={a.busy} disabled={hourly ? !hours : !days} onClick={submit}>Submit timesheet</Button>
          </div>)}
      </Card>
    </div>
  );
}
