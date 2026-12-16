'use client';
/**
 * A contractor's ID, address and education documents: upload (drop or pick, PDF or photo), see what's on file,
 * view / download, verify, and (HR) delete. Numbers are masked; the full number is shown only on request.
 * Files are fetched with the session token in a header and opened from memory, so no link carries access.
 */
import { useEffect, useRef, useState } from 'react';
import { api, getToken, getUser } from '@/lib/api';
import { Alert, Badge, Button, Field, date, useAction, useApi } from '@/lib/ui';

const NUMBER_HINT: Record<string, string> = { aadhaar: '12 digits; stored encrypted, shown as XXXX XXXX 1234', pan: 'Like ABCDE1234F; fills in the PAN on the profile if it is empty', passport: 'A letter and 7 digits', voter_id: '3 letters and 7 digits' };
const EXPIRES = new Set(['passport', 'driving_licence']);
const size = (n?: number) => (!n ? '' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function fetchFile(path: string) {
  const r = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${getToken() ?? ''}` } });
  if (!r.ok) { let m = `Could not open the file (${r.status})`; try { m = (await r.json()).error ?? m; } catch { /* not json */ } throw new Error(m); }
  return r.blob();
}

export function KycDocuments({ personId, name, compact }: { personId: number; name?: string; compact?: boolean }) {
  const role = getUser()?.role ?? '';
  const allowed = ['admin', 'hr_ops', 'account_manager', 'finance'].includes(role);
  const { data, error, reload } = useApi<any>(allowed ? `/persons/${personId}/kyc` : null as any, [personId, allowed]);
  const a = useAction();
  const [kind, setKind] = useState('aadhaar');
  const [title, setTitle] = useState('');
  const [number, setNumber] = useState('');
  const [validTo, setValidTo] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<number, string>>({});
  const [log, setLog] = useState<any[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { const t = setTimeout(() => setShown({}), 30000); return () => clearTimeout(t); }, [shown]);

  if (!allowed) return <p className="small muted">ID and address documents are visible to HR, account managers and finance.</p>;
  if (error) return <Alert>{error}</Alert>;
  if (!data) return <p className="small muted">Loading documents…</p>;
  const k = data.kinds.find((x: any) => x.kind === kind);
  const canDelete = role === 'admin' || role === 'hr_ops';

  const upload = () => a.run(async () => {
    setNote(null);
    if (!files.length) throw new Error('Choose a file (PDF or photo)');
    const notes: string[] = [];
    for (const f of files) {
      const fd = new FormData();
      fd.append('kind', kind); if (title) fd.append('title', title); if (number) fd.append('number', number); if (validTo) fd.append('valid_to', validTo);
      fd.append('file', f, f.name);
      const r = await api(`/persons/${personId}/kyc`, { form: fd });
      if (r.note) notes.push(r.note);
    }
    setNote([`${files.length === 1 ? files[0].name : `${files.length} files`} added as ${k?.label ?? kind}.`, ...notes].join(' '));
    setFiles([]); setTitle(''); setNumber(''); setValidTo(''); if (input.current) input.current.value = '';
    reload();
  });
  const open = (d: any, download = false) => a.run(async () => {
    const blob = await fetchFile(`/persons/${personId}/kyc/${d.id}/file${download ? '?download=1' : ''}`);
    const url = URL.createObjectURL(blob);
    if (download) { const l = document.createElement('a'); l.href = url; l.download = d.filename; l.click(); }
    else window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  const numberText = (d: any) => shown[d.id] ?? d.doc_number_masked ?? '';
  const showBtn = (d: any) => d.has_number && d.kind !== 'pan' && !shown[d.id] && ['admin', 'hr_ops', 'finance'].includes(role) &&
    <button className="link small" style={{ marginLeft: 6 }} title="Show the full number (logged)" onClick={() => a.run(async () => { const r = await api(`/persons/${personId}/kyc/${d.id}/number`); setShown({ ...shown, [d.id]: d.kind === 'aadhaar' ? String(r.number).replace(/(\d{4})(?=\d)/g, '$1 ') : r.number }); })}>show</button>;
  const verifyBtn = (d: any) => <button className="link small nowrap" onClick={() => a.run(async () => { await api(`/persons/${personId}/kyc/${d.id}`, { method: 'PATCH', body: { verified: true } }); reload(); })}>Mark verified</button>;
  const actions = (d: any) => <>
    <Button small kind="ghost" onClick={() => open(d)}>View</Button><Button small kind="ghost" onClick={() => open(d, true)}>Download</Button>
    {canDelete && <Button small kind="ghost" onClick={() => { if (confirm(`Delete ${d.label}${d.title ? ` (${d.title})` : ''}? The file is removed permanently.`)) a.run(async () => { await api(`/persons/${personId}/kyc/${d.id}`, { method: 'DELETE' }); reload(); }); }}>Delete</Button>}</>;
  const s = data.summary;
  const chip = (ok: boolean, label: string) => <span title={ok ? 'On file' : 'Not uploaded yet'}><Badge tone={ok ? 'green' : 'gray'}>{label}{ok ? '' : ': missing'}</Badge></span>;

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>{chip(s.id_proof, 'ID proof')}{chip(s.address_proof, 'Address proof')}{chip(s.pan, 'PAN')}{chip(s.education, 'Education')}
        {s.expiring.map((x: any) => <Badge key={x.id} tone="amber">{x.label} expires {date(x.valid_to)}</Badge>)}</div>
      <Alert>{a.error}</Alert><Alert tone={note?.includes('differs') ? 'warn' : 'good'}>{note}</Alert>

      <div className={`kyc-drop${drag ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); setFiles([...e.dataTransfer.files]); }}>
        <div className={compact ? 'stack' : 'form'} style={compact ? { gap: 8 } : undefined}>
          <Field label="Document"><select value={kind} onChange={(e) => { setKind(e.target.value); setNumber(''); }}>
            <optgroup label="Identity">{data.kinds.filter((x: any) => x.group === 'identity').map((x: any) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</optgroup>
            <optgroup label="Address">{data.kinds.filter((x: any) => x.group === 'address').map((x: any) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</optgroup>
            <optgroup label="Education & work">{data.kinds.filter((x: any) => x.group === 'education').map((x: any) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</optgroup>
            <optgroup label="Other">{data.kinds.filter((x: any) => x.group === 'other').map((x: any) => <option key={x.kind} value={x.kind}>{x.label}</option>)}</optgroup>
          </select></Field>
          {k?.number && <Field label={k.number} hint={NUMBER_HINT[kind] ?? 'Optional'}><input value={number} onChange={(e) => setNumber(e.target.value)} autoComplete="off" placeholder="Optional" /></Field>}
          <Field label="Description" hint={kind === 'education' ? 'e.g. B.Tech degree, 12th marksheet' : 'Optional'}><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'education' ? 'B.Tech degree certificate' : kind === 'address_proof' ? 'Rent agreement / utility bill' : ''} /></Field>
          {EXPIRES.has(kind) && <Field label="Valid until"><input type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} /></Field>}
        </div>
        <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,.heic" multiple={kind === 'education' || kind === 'experience' || kind === 'other'} onChange={(e) => setFiles([...(e.target.files ?? [])])} style={{ flex: 1, minWidth: 220 }} />
          <Button kind="primary" busy={a.busy} disabled={!files.length} onClick={upload}>Upload</Button>
        </div>
        <p className="small muted" style={{ margin: '6px 0 0' }}>PDF or photo, up to 10 MB each. Drop files here, or take a photo on a phone. Stored encrypted.</p>
      </div>

      {data.documents.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No documents yet{name ? ` for ${name}` : ''}.</p> : compact ?
        <div className="kyc-list">{data.documents.map((d: any) => (
          <div key={d.id} className="kyc-item">
            <div className="spread" style={{ alignItems: 'flex-start', gap: 8 }}>
              <div style={{ minWidth: 0 }}><b>{d.label}</b>{d.title && <span className="small muted"> · {d.title}</span>}
                <div className="small muted">{[numberText(d), d.filename, size(d.size_bytes), date(d.uploaded_at), d.valid_to && `valid until ${date(d.valid_to)}`].filter(Boolean).join(' · ')}{showBtn(d)}</div></div>
              {d.verified_at ? <span title={`by ${d.verified_by_name ?? ''} on ${date(d.verified_at)}`}><Badge tone="green">Verified</Badge></span> : verifyBtn(d)}
            </div>
            <div className="row" style={{ gap: 2, marginTop: 4 }}>{actions(d)}</div>
          </div>))}</div> :
        <div className="table-wrap"><table className="t"><thead><tr><th>Document</th><th>Number</th><th>File</th><th>Added</th><th>Verified</th><th></th></tr></thead><tbody>
          {data.documents.map((d: any) => (
            <tr key={d.id}>
              <td><b>{d.label}</b>{d.title && <div className="small muted">{d.title}</div>}{d.valid_to && <div className="small muted">valid until {date(d.valid_to)}</div>}</td>
              <td className="mono small nowrap">{numberText(d) || '–'}{showBtn(d)}</td>
              <td className="small">{d.filename}<div className="muted">{size(d.size_bytes)}</div></td>
              <td className="small nowrap">{date(d.uploaded_at)}<div className="muted">{d.uploaded_by_name ?? ''}</div></td>
              <td className="small">{d.verified_at ? <span title={`by ${d.verified_by_name ?? ''} on ${date(d.verified_at)}`}><Badge tone="green">Verified</Badge></span>
                : verifyBtn(d)}</td>
              <td className="nowrap">{actions(d)}</td>
            </tr>))}
        </tbody></table></div>}

      {(role === 'admin' || role === 'hr_ops') && data.documents.length > 0 && <details onToggle={(e) => { if ((e.target as HTMLDetailsElement).open && !log) a.run(async () => setLog(await api(`/persons/${personId}/kyc-log`))); }}>
        <summary className="small muted" style={{ cursor: 'pointer' }}>Who viewed or changed these documents</summary>
        {log && <table className="t" style={{ marginTop: 6 }}><tbody>{log.map((l, i) => <tr key={i} className="small"><td className="nowrap">{new Date(l.at).toLocaleString('en-IN')}</td><td>{l.user_name ?? '–'}</td><td>{l.action.replace('_', ' ')}</td><td className="muted">{l.detail ?? ''}</td></tr>)}</tbody></table>}
      </details>}
    </div>
  );
}
