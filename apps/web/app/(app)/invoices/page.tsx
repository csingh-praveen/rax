'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Stat, date, inr, useAction, useApi, useOpenFromUrl, CheckAll } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';
import { EINV_BADGE, ProblemList, RecordIrnModal, downloadEInvoiceJson } from '@/components/EInvoice';
import { InvoicePreview } from '@/components/InvoicePreview';

const monthBounds = (m: string) => { const [y, mo] = m.split('-').map(Number); return [`${m}-01`, new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10)]; };
const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export default function InvoicesPage() {
  const router = useRouter();
  const { data, error, reload } = useApi<any[]>('/invoices');
  const t = useTable(data, { text: (i) => [i.number, i.client, ...(i.contractors ?? []), i.status, i.po_number, i.irn, i.einv_status],
    persist: 'invoices', filters: { number: { get: (i) => i.number, kind: 'text' }, contractor: (i) => i.contractors ?? [], einv: (i) => i.einv_status ?? 'not registered' },
    sorts: { number: (i) => i.seq ?? i.number, client: (i) => i.client, contractor: (i) => (i.contractors ?? [])[0] ?? '', period: (i) => i.period_start, issued: (i) => i.issue_date, due: (i) => i.due_date, subtotal: (i) => Number(i.subtotal),
      gst: (i) => Number(i.cgst) + Number(i.sgst) + Number(i.igst), total: (i) => Number(i.total), outstanding: (i) => Number(i.outstanding), status: (i) => i.status, einv: (i) => i.einv_status ?? '' } });
  const ageing = useApi('/reports/ageing');
  const clients = useApi<any[]>('/clients');
  const [run, setRun] = useState(false);
  useOpenFromUrl('run', () => setRun(true));
  const [period, setPeriod] = useState(lastMonth());
  const [client, setClient] = useState('');
  const [made, setMade] = useState<any[] | null>(null);
  const [planned, setPlanned] = useState<any[] | null>(null);
  const [preview, setPreview] = useState<{ id: number; number: string } | null>(null);
  const [drafts, setDrafts] = useState<number[]>([]);
  const del = useAction();
  const a = useAction();
  const settings = useApi('/settings');
  const einvOn = settings.data ? settings.data.company.einvoice_enabled !== 'no' : false;
  const einvApi = !!settings.data?.integrations?.einvoiceApi && settings.data?.company?.einvoice_method === 'api';
  const [genResult, setGenResult] = useState<any>(null);
  const [sel, setSel] = useState<number[]>([]);
  const [problems, setProblems] = useState<any[] | null>(null);
  const [importing, setImporting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ex = useAction();
  const registrable = (i: any) => !['draft', 'cancelled'].includes(i.status) && i.einv_status !== 'registered' && i.einv_status !== 'cancelled';
  const pending = (data ?? []).filter(registrable);
  const toggle = (id: number) => setSel((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const toggleDraft = (id: number) => setDrafts((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const draftRows = (data ?? []).filter((i) => i.status === 'draft' && !i.einv_status);
  const deleteDrafts = (ids: number[]) => {
    const names = (data ?? []).filter((i) => ids.includes(i.id)).map((i) => i.number);
    if (!confirm(`Delete ${ids.length === 1 ? `draft invoice ${names[0]}` : `${ids.length} draft invoices (${names.join(', ')})`}? Their timesheets can be invoiced again. This cannot be undone.`)) return;
    del.run(async () => {
      const r = await api<any>('/invoices/delete-drafts', { body: { ids } });
      setNote(`Deleted ${r.deleted.length} draft invoice${r.deleted.length === 1 ? '' : 's'}${r.deleted.length ? `: ${r.deleted.join(', ')}` : ''}.${r.skipped.length ? ` Not deleted: ${r.skipped.map((x: any) => x.error).join('; ')}` : ''}`);
      setDrafts([]); reload(); ageing.reload();
    });
  };
  const b = ageing.data?.buckets;
  return (
    <Page title="Invoices & receivables" subtitle="Invoices are generated from approved timesheets with GST (CGST+SGST in-state, IGST inter-state)"
      actions={<>
        {einvOn && <Button onClick={() => setImporting(true)} title="Bring back the IRN, Ack No and signed QR from the IRP or your GSP">Import IRP response</Button>}
        <Button kind="primary" onClick={() => { setMade(null); setPlanned(null); setRun(true); }}>Run invoicing</Button></>}>
      <Alert>{error}</Alert><Alert>{ex.error}</Alert><Alert>{del.error}</Alert><Alert tone="good">{note}</Alert>
      {draftRows.length > 0 && <Alert tone="info"><div className="spread" style={{ gap: 12 }}>
        <span><b>{draftRows.length}</b> draft invoice{draftRows.length === 1 ? '' : 's'}. Preview them, issue them from the invoice page, or tick and delete ones made by mistake (their timesheets can then be invoiced again). The box at the top of the first column ticks them all.</span>
        <span className="row" style={{ gap: 6 }}>
          <Button small kind="danger" disabled={!drafts.length} busy={del.busy} onClick={() => deleteDrafts(drafts)}>Delete drafts{drafts.length ? ` (${drafts.length})` : ''}</Button>
        </span></div></Alert>}
      {einvOn && pending.length > 0 && <Alert tone="info">
        <div className="spread" style={{ gap: 12 }}>
 <span><b>{pending.length}</b> issued invoice{pending.length > 1 ? 's are' : ' is'} not registered for GST e-invoicing yet. Tick them below (the box at the top of the e-invoice column ticks them all) and {einvApi ? 'generate their IRNs in one go.' : <>download one JSON, upload it on <span className="mono">einvoice1.gst.gov.in</span> (e-Invoice → Bulk Upload), then bring the result back with <b>Import IRP response</b>.</>}</span>
          <span className="row" style={{ gap: 6 }}>
            {einvApi && <Button small kind="primary" disabled={!sel.length} busy={ex.busy} onClick={() => ex.run(async () => {
              setProblems(null); setNote(null); setGenResult(null);
              const r = await api('/einvoice/generate', { body: { ids: sel } });
              setGenResult(r); setSel([]); reload();
            })}>Generate IRNs{sel.length ? ` (${sel.length})` : ''}</Button>}
            <Button small kind={einvApi ? 'secondary' : 'primary'} disabled={!sel.length} busy={ex.busy} onClick={() => ex.run(async () => {
              setProblems(null); setNote(null);
              const r = await downloadEInvoiceJson(sel);
              if (r.problems) setProblems(r.problems); else if (r.error) throw new Error(r.error);
              else { setNote(`e-Invoice JSON for ${sel.length} invoice(s) downloaded. Upload it on the IRP (Bulk Upload), then use "Import IRP response" with the result.`); setSel([]); reload(); }
            })}>Download e-invoice JSON{sel.length ? ` (${sel.length})` : ''}</Button>
          </span>
        </div>
      </Alert>}
      {genResult && <Alert tone={genResult.failed.length ? 'warn' : 'good'}>
        {genResult.done.length > 0 && <div><b>{genResult.done.length} registered:</b> {genResult.done.map((d: any) => d.number).join(', ')}. Their QR codes now print on the invoices.</div>}
        {genResult.failed.length > 0 && <div style={{ marginTop: genResult.done.length ? 6 : 0 }}><b>{genResult.failed.length} not registered:</b>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{genResult.failed.map((f: any) => <li key={f.id} className="small"><Link href={`/invoices/${f.id}`}>{f.number}</Link>: {f.errors ? f.errors.map((x: any) => String(x.message).replace(/\.$/, '')).join('; ') : f.error}</li>)}</ul></div>}
      </Alert>}
      {problems && <Alert tone="warn"><b>Not downloaded: fix these first</b> (open an invoice to see links to the fix)<div style={{ marginTop: 6 }}><ProblemList problems={problems} /></div></Alert>}
      {b && <div className="grid g4" style={{ marginBottom: 16, gridTemplateColumns: 'repeat(5, minmax(0,1fr))' }}>
        <Stat label="Not yet due" value={inr(b.current)} /><Stat label="1–30 days late" value={inr(b.d1_30)} tone={b.d1_30 ? 'warn' : undefined} />
        <Stat label="31–60 days late" value={inr(b.d31_60)} tone={b.d31_60 ? 'warn' : undefined} /><Stat label="61–90 days late" value={inr(b.d61_90)} tone={b.d61_90 ? 'bad' : undefined} />
        <Stat label="90+ days late" value={inr(b.d90_plus)} tone={b.d90_plus ? 'bad' : undefined} /></div>}
      <QuickSearch t={t} placeholder="Search invoice number, client, PO, status…" />
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No invoices yet. Approve timesheets, then run invoicing for the month.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr>{draftRows.length > 0 && <th style={{ width: 28 }} title="Drafts to delete"><CheckAll ids={t.rows.filter((i) => i.status === 'draft' && !i.einv_status).map((i) => i.id)} selected={drafts} onChange={setDrafts} label="Tick all drafts" /></th>}{einvOn && <th style={{ width: 28 }} title="For the e-invoice JSON"><CheckAll ids={t.rows.filter(registrable).map((i) => i.id)} selected={sel} onChange={setSel} label="Tick all not yet e-invoiced" /></th>}<t.Th k="number">Number</t.Th><t.Th k="client">Client</t.Th><t.Th k="contractor">Contractor</t.Th><t.Th k="period">Period</t.Th><t.Th k="issued">Issued</t.Th><t.Th k="due">Due</t.Th><t.Th k="subtotal" className="n">Subtotal</t.Th><t.Th k="gst" className="n">GST</t.Th><t.Th k="total" className="n">Total</t.Th><t.Th k="outstanding" className="n">Outstanding</t.Th><t.Th k="status">Status</t.Th>{einvOn && <t.Th k="einv">e-Invoice</t.Th>}<th></th></tr></thead>
            <tbody>{t.rows.map((i) => (
              <tr key={i.id} className="click" onClick={() => router.push(`/invoices/${i.id}`)}>
                {draftRows.length > 0 && <td onClick={(ev) => ev.stopPropagation()}>{i.status === 'draft' && !i.einv_status && <input type="checkbox" checked={drafts.includes(i.id)} onChange={() => toggleDraft(i.id)} aria-label={`Tick draft ${i.number} to delete`} />}</td>}
                {einvOn && <td onClick={(ev) => ev.stopPropagation()}>{registrable(i) && <input type="checkbox" checked={sel.includes(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.number}`} />}</td>}
                <td className="mono">{i.number}</td><td>{i.client}</td><td><Contractors names={i.contractors} /></td><td className="small nowrap">{periodLabel(i.period_start, i.period_end)}</td><td className="small nowrap">{date(i.issue_date)}</td><td className="small nowrap">{date(i.due_date)}</td>
                <td className="n">{inr(i.subtotal)}</td><td className="n">{inr(i.cgst + i.sgst + i.igst)}</td><td className="n"><b>{inr(i.total)}</b></td><td className="n">{inr(i.outstanding)}</td><td><Badge>{i.status}</Badge></td>
                {einvOn && <td>{i.einv_status ? <Badge tone={EINV_BADGE[i.einv_status][0]}>{i.einv_status === 'exported' ? 'IRN pending' : i.einv_status === 'registered' ? 'IRN ✓' : 'IRN cancelled'}</Badge> : registrable(i) ? <span className="small muted">not registered</span> : null}</td>}
                <td onClick={(ev) => ev.stopPropagation()} style={{ whiteSpace: 'nowrap' }}><Button small kind="ghost" onClick={() => setPreview({ id: i.id, number: i.number })}>Preview</Button>{i.status === 'draft' && !i.einv_status && <Button small kind="ghost" title={`Delete draft ${i.number}`} onClick={() => deleteDrafts([i.id])}>Delete</Button>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {preview && <InvoicePreview id={preview.id} number={preview.number} onClose={() => setPreview(null)} />}
      {importing && <RecordIrnModal onClose={() => setImporting(false)} onDone={(m) => { setImporting(false); setNote(m); reload(); }} />}
      {run && (
        <Modal title="Run invoicing" onClose={() => setRun(false)} wide={!!planned?.length}>
          <Alert>{a.error}</Alert>
          {!made ? <>
            <p className="small muted">Creates draft invoices for every approved timesheet in the month that is not yet invoiced: one invoice per contractor or per PO (as set for the client), in the client's contract order and numbered in its own series (e.g. IBS/26-27/221) when the client has a code. Preview shows exactly what will be made. Hourly contracts bill hours and overtime; monthly contracts bill the month prorated by days worked.</p>
            <div className="form"><Field label="Month"><input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></Field>
              <Field label="Client"><select value={client} onChange={(e) => setClient(e.target.value)}><option value="">All clients</option>{(clients.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field></div>
            <div className="modal-foot"><Button onClick={() => setRun(false)}>Cancel</Button><Button busy={a.busy} onClick={() => a.run(async () => { const [ps, pe] = monthBounds(period); setPlanned(await api('/invoices/run', { body: { period_start: ps, period_end: pe, client_id: client ? Number(client) : undefined, preview: true } })); })}>Preview</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { const [ps, pe] = monthBounds(period); setMade(await api('/invoices/run', { body: { period_start: ps, period_end: pe, client_id: client ? Number(client) : undefined } })); setPlanned(null); reload(); ageing.reload(); })}>Create draft invoices</Button></div>
            {planned && (planned.length ? <div style={{ marginTop: 12 }}>
              <p className="small" style={{ margin: '0 0 6px' }}><b>{planned.length} invoice{planned.length === 1 ? '' : 's'}</b> would be created, in this order and with these numbers ({inr(planned.reduce((t, p) => t + Number(p.total), 0), 2)} in all). Nothing is saved until you create them.</p>
              <div className="table-wrap" style={{ maxHeight: 340, overflow: 'auto' }}><table className="t"><thead><tr><th>Number</th><th>Client · contract</th><th>Lines</th><th className="n">Subtotal</th><th className="n">Total</th></tr></thead><tbody>
                {planned.map((p, k) => <tr key={k}><td className="mono">{p.number}</td><td>{p.client}<div className="small muted">{p.contract || 'no contract'}{p.po_number ? ` · PO ${p.po_number}` : ''}</div></td>
                  <td className="small">{p.lines.map((l: any, j: number) => <div key={j}>{l.description}: {inr(l.amount, 2)}</div>)}</td><td className="n">{inr(p.subtotal, 2)}</td><td className="n"><b>{inr(p.total, 2)}</b></td></tr>)}
              </tbody></table></div></div> : <Alert tone="warn">No approved, un-invoiced timesheets in that month.</Alert>)}
          </> : <>
            {made.length ? <Alert tone="good">{made.length} draft invoice(s) created: {made.map((m) => m.number).join(', ')}</Alert> : <Alert tone="warn">No approved, un-invoiced timesheets in that month.</Alert>}
            <div className="modal-foot"><Button kind="primary" onClick={() => setRun(false)}>Done</Button></div></>}
        </Modal>
      )}
    </Page>
  );
}

/** Contractor names on an invoice: the first two, then "+N more" (all of them on hover). */
function Contractors({ names }: { names?: string[] | null }) {
  const n = names ?? [];
  if (!n.length) return <span className="muted">–</span>;
  return <span title={n.length > 2 ? n.join(', ') : undefined}>{n.slice(0, 2).join(', ')}{n.length > 2 && <span className="muted small"> +{n.length - 2} more</span>}</span>;
}

/** "Nov 2026" for a whole calendar month, otherwise "1 – 15 Nov 2026" / "20 Oct – 5 Nov 2026". */
function periodLabel(from?: string, to?: string) {
  if (!from || !to) return '';
  const a = new Date(from.slice(0, 10) + 'T00:00:00Z'), b = new Date(to.slice(0, 10) + 'T00:00:00Z');
  const mon = (d: Date) => d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  const lastDay = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + 1, 0)).getUTCDate();
  if (a.getUTCDate() === 1 && b.getUTCDate() === lastDay && a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()) return `${mon(a)} ${a.getUTCFullYear()}`;
  if (a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()) return `${a.getUTCDate()} – ${b.getUTCDate()} ${mon(b)} ${b.getUTCFullYear()}`;
  return `${a.getUTCDate()} ${mon(a)} – ${b.getUTCDate()} ${mon(b)} ${b.getUTCFullYear()}`;
}
