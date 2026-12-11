'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, fileUrl, getToken } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, Modal, Tabs, date, dateTime, useAction, useApi } from '@/lib/ui';

export const EINV_BADGE: Record<string, [string, string]> = {
  registered: ['green', 'e-Invoice registered'],
  exported: ['amber', 'JSON downloaded, IRN pending'],
  cancelled: ['red', 'IRN cancelled'],
};

type Problem = { id: number; number: string; errors: { field: string; message: string; fix?: string }[] };

/** Downloads the INV-01 JSON. Resolves with the problems instead when any invoice is not ready. */
export async function downloadEInvoiceJson(ids: number[]): Promise<{ problems?: Problem[]; error?: string }> {
  const res = await fetch(`/api/einvoice/json?ids=${ids.join(',')}`, { headers: { authorization: `Bearer ${getToken() ?? ''}` } });
  if (!res.ok) { const b = await res.json().catch(() => ({})); return { problems: b.problems, error: b.error ?? `Download failed (${res.status})` }; }
  const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name ? decodeURIComponent(name) : 'e-invoice.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return {};
}

const fixLink = (fix: string | undefined, clientId?: number) =>
  fix === 'settings' ? <Link href="/settings">Fix in Settings</Link> : fix === 'client' && clientId ? <Link href={`/clients/${clientId}`}>Edit the client</Link> : null;

export function ProblemList({ problems, clientId }: { problems: Problem[]; clientId?: number }) {
  return <div className="stack" style={{ gap: 6 }}>{problems.map((p) => <div key={p.id}>
    {problems.length > 1 && <b className="mono">{p.number}</b>}
    <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{p.errors.map((e, i) => <li key={i} className="small">{e.message} {fixLink(e.fix, clientId)}</li>)}</ul>
  </div>)}</div>;
}

/** The e-invoice panel on an invoice: readiness check, JSON download, IRN entry or import, QR, cancellation. */
export function EInvoiceCard({ invoiceId, clientId, invoiceStatus, onChanged }: { invoiceId: number; clientId: number; invoiceStatus: string; onChanged: () => void }) {
  const { data: e, error, reload } = useApi(`/invoices/${invoiceId}/einvoice`, [invoiceId, invoiceStatus]);
  const [modal, setModal] = useState<null | 'record' | 'cancel'>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const a = useAction();
  if (error) return <Card title="GST e-Invoice"><Alert>{error}</Alert></Card>;
  if (!e) return <Card title="GST e-Invoice"><Loading /></Card>;
  if (!e.enabled) return null;
  const changed = () => { reload(); onChanged(); };
  const badge = e.einv_status ? EINV_BADGE[e.einv_status] : ['gray', 'Not registered'];
  const errors = e.check?.errors ?? [], warnings = e.check?.warnings ?? [];
  const canCancel = e.einv_status === 'registered' && e.cancel_by && new Date(e.cancel_by) > new Date();
  const overdue = !e.irn && e.report_by && new Date(e.report_by + 'T23:59:59+05:30') < new Date();
  return (
    <Card title={<span className="row" style={{ gap: 8 }}>GST e-Invoice <Badge tone={badge[0]}>{badge[1]}</Badge>{e.api_mode === 'sandbox' && <span title="Connected to the e-invoice sandbox: IRNs from here are test IRNs, not valid on real invoices"><Badge tone="amber">Sandbox</Badge></span>}</span>}
      actions={<div className="row" style={{ gap: 6 }}>
        {e.api && e.einv_status !== 'registered' && e.einv_status !== 'cancelled' && invoiceStatus !== 'draft' && invoiceStatus !== 'cancelled' && <>
          <Button small kind="primary" disabled={errors.length > 0} busy={a.busy} title={errors.length ? 'Fix the items below first' : 'Register this invoice on the IRP now and get its IRN and signed QR'}
            onClick={() => a.run(async () => { const r = await api(`/invoices/${invoiceId}/einvoice/generate`, { method: 'POST' }); setMsg(r.duplicate ? `This invoice was already registered on the IRP: its IRN ${String(r.irn).slice(0, 12)}… and QR are now saved here.` : `Registered. IRN ${String(r.irn).slice(0, 12)}…, Ack No ${r.ack_no}. The QR now prints on the invoice.`); changed(); })}>Generate IRN</Button>
          <Button small kind="ghost" busy={a.busy} title="Registered already (on the portal, or a request that timed out)? Bring its IRN and QR in"
            onClick={() => a.run(async () => { await api(`/invoices/${invoiceId}/einvoice/fetch`, { method: 'POST' }); setMsg('IRN fetched from the IRP and saved.'); changed(); })}>Fetch IRN</Button></>}
        {e.einv_status !== 'registered' && e.einv_status !== 'cancelled' && invoiceStatus !== 'draft' && invoiceStatus !== 'cancelled' && !e.api && <>
          <Button small kind={e.einv_status ? 'secondary' : 'primary'} disabled={errors.length > 0} busy={a.busy} title={errors.length ? 'Fix the items below first' : 'INV-01 JSON for the IRP bulk upload or your GSP'}
            onClick={() => a.run(async () => { const r = await downloadEInvoiceJson([invoiceId]); if (r.error) throw new Error(r.error); setMsg('JSON downloaded. Upload it on the IRP (Bulk Upload), then bring the IRP\'s answer back here with "Record IRN".'); changed(); })}>Download e-invoice JSON</Button>
          <Button small kind={e.einv_status === 'exported' ? 'primary' : 'secondary'} onClick={() => setModal('record')}>Record IRN</Button></>}
        {e.api && e.einv_status !== 'registered' && e.einv_status !== 'cancelled' && invoiceStatus !== 'draft' && invoiceStatus !== 'cancelled' &&
          <details className="menu-wrap menu-details"><summary className="btn ghost small" title="Without the live connection">Manual…</summary>
            <div className="menu"><button disabled={errors.length > 0} onClick={() => a.run(async () => { const r = await downloadEInvoiceJson([invoiceId]); if (r.error) throw new Error(r.error); setMsg('JSON downloaded for the portal\'s bulk upload.'); changed(); })}>Download e-invoice JSON</button>
              <button onClick={() => setModal('record')}>Record IRN from the portal</button></div></details>}
        {canCancel && <Button small kind="danger" onClick={() => setModal('cancel')}>Cancel IRN</Button>}
      </div>}>
      <Alert>{a.error}</Alert><Alert tone="good">{msg}</Alert>
      {invoiceStatus === 'draft' && <p className="small muted" style={{ marginTop: 0 }}>Issue the invoice first. Issuing fixes the invoice date, which is what gets registered on the IRP.</p>}

      {e.einv_status === 'registered' && <div className="row" style={{ gap: 16, alignItems: 'flex-start' }}>
        {e.has_qr ? <a href={fileUrl(`/invoices/${invoiceId}/einvoice/qr.png`)} target="_blank" rel="noreferrer" title="Open the QR code image"><img src={fileUrl(`/invoices/${invoiceId}/einvoice/qr.png`)} alt="e-Invoice QR code" width={132} height={132} style={{ border: '1px solid var(--line)', borderRadius: 6 }} /></a>
          : <div className="small" style={{ width: 132 }}><Alert tone="warn">No signed QR code yet. The QR is required on the invoice: add it with Record IRN.</Alert></div>}
        <div className="stack" style={{ gap: 6, minWidth: 0 }}>
          <div><div className="small muted">IRN</div><div className="mono small" style={{ wordBreak: 'break-all' }}>{e.irn}</div></div>
          <div className="row" style={{ gap: 24 }}><div><div className="small muted">Ack No</div><div className="mono">{e.ack_no ?? '—'}</div></div><div><div className="small muted">Ack Date</div><div>{dateTime(e.ack_date)}</div></div></div>
          <div className="small muted">{canCancel ? <>Can be cancelled on the IRP until {dateTime(e.cancel_by)}.</> : <>The 24-hour cancellation window has passed: corrections need a credit note.</>} The QR and IRN print on the Excel, PDF and HTML invoice.</div>
          {!e.has_qr && <Button small onClick={() => setModal('record')}>Add the signed QR code</Button>}
        </div>
      </div>}
      {e.mismatch?.length > 0 && <Alert tone="warn"><b>The IRP registered something different from this invoice:</b> {e.mismatch.join('; ')}. Check which one is right; if the IRP copy is wrong, cancel the IRN within 24 hours.</Alert>}

      {e.einv_status === 'cancelled' && <Alert tone="info">IRN {e.irn?.slice(0, 16)}… was cancelled on {dateTime(e.irn_cancelled_at)}: {e.cancel_reason_label}{e.cancel_remark ? ` (${e.cancel_remark})` : ''}. The IRP will not accept this invoice number again: cancel this invoice and run invoicing to issue a new one.</Alert>}

      {e.einv_status !== 'registered' && e.einv_status !== 'cancelled' && invoiceStatus !== 'draft' && invoiceStatus !== 'cancelled' && <>
        {errors.length ? <><p className="small" style={{ margin: '0 0 6px' }}><b>Fix before registering</b></p><ProblemList problems={[{ id: invoiceId, number: '', errors }]} clientId={clientId} /></>
          : <p className="small" style={{ margin: 0 }}>✓ Ready: all checks the IRP applies pass.</p>}
        {warnings.length > 0 && <div style={{ marginTop: 8 }}><p className="small" style={{ margin: '0 0 4px' }}><b>Check</b></p><ul style={{ margin: 0, paddingLeft: 18 }}>{warnings.map((w: any, i: number) => <li key={i} className="small">{w.message} {fixLink(w.fix, clientId)}</li>)}</ul></div>}
        <p className={`small ${overdue ? '' : 'muted'}`} style={{ marginBottom: 0 }}>{overdue ? <b>Past the 30-day window ({date(e.report_by)}). </b> : <>Register by {date(e.report_by)}{e.applies_30_day ? '' : ' if your turnover is ₹10 crore or more'}. </>}
          {e.exported_at && <>JSON downloaded {dateTime(e.exported_at)}. </>}
          {e.check?.payload && <details style={{ display: 'inline' }}><summary style={{ display: 'inline', cursor: 'pointer', color: 'var(--accent)' }}>View JSON</summary><pre className="small" style={{ maxHeight: 320, overflow: 'auto', background: 'var(--bg)', padding: 8, borderRadius: 6 }}>{JSON.stringify(e.check.payload, null, 2)}</pre></details>}</p>
      </>}

      {e.history?.length > 0 && <details style={{ marginTop: 10 }}><summary className="small muted" style={{ cursor: 'pointer' }}>History ({e.history.length})</summary>
        <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{[...e.history].reverse().map((h: any, i: number) => <li key={i} className="small">{dateTime(h.at)} · {h.event.replace('_', ' ')}{h.ack_no ? ` · Ack ${h.ack_no}` : ''}{h.reason ? ` · ${h.reason}` : ''}{h.messages ? ` · ${h.messages.join('; ')}` : ''}</li>)}</ul></details>}

      {modal === 'record' && <RecordIrnModal invoiceId={invoiceId} onClose={() => setModal(null)} onDone={(m) => { setModal(null); setMsg(m); changed(); }} />}
      {modal === 'cancel' && <CancelIrnModal invoiceId={invoiceId} live={!!e.api} reasons={e.cancel_reasons} until={e.cancel_by} onClose={() => setModal(null)} onDone={() => { setModal(null); setMsg(e.api ? 'IRN cancelled on the IRP. You can now cancel this invoice and issue a new one.' : 'IRN cancellation recorded. You can now cancel this invoice and issue a new one.'); changed(); }} />}
    </Card>
  );
}

/** Bring the IRP's answer into the app: upload/paste its response, or type the IRN in. */
export function RecordIrnModal({ invoiceId, onClose, onDone }: { invoiceId?: number; onClose: () => void; onDone: (message: string) => void }) {
  const [tab, setTab] = useState('file');
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [m, setM] = useState({ irn: '', ack_no: '', ack_date: '', signed_qr: '' });
  const [result, setResult] = useState<any>(null);
  const a = useAction();
  const summarise = (r: any) => {
    const parts = [];
    if (r.saved.length) parts.push(`${r.saved.length} IRN${r.saved.length > 1 ? 's' : ''} recorded (${r.saved.map((s: any) => s.number).join(', ')})`);
    if (r.rejected.length) parts.push(`${r.rejected.length} rejected by the IRP`);
    if (r.skipped.length) parts.push(`${r.skipped.length} not matched`);
    return parts.join(' · ');
  };
  const runImport = () => a.run(async () => {
    let r;
    if (tab === 'file') {
      if (!file) throw new Error('Choose the file the IRP gave you');
      const fd = new FormData(); if (invoiceId) fd.append('invoice_id', String(invoiceId)); fd.append('file', file);
      r = await api('/einvoice/import', { form: fd });
    } else r = await api('/einvoice/import', { body: { text, invoice_id: invoiceId } });
    if (r.saved.length && !r.skipped.length && !r.rejected.length && !r.saved.some((s: any) => s.mismatch?.length)) onDone(summarise(r));
    else setResult(r);
  });
  const runManual = () => a.run(async () => {
    const r = await api(`/invoices/${invoiceId}/einvoice/register`, { body: m });
    onDone(`IRN recorded for ${r.number}${r.qr ? '' : ': add the signed QR code too, it has to be printed on the invoice'}`);
  });
  return (
    <Modal title={invoiceId ? 'Record the IRN from the IRP' : 'Import the IRP response'} onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'file', label: 'Upload the IRP response' }, { id: 'paste', label: 'Paste it' }, ...(invoiceId ? [{ id: 'manual', label: 'Type it in' }] : [])]} />
      {tab === 'file' && <>
        <p className="small muted">After uploading the JSON on the IRP (or through your GSP), download the result and choose it here. JSON from the IRP or a GSP, and the bulk-upload result as Excel or CSV, all work. Each IRN is matched to its invoice by the invoice number inside the signed QR code.</p>
        <Field label="IRP response file"><input type="file" accept=".json,.txt,.xlsx,.csv" onChange={(ev) => setFile(ev.target.files?.[0] ?? null)} /></Field>
      </>}
      {tab === 'paste' && <Field label="What the IRP or GSP returned" hint="The JSON with Irn, AckNo, AckDt and SignedQRCode, or just the Signed QR Code"><textarea style={{ minHeight: 160 }} className="mono small" value={text} onChange={(ev) => setText(ev.target.value)} /></Field>}
      {tab === 'manual' && <div className="form">
        <Field label="IRN" span={2} hint="64 characters, shown on the IRP after registering. Can be left empty when you paste the Signed QR Code."><input className="mono" value={m.irn} onChange={(ev) => setM({ ...m, irn: ev.target.value.trim() })} /></Field>
        <Field label="Ack No"><input className="mono" value={m.ack_no} onChange={(ev) => setM({ ...m, ack_no: ev.target.value })} /></Field>
        <Field label="Ack Date" hint="As shown on the IRP (IST)"><input type="datetime-local" value={m.ack_date} onChange={(ev) => setM({ ...m, ack_date: ev.target.value.replace('T', ' ') })} /></Field>
        <Field label="Signed QR Code" span={2} hint="Copy all of it from the IRP: it is what the printed QR must contain. If you paste it, the IRN and Ack Date are read from it."><textarea className="mono small" style={{ minHeight: 90 }} value={m.signed_qr} onChange={(ev) => setM({ ...m, signed_qr: ev.target.value.trim() })} /></Field>
      </div>}
      {result && <div className="stack" style={{ gap: 6, marginTop: 10 }}>
        <Alert tone={result.saved.length ? 'good' : 'warn'}>{summarise(result) || 'Nothing was recorded.'}</Alert>
        {result.saved.filter((s: any) => s.mismatch?.length).map((s: any) => <Alert key={s.invoice_id} tone="warn">{s.number}: {s.mismatch.join('; ')}</Alert>)}
        {result.rejected.map((f: any, i: number) => <Alert key={`r${i}`} tone="bad">{f.docNo ?? 'An invoice'} was rejected by the IRP: {f.messages.join('; ')}</Alert>)}
        {result.skipped.map((s: any, i: number) => <Alert key={`s${i}`} tone="warn">{s.docNo ?? s.irn?.slice(0, 16) + '…'}: {s.reason}</Alert>)}
      </div>}
      <div className="modal-foot"><Button onClick={() => (result?.saved.length ? onDone(summarise(result)) : onClose())}>{result ? 'Close' : 'Cancel'}</Button>
        {!result && <Button kind="primary" busy={a.busy} onClick={tab === 'manual' ? runManual : runImport}>Record</Button>}</div>
    </Modal>
  );
}

function CancelIrnModal({ invoiceId, live, reasons, until, onClose, onDone }: { invoiceId: number; live: boolean; reasons: Record<string, string>; until: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('2');
  const [remark, setRemark] = useState('');
  const a = useAction();
  return (
    <Modal title="Cancel the IRN" onClose={onClose}>
      <Alert>{a.error}</Alert>
      {live ? <p className="small">This cancels the IRN on the IRP straight away. It is possible until <b>{dateTime(until)}</b>. The invoice number cannot be used again on the IRP.</p>
        : <p className="small">Cancel the IRN on the IRP first (e-Invoice → Cancel, with the same reason), then record it here. This is possible until <b>{dateTime(until)}</b>. The invoice number cannot be used again on the IRP.</p>}
      <div className="form">
        <Field label="Reason"><select value={reason} onChange={(ev) => setReason(ev.target.value)}>{Object.entries(reasons).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Remark" hint={live ? 'Up to 100 characters; sent to the IRP' : 'Up to 100 characters, as entered on the IRP'}><input maxLength={100} value={remark} onChange={(ev) => setRemark(ev.target.value)} /></Field>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Back</Button><Button kind="danger" busy={a.busy} disabled={!remark.trim()} onClick={() => a.run(async () => { await api(`/invoices/${invoiceId}/einvoice/cancel`, { body: { reason, remark } }); onDone(); })}>{live ? 'Cancel IRN on the IRP' : 'Record cancellation'}</Button></div>
    </Modal>
  );
}
