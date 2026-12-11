'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, Modal, Page, useAction, useApi, useForm } from '@/lib/ui';

const FIELDS: [string, string, string?][] = [
  ['company_name', 'Company name', 'Trade name, as printed on invoices'], ['company_legal_name', 'Legal name', 'Exactly as on your GST registration (used for e-invoices)'], ['company_gstin', 'Company GSTIN'], ['company_pan', 'Company PAN', 'Defaults to the PAN inside the GSTIN'], ['company_state_code', 'GST state code', 'e.g. 29 for Karnataka'], ['company_address', 'Address', 'Building and street'],
  ['company_city', 'City'], ['company_pincode', 'PIN code', 'Must be in your GST state, or the IRP rejects e-invoices'], ['company_phone', 'Phone (optional)'], ['company_email', 'Billing email (optional)'],
  ['invoice_prefix', 'Invoice prefix', 'e.g. SD'], ['invoice_number_format', 'Invoice number format', '{prefix}/{fy_short}/{seq:3} gives SD/26-27/038. Also {fy} = 2026-27'],
  ['invoice_next_seq', 'Next invoice number', 'Optional: continue from your old series, e.g. 39'],
  ['gst_rate', 'GST rate (%)'], ['sac_code', 'SAC code', 'Confirm with your CA'], ['service_description', 'Service description (on invoices)'], ['min_margin_pct', 'Minimum margin (%)', 'Offers below this need account manager approval'],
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
          await api('/settings', { method: 'PUT', body: Object.fromEntries(Object.entries(f.v).filter(([k]) => k !== 'einvoice_method' && k !== 'einvoice_auto_on_issue').map(([k, v]) => [k, num.includes(k) ? Number(v) : k === 'invoice_next_seq' ? (v ? Number(v) : null) : v])) }); setSaved(true); reload(); })}>Save</Button>}>
          <Alert>{a.error}</Alert>{saved && <Alert tone="good">Saved</Alert>}
          <div className="form">{FIELDS.map(([k, l, h]) => <Field key={k} label={l} hint={h}><input value={f.v[k] ?? ''} onChange={f.set(k)} disabled={!isAdmin} /></Field>)}
            <Field label="GST e-invoicing" hint="Prepare INV-01 JSON for the IRP and print the IRN and QR on invoices"><select value={f.v.einvoice_enabled ?? 'yes'} onChange={f.set('einvoice_enabled')} disabled={!isAdmin}>
              <option value="yes">On</option><option value="no">Off</option></select></Field>
            <Field label="Annual turnover ₹10 crore or more?" hint="Then the IRP refuses invoices older than 30 days, and the app blocks them"><select value={f.v.einvoice_30_day_limit ?? 'no'} onChange={f.set('einvoice_30_day_limit')} disabled={!isAdmin}>
              <option value="no">No (warn only)</option><option value="yes">Yes (30-day limit applies)</option></select></Field>
            <Field label="e-Invoice schema version" hint="1.1 today; change only when the GSTN asks for a newer version"><input value={f.v.einvoice_schema_version ?? '1.1'} onChange={f.set('einvoice_schema_version')} disabled={!isAdmin} /></Field>
            <Field label="Invoice per" hint="Clients can override this"><select value={f.v.invoice_grouping ?? 'per_contractor'} onChange={f.set('invoice_grouping')} disabled={!isAdmin}>
              <option value="per_contractor">Contractor (one invoice each)</option><option value="per_po">Client PO (all contractors together)</option></select></Field>
          </div>
        </Card>
        <div className="stack">
          <InvoiceTemplates canEdit={isAdmin || getUser()?.role === 'finance'} />
          <ResumeTemplate canEdit={getUser()?.role !== 'finance'} />
          <AiUse canEdit={isAdmin} />
          {(f.v.einvoice_enabled ?? 'yes') !== 'no' && <EInvoiceConnection canEdit={isAdmin} />}
          <Card title="Integrations">
            <table className="t"><tbody>
              {[['llm', 'AI resume parsing & rewriting', 'ANTHROPIC_API_KEY'], ['whatsapp', 'WhatsApp Cloud API', 'WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID'], ['sms', 'SMS (MSG91, DLT templates)', 'MSG91_AUTH_KEY, SMS_FLOWS'], ['email', 'Email (SMTP)', 'SMTP_HOST, SMTP_USER, SMTP_PASS'], ['googleDrive', 'Google Drive import', 'GOOGLE_SERVICE_ACCOUNT_FILE'], ['einvoiceApi', 'GST e-invoice API (GSP / IRP)', 'EINV_MODE, EINV_BASE_URL, EINV_CLIENT_ID …']].map(([k, l, env]) => (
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

function InvoiceTemplates({ canEdit }: { canEdit: boolean }) {
  const { data, error, reload } = useApi('/invoice-templates');
  const [upload, setUpload] = useState(false);
  const [help, setHelp] = useState(false);
  const a = useAction();
  return (
    <Card title="Invoice templates" actions={<>{canEdit && <Button small onClick={() => setUpload(true)}>Upload template</Button>}<Button small kind="ghost" onClick={() => setHelp(!help)}>{help ? 'Hide' : 'Placeholders'}</Button></>} pad={false}>
      <Alert>{error ?? a.error}</Alert>
      <p className="small muted" style={{ padding: '10px 16px 0', margin: 0 }}>Every invoice is generated from the <b>master</b> Excel template. A client set to another template on its client page uses that one instead.</p>
      {data && <table className="t"><tbody>{data.templates.map((t: any) => (
        <tr key={t.id}>
          <td><b>{t.name}</b> {t.is_master && <Badge tone="green">master</Badge>}
            <div className="small muted">{t.is_master ? 'All clients without their own template' : t.clients.length ? `Used by ${t.clients.map((c: any) => c.name).join(', ')}` : 'Not assigned to a client yet'}</div>
            {t.warnings?.map((w: string) => <div key={w} className="small" style={{ color: 'var(--warn, #b45309)' }}>{w}</div>)}</td>
          <td><div className="row" style={{ justifyContent: 'flex-end' }}>
            <a className="btn small" href={fileUrl(`/invoice-templates/${t.id}/file`)}>Template</a>
            <a className="btn small" href={fileUrl(`/invoice-templates/${t.id}/sample`)}>Sample</a>
            {canEdit && !t.is_master && <Button small onClick={() => a.run(async () => { await api(`/invoice-templates/${t.id}/master`, { body: {} }); reload(); })}>Make master</Button>}
            {canEdit && !t.is_master && !t.built_in && <Button small kind="danger" onClick={() => confirm(`Delete “${t.name}”? Clients using it go back to the master template.`) && a.run(async () => { await api(`/invoice-templates/${t.id}`, { method: 'DELETE' }); reload(); })}>Delete</Button>}
          </div></td>
        </tr>))}</tbody></table>}
      {help && data && <div style={{ padding: '0 16px 12px' }}>
        <p className="small">To make your own: download the master, edit it in Excel (logo, layout, wording, terms) and keep the <span className="mono">{'{{placeholders}}'}</span> where values go. Put <span className="mono">{'{{line.…}}'}</span> fields in the first row of the line table; blank rows under it are extra line slots and RAX adds rows when there are more contractors. Formulas such as totals keep working.</p>
        <table className="t"><tbody>{data.placeholders.map((p: any) => <tr key={p.key}><td className="mono small">{p.key.split(' / ').map((k: string) => `{{${k}}}`).join(' ')}</td><td className="small">{p.label}</td></tr>)}</tbody></table>
      </div>}
      {upload && <UploadTemplate onClose={() => setUpload(false)} onSaved={() => { setUpload(false); reload(); }} />}
    </Card>
  );
}

/** How e-invoices are registered: portal upload (free, the default) or the API connection. */
function EInvoiceConnection({ canEdit }: { canEdit: boolean }) {
  const { data: c, reload } = useApi<any>('/einvoice/connection');
  const t = useAction();
  const [result, setResult] = useState<string | null>(null);
  if (!c) return null;
  const api_ = c.method === 'api';
  const setMethod = (m: string) => t.run(async () => { setResult(null); await api('/settings', { method: 'PUT', body: { einvoice_method: m } }); reload(); });
  const ENV = [['EINV_MODE', 'sandbox while testing, then live'], ['EINV_BASE_URL', 'API address from your GSP or the IRP'], ['EINV_CLIENT_ID', 'from the GSP / e-invoice portal'], ['EINV_CLIENT_SECRET', ''], ['EINV_USERNAME', 'API user created on the e-invoice portal'], ['EINV_PASSWORD', ''], ['EINV_PUBLIC_KEY_FILE', 'the portal\'s public key (.pem)']];
  const connection = <>
    {c.configured ? <>
      <p className="small" style={{ marginTop: 0 }}><Badge tone={c.mode === 'live' ? 'green' : 'amber'}>{c.mode === 'live' ? 'Live' : 'Sandbox'}</Badge> GSTIN <span className="mono">{c.gstin}</span> · user <span className="mono">{c.username}</span> · <span className="mono">{c.base_url}</span></p>
      <Button small busy={t.busy} onClick={() => t.run(async () => { setResult(null); const r = await api('/einvoice/connection/test', { method: 'POST' }); setResult(`Signed in as ${c.username} for GSTIN ${r.gstin}. Session valid until ${new Date(r.token_valid_until).toLocaleTimeString('en-IN')}.`); reload(); })}>Test connection</Button>
    </> : <>
      <p className="small" style={{ marginTop: 0 }}>To register invoices from the app later (after moving to a server with a fixed IP, or if volumes grow), get API access through Clear IRP / Cygnet IRP or a GSP, add these to <span className="mono">.env</span> and restart:</p>
      <table className="t"><tbody>{ENV.map(([k, h]) => <tr key={k}><td className="mono small">{k}</td><td className="small muted">{h}</td><td>{c.missing.includes(k) ? <Badge tone="gray">missing</Badge> : <Badge tone="green">set</Badge>}</td></tr>)}</tbody></table>
    </>}
  </>;
  return (
    <Card title={<span className="row" style={{ gap: 8 }}>GST e-invoicing method <Badge tone={api_ ? 'blue' : 'green'}>{api_ ? 'API connection' : 'Portal upload · free'}</Badge></span>}>
      <Alert>{t.error}</Alert><Alert tone="good">{result}</Alert>
      <Field label="Register IRNs by" hint={c.configured ? 'Switch any time; nothing else changes' : 'The API connection can be chosen once it is set up (below)'}>
        <select value={c.method} disabled={!canEdit || t.busy} onChange={(ev) => setMethod(ev.target.value)}>
          <option value="portal">Portal upload: download JSON, upload on the IRP, import the result (free)</option>
          <option value="api" disabled={!c.configured}>API connection: register from the app{c.configured ? '' : ' (not set up)'}</option>
        </select></Field>
      {!api_ ? <>
        <p className="small" style={{ margin: '4px 0 6px' }}><b>Each month, before sending invoices to clients:</b></p>
        <ol className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
          <li>Issue the month's invoices.</li>
          <li><Link href="/invoices">Invoices</Link>: tick the ones not registered and click <b>Download e-invoice JSON</b> (one file for all).</li>
          <li>On <span className="mono">einvoice1.gst.gov.in</span>: <b>e-Invoice → Bulk Upload</b>, upload the file, then download the result.</li>
          <li>Back on Invoices: <b>Import IRP response</b> with that file. IRNs and QR codes are saved and print on the invoices.</li>
        </ol>
        <details style={{ marginTop: 12 }}><summary className="small muted" style={{ cursor: 'pointer' }}>API connection (optional, for later){c.configured ? ' · set up' : ''}</summary><div style={{ marginTop: 8 }}>{connection}</div></details>
      </> : <>
        <p className="small" style={{ marginTop: 4 }}>Invoices are registered on the IRP from the app: <b>Generate IRN</b> on an invoice, or several at once from the Invoices list. The portal upload stays available on each invoice under <b>Manual…</b>.</p>
        {connection}
        <Field label="When an invoice is issued" hint="If registering fails, the invoice stays issued and you can retry from it">
          <select value={c.auto_on_issue ? 'yes' : 'no'} disabled={!canEdit} onChange={(ev) => t.run(async () => { await api('/settings', { method: 'PUT', body: { einvoice_auto_on_issue: ev.target.value } }); reload(); })}>
            <option value="no">Register the IRN when I click Generate IRN</option><option value="yes">Register the IRN automatically</option></select></Field>
        {c.mode !== 'live' && <p className="small muted" style={{ marginBottom: 0 }}>Sandbox IRNs are for testing only. When testing is done, set <span className="mono">EINV_MODE=live</span> with your production details and restart.</p>}
      </>}
    </Card>
  );
}

function AiUse({ canEdit }: { canEdit: boolean }) {
  const { data, error, reload } = useApi<any>('/settings/ai');
  const a = useAction();
  const set = (on_import: boolean) => a.run(async () => { await api('/settings/ai', { method: 'PUT', body: { on_import } }); reload(); });
  return (
    <Card title="AI (Anthropic credits)">
      <Alert>{error ?? a.error}</Alert>
      <p className="small" style={{ marginTop: 0 }}>RAX does all of its work with built-in rules: reading resumes, finding and judging duplicates, merging job histories, spotting junk, placing people in roles,
        writing profiles, search strings and client resumes. AI is never used unless you press a button marked <b>(credits)</b>{data?.on_import ? ', or during imports as set below' : ''}.</p>
      {data && !data.key_configured && <div className="small muted">No Anthropic key in the .env file, so no AI is used at all.</div>}
      {data?.key_configured && <label className="row small"><input type="checkbox" style={{ width: 'auto' }} disabled={!canEdit || a.busy} checked={!!data.on_import} onChange={(e) => set(e.target.checked)} />
        Also use AI while importing: read every resume with AI and have AI check new duplicates and junk (costs credits on every file)</label>}
    </Card>
  );
}

function ResumeTemplate({ canEdit }: { canEdit: boolean }) {
  const { data, error, reload } = useApi('/resume-template');
  const file = useRef<HTMLInputElement>(null);
  const a = useAction();
  const upload = (f?: File) => f && a.run(async () => { const fd = new FormData(); fd.append('file', f); await api('/resume-template', { form: fd }); reload(); });
  return (
    <Card title="Resume template (Word)" actions={canEdit && <>
      <input ref={file} type="file" accept=".docx" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
      <Button small busy={a.busy} onClick={() => file.current?.click()}>Upload template</Button>
      {data?.custom && <Button small kind="ghost" onClick={() => confirm('Go back to the built-in Vermis template?') && a.run(async () => { await api('/resume-template', { method: 'DELETE' }); reload(); })}>Use built-in</Button>}</>}>
      <Alert>{error ?? a.error}</Alert>
      <p className="small" style={{ marginTop: 0 }}>Exported resumes use <b>{data?.filename ?? '…'}</b>{data?.custom ? ' (uploaded)' : ''}.
        The template gives the page set-up, header and logo, fonts and styles. RAX writes the resume body in the same layout: name, title, summary, key achievements, skills table, experience with projects, education, certifications.</p>
      <div className="row"><a className="btn small" href={fileUrl('/resume-template/file')}>Download template</a><a className="btn small" href={fileUrl('/resume-template/sample')}>Sample resume</a></div>
    </Card>
  );
}

function UploadTemplate({ onClose, onSaved }: any) {
  const [name, setName] = useState('');
  const [master, setMaster] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const a = useAction();
  const [result, setResult] = useState<any>(null);
  return <Modal title="Upload invoice template" onClose={onClose}><Alert>{a.error}</Alert>
    {result ? <>
      <Alert tone="good">Uploaded “{result.name}” with {result.placeholders.fields.length} fields and {result.placeholders.lineFields.length} line fields.</Alert>
      {result.warnings.map((w: string) => <Alert key={w}>{w}</Alert>)}
      <p className="small">Assign it to a client from the client&apos;s Edit form{master ? '' : ', or make it the master here'}.</p>
      <div className="modal-foot"><Button kind="primary" onClick={onSaved}>Done</Button></div>
    </> : <>
      <div className="form">
        <Field label="Name" span={2}><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Successive Technologies format" /></Field>
        <Field label="Excel file (.xlsx)" span={2}><input ref={file} type="file" accept=".xlsx" /></Field>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={master} onChange={(e) => setMaster(e.target.checked)} style={{ width: 'auto' }} /> Make this the master template</label>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => {
        const f = file.current?.files?.[0]; if (!f) throw new Error('Choose an .xlsx file');
        const fd = new FormData(); fd.append('name', name); fd.append('make_master', String(master)); fd.append('file', f);
        setResult(await api('/invoice-templates', { form: fd }));
      })}>Upload</Button></div>
    </>}
  </Modal>;
}
