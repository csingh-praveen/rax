'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, useAction, useApi } from '@/lib/ui';
import { PersonReview } from './PersonReview';

const SOURCES = ['referral', 'job_board', 'email', 'walk_in', 'vendor_partner', 'linkedin_pdf', 'other'];

export function UploadResumes({ requirementId, onClose, onDone }: { requirementId?: number; onClose: () => void; onDone?: () => void }) {
  const users = useApi<any[]>('/users');
  const reqs = useApi<any[]>(requirementId ? null : '/requirements');
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [source, setSource] = useState('referral');
  const [owner, setOwner] = useState('');
  const [req, setReq] = useState(requirementId ? String(requirementId) : '');
  const [consent, setConsent] = useState(false);
  const [out, setOut] = useState<any>(null);
  const [review, setReview] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const a = useAction();

  const addFiles = (list: FileList | null) => list && setFiles((f) => [...f, ...Array.from(list)]);
  const upload = () => a.run(async () => {
    const fd = new FormData();
    fd.append('consent_confirmed', String(consent)); fd.append('source', source);
    if (owner) fd.append('owner_id', owner);
    if (req) fd.append('requirement_id', req);
    files.forEach((f) => fd.append('files', f, f.name));
    const r = await api('/uploads/resumes', { form: fd });
    setOut(r); onDone?.();
    // a single resume opens the side-by-side review form straight away
    if (r.results.length === 1 && r.results[0].personId && r.results[0].status !== 'duplicate') setReview(r.results[0].personId);
  });

  if (review) return <PersonReview personId={review} onClose={() => { setReview(null); onClose(); }} />;

  return (
    <Modal title="Upload contractor resumes" onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      {!out ? (
        <div className="stack">
          <div className={`dropzone${over ? ' over' : ''}`} onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}>
            <b>Drop resumes here or click to choose</b>
            <div className="small muted">PDF, DOCX, DOC, TXT, images, or a ZIP of many. LinkedIn &quot;Save to PDF&quot; exports work too.</div>
            <input ref={input} type="file" multiple hidden accept=".pdf,.doc,.docx,.txt,.rtf,.png,.jpg,.jpeg,.zip" onChange={(e) => addFiles(e.target.files)} />
          </div>
          {files.length > 0 && <div className="chips">{files.map((f, i) => <span key={i} className="chip plain">{f.name}<button onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button></span>)}</div>}
          <div className="form three">
            <Field label="Source"><select value={source} onChange={(e) => setSource(e.target.value)}>{SOURCES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></Field>
            <Field label="Owning recruiter"><select value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Me</option>{(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
            {!requirementId && <Field label="Add to requirement (optional)"><select value={req} onChange={(e) => setReq(e.target.value)}><option value="">—</option>{(reqs.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.client}: {r.title}</option>)}</select></Field>}
          </div>
          <label className="row small"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> The candidate(s) shared these resumes with us. RAX sends each new person a consent and confirmation message.</label>
          <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!files.length || !consent} onClick={upload}>Upload {files.length || ''} file{files.length === 1 ? '' : 's'}</Button></div>
        </div>
      ) : (
        <div className="stack">
          <div className="row">{Object.entries(out.counts).map(([k, v]) => <Badge key={k} tone={k === 'failed' && Number(v) ? 'red' : k === 'review' && Number(v) ? 'amber' : 'gray'}>{`${k}: ${v}`}</Badge>)}</div>
          <table className="t"><thead><tr><th>File</th><th>Result</th><th>Type</th><th>Person</th><th></th></tr></thead><tbody>
            {out.results.map((r: any, i: number) => (
              <tr key={i}><td>{r.filename}</td><td><Badge>{r.status}</Badge>{r.created === false && r.personId && r.status !== 'duplicate' && <span className="small muted"> merged ({r.matchedBy})</span>}</td>
                <td>{r.docClass ?? '—'}</td><td>{r.personId ? <Link href={`/talent/${r.personId}`}>#{r.personId}</Link> : '—'}{r.missing?.length ? <div className="small muted">missing: {r.missing.join(', ')}</div> : null}</td>
                <td>{r.personId && <Button small onClick={() => setReview(r.personId)}>Review</Button>}</td></tr>))}
          </tbody></table>
          <div className="modal-foot"><Button onClick={() => { setOut(null); setFiles([]); }}>Upload more</Button><Button kind="primary" onClick={onClose}>Done</Button></div>
        </div>
      )}
    </Modal>
  );
}
