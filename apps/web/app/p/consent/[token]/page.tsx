'use client';
import { use, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Button, Card, Field, Loading, useAction, useApi } from '@/lib/ui';

/** Candidate consent & profile confirmation page (DPDP), opened from the consent message. */
export default function Consent({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { data, error } = useApi(`/public/consent/${token}`);
  const [v, setV] = useState({ email: '', phone: '', city: '', whatsapp_opt_in: true });
  const [done, setDone] = useState<string | null>(null);
  const a = useAction();
  useEffect(() => { if (data) setV((s) => ({ ...s, email: data.email ?? '', phone: data.phone ?? '', city: data.city ?? '' })); }, [data]);
  if (error) return <div className="public"><Alert>{error}</Alert></div>;
  if (!data) return <div className="public"><Loading /></div>;
  const send = (decision: 'give' | 'withdraw') => a.run(async () => { await api(`/public/consent/${token}`, { body: { decision, ...v } }); setDone(decision); });
  return (
    <div className="public">
      <Card title={`${data.company}: your profile`}>
        {done ? <Alert tone="good">{done === 'give' ? 'Thank you. Your details are confirmed and you will hear about matching contract roles.' : 'Done. We have stopped contacting you and will delete your data.'}</Alert> : (
          <div className="stack">
            <p style={{ margin: 0 }}>Hi {data.full_name.split(' ')[0]}, {data.company} holds your profile{data.current_designation ? ` (${data.current_designation}${data.current_org ? ` at ${data.current_org}` : ''})` : ''} to match you with IT contract roles. Please confirm your details and choose whether we may keep and use them.</p>
            <Alert>{a.error}</Alert>
            <div className="form">
              <Field label="Email"><input value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
              <Field label="Mobile"><input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
              <Field label="Current city"><input value={v.city} onChange={(e) => setV({ ...v, city: e.target.value })} /></Field>
            </div>
            <label className="row small"><input type="checkbox" checked={v.whatsapp_opt_in} onChange={(e) => setV({ ...v, whatsapp_opt_in: e.target.checked })} /> Send me interview and timesheet updates on WhatsApp</label>
            <div className="row"><Button kind="primary" busy={a.busy} onClick={() => send('give')}>I agree, keep my profile</Button><Button kind="danger" busy={a.busy} onClick={() => send('withdraw')}>Delete my data</Button></div>
          </div>)}
      </Card>
    </div>
  );
}
