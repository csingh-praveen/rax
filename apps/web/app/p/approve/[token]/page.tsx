'use client';
import { use, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, useAction, useApi } from '@/lib/ui';
import { TimesheetGrid } from '@/components/TimesheetGrid';

/** Client approver page (opened from the approval email). */
export default function ApproveTimesheet({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { data, error, setData } = useApi(`/public/approve/${token}`);
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const a = useAction();
  if (error) return <div className="public"><Alert>{error}</Alert></div>;
  if (!data) return <div className="public"><Loading /></div>;
  const decide = (approve: boolean) => a.run(async () => setData(await api(`/public/approve/${token}`, { body: { approve, reason } })));
  return (
    <div className="public" style={{ maxWidth: 1000 }}>
      <Card title={`Timesheet approval · ${data.period_label}`} actions={<Badge>{data.status}</Badge>}>
        <Alert>{a.error}</Alert>
        <dl className="kv"><dt>Contractor</dt><dd>{data.full_name}</dd><dt>Role</dt><dd>{data.role_title}</dd><dt>Client</dt><dd>{data.client}</dd>
          <dt>Time</dt><dd><b>{data.rate_unit === 'hour' ? `${data.hours} hours${Number(data.ot_hours) ? ` + ${data.ot_hours} overtime` : ''}` : `${data.days_worked} of ${data.billable_days} working days`}</b></dd>
          {data.notes && <><dt>Notes</dt><dd>{data.notes}</dd></>}</dl>
        {data.days?.length > 0 && <details style={{ marginTop: 12 }}><summary className="small" style={{ cursor: 'pointer' }}>Day by day</summary><div style={{ marginTop: 8 }}><TimesheetGrid days={data.days} hourly={data.rate_unit === 'hour'} editable={false} compact /></div></details>}
        <div style={{ marginTop: 16 }}>
          {data.status !== 'submitted' ? <Alert tone={data.status === 'approved' ? 'good' : 'info'}>This timesheet is {data.status}. Thank you.</Alert> : rejecting ? (
            <div className="stack"><Field label="What needs fixing?"><input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></Field>
              <div className="row"><Button onClick={() => setRejecting(false)}>Back</Button><Button kind="danger" busy={a.busy} disabled={!reason} onClick={() => decide(false)}>Send back to contractor</Button></div></div>
          ) : <div className="row"><Button kind="primary" busy={a.busy} onClick={() => decide(true)}>Approve</Button><Button onClick={() => setRejecting(true)}>Reject</Button></div>}
        </div>
      </Card>
    </div>
  );
}
