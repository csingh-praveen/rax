'use client';
import { useEffect, useState } from 'react';
import { api, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, Modal, Page, useAction, useApi, useForm } from '@/lib/ui';

const FIELDS: [string, string, string?][] = [
  ['company_name', 'Company name'], ['company_gstin', 'Company GSTIN'], ['company_state_code', 'GST state code', 'e.g. 29 for Karnataka'], ['company_address', 'Address'],
  ['invoice_prefix', 'Invoice prefix'], ['gst_rate', 'GST rate (%)'], ['sac_code', 'SAC code', 'Confirm with your CA'], ['min_margin_pct', 'Minimum margin (%)', 'Offers below this need account manager approval'],
  ['default_tds_pct', 'Default TDS on payouts (%)', 'Confirm the section and rate with your CA'], ['timesheet_due_day', 'Remind contractors from (days before month end)'], ['escalate_after_days', 'Escalate overdue timesheets after (days)'],
  ['bank_name', 'Bank name (on invoices)'], ['bank_account', 'Bank account (on invoices)'], ['bank_ifsc', 'IFSC (on invoices)'],
];

export default function SettingsPage() {
  const { data, error, reload } = useApi('/settings');
  const users = useApi<any[]>('/users');
  const f = useForm<any>({});
  const a = useAction();
  const [saved, setSaved] = useState(false);
  const [newUser, setNewUser] = useState(false);
  const isAdmin = getUser()?.role === 'admin';
  useEffect(() => { if (data) f.setV(data.company); }, [data]); // eslint-disable-line
  if (error) return <Page title="Settings"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Settings"><Loading /></Page>;
  const integ = data.integrations;
  return (
    <Page title="Settings" subtitle="Company, billing rules, integrations, users and message templates">
      <div className="grid g2">
        <Card title="Company & billing rules" actions={isAdmin && <Button kind="primary" small busy={a.busy} onClick={() => a.run(async () => {
          const num = ['gst_rate', 'min_margin_pct', 'default_tds_pct', 'timesheet_due_day', 'escalate_after_days'];
          await api('/settings', { method: 'PUT', body: Object.fromEntries(Object.entries(f.v).map(([k, v]) => [k, num.includes(k) ? Number(v) : v])) }); setSaved(true); reload(); })}>Save</Button>}>
          <Alert>{a.error}</Alert>{saved && <Alert tone="good">Saved</Alert>}
          <div className="form">{FIELDS.map(([k, l, h]) => <Field key={k} label={l} hint={h}><input value={f.v[k] ?? ''} onChange={f.set(k)} disabled={!isAdmin} /></Field>)}</div>
        </Card>
        <div className="stack">
          <Card title="Integrations">
            <table className="t"><tbody>
              {[['llm', 'AI resume parsing & rewriting', 'ANTHROPIC_API_KEY'], ['whatsapp', 'WhatsApp Cloud API', 'WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID'], ['sms', 'SMS (MSG91, DLT templates)', 'MSG91_AUTH_KEY, SMS_FLOWS'], ['email', 'Email (SMTP)', 'SMTP_HOST, SMTP_USER, SMTP_PASS'], ['googleDrive', 'Google Drive import', 'GOOGLE_SERVICE_ACCOUNT_FILE']].map(([k, l, env]) => (
                <tr key={k}><td>{l}<div className="small muted mono">{env}</div></td><td><Badge tone={integ[k] ? 'green' : 'gray'}>{integ[k] ? 'connected' : 'not configured'}</Badge></td></tr>))}
            </tbody></table>
            <p className="small muted" style={{ marginBottom: 0 }}>Integrations are configured with environment variables on the API server. Until a channel is configured, its messages are logged as “simulated”. The resume parser works without AI using rules; AI improves accuracy on unusual layouts.</p>
          </Card>
          <Card title="Users" actions={isAdmin && <Button small onClick={() => setNewUser(true)}>Add user</Button>} pad={false}>
            <table className="t"><tbody>{(users.data ?? []).map((u) => <tr key={u.id}><td>{u.name}<div className="small muted">{u.email}</div></td><td><Badge tone="blue">{u.role}</Badge></td></tr>)}</tbody></table>
          </Card>
          <Card title="WhatsApp / SMS templates" pad={false}>
            <p className="small muted" style={{ padding: '10px 16px 0', margin: 0 }}>Register these as Utility templates in Meta Business Manager (and on your DLT portal for SMS) using the names below.</p>
            <table className="t"><tbody>{data.templates.map((t: any) => <tr key={t.key}><td className="mono">{t.whatsapp_template}</td><td className="small">{t.text}</td></tr>)}</tbody></table>
          </Card>
        </div>
      </div>
      {newUser && <UserForm onClose={() => setNewUser(false)} onSaved={() => { setNewUser(false); users.reload(); }} />}
    </Page>
  );
}

function UserForm({ onClose, onSaved }: any) {
  const f = useForm({ name: '', email: '', role: 'recruiter', phone: '', password: '' }); const a = useAction();
  return <Modal title="Add user" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Name"><input value={f.v.name} onChange={f.set('name')} /></Field><Field label="Email"><input value={f.v.email} onChange={f.set('email')} /></Field>
    <Field label="Role"><select value={f.v.role} onChange={f.set('role')}><option value="recruiter">Recruiter</option><option value="account_manager">Account manager</option><option value="hr_ops">HR / delivery ops</option><option value="finance">Finance</option><option value="admin">Admin</option></select></Field>
    <Field label="Temporary password"><input value={f.v.password} onChange={f.set('password')} /></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.email || f.v.password.length < 8} onClick={() => a.run(async () => { await api('/users', { body: f.v }); onSaved(); })}>Create user</Button></div></Modal>;
}
