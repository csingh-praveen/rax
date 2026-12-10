'use client';
import { useAiAvailable } from '@/lib/ai';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, getUser } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, useAction, useApi } from '@/lib/ui';
import { DuplicateFile } from '@/components/DuplicateFile';
import { PersonReview } from './PersonReview';
import { SUPPORTED, bulkUpload, fromDrop, fromInput, type BulkProgress, type PickedFile } from '@/lib/bulkUpload';

const SOURCES = ['existing_contractor', 'referral', 'job_board', 'email', 'walk_in', 'vendor_partner', 'linkedin_pdf', 'other'];
const DIRECT_LIMIT = 5; // up to this many loose files are parsed immediately; anything bigger runs as a background import

export function UploadResumes({ requirementId, onClose, onDone }: { requirementId?: number; onClose: () => void; onDone?: () => void }) {
  const users = useApi<any[]>('/users');
  const reqs = useApi<any[]>(requirementId ? null : '/requirements');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [over, setOver] = useState(false);
  const [source, setSource] = useState('existing_contractor');
  const [owner, setOwner] = useState('');
  const [req, setReq] = useState(requirementId ? String(requirementId) : '');
  const [sendConsent, setSendConsent] = useState(false);
  const [useAi, setUseAi] = useState(false);
  const [allowBlocked, setAllowBlocked] = useState(false);
  const isAdmin = getUser()?.role === 'admin';
  const aiOn = useAiAvailable();
  const [out, setOut] = useState<any>(null);
  const [review, setReview] = useState<number | null>(null);
  const [bulk, setBulk] = useState<BulkProgress | null>(null);
  const [job, setJob] = useState<any>(null);
  const finishedJob = job && ['done', 'cancelled', 'failed'].includes(job.status);
  const linkedin = useApi(finishedJob && bulk?.jobId ? `/linkedin?filter=missing&import=${bulk.jobId}` : null, [finishedJob, bulk?.jobId]).data;
  const cancel = useRef({ cancelled: false });
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const a = useAction();

  const supported = files.filter((f) => SUPPORTED.test(f.file.name) || /\.zip$/i.test(f.file.name));
  const skipped = files.length - supported.length;
  const hasFolder = files.some((f) => f.path.includes('/'));
  const hasZip = supported.some((f) => /\.zip$/i.test(f.file.name));
  const totalBytes = supported.reduce((n, f) => n + f.file.size, 0);
  // anything beyond a handful of small files goes through the chunked background import (zips included)
  const isBulk = hasFolder || supported.length > DIRECT_LIMIT || totalBytes > 20 * 1024 * 1024;
  // folders picked one after another (or dropped together): one entry per top-level folder
  const top = (f: PickedFile) => (f.path.includes('/') ? f.path.split('/')[0] : '');
  const folders = [...supported.reduce((m, f) => { const t = top(f); if (t) m.set(t, (m.get(t) ?? 0) + 1); return m; }, new Map<string, number>())];
  const looseFiles = supported.filter((f) => !top(f)).length;
  const folderName = folders.length === 1 && !looseFiles ? folders[0][0]
    : folders.length ? `${folders.length} folders: ${folders.map(([n]) => n).join(', ')}`.slice(0, 180) : `${supported.length} files`;
  const add = (more: PickedFile[]) => setFiles((cur) => {
    // two different folders with the same name (e.g. two "Resumes" folders) are kept apart as "Resumes (2)"
    const taken = new Set(cur.map(top).filter(Boolean));
    const rename = new Map<string, string>();
    for (const t of new Set(more.map(top).filter(Boolean))) {
      if (!taken.has(t)) continue;
      const sameFolderAgain = more.filter((m) => top(m) === t).every((m) => cur.some((c) => c.path === m.path && c.file.size === m.file.size));
      if (sameFolderAgain) continue; // the same folder picked twice: duplicates are dropped below
      let n = 2; while (taken.has(`${t} (${n})`)) n++;
      rename.set(t, `${t} (${n})`); taken.add(`${t} (${n})`);
    }
    const renamed = more.map((m) => (rename.has(top(m)) ? { ...m, path: rename.get(top(m)) + m.path.slice(top(m).length) } : m));
    const seen = new Set(cur.map((c) => c.path));
    return [...cur, ...renamed.filter((m) => !seen.has(m.path))];
  });
  const removeFolder = (name: string) => setFiles((cur) => cur.filter((f) => top(f) !== name));

  // poll the background import while it runs
  useEffect(() => {
    if (!bulk?.jobId) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const j = await api(`/imports/${bulk.jobId}`);
        if (stop) return;
        setJob(j);
        if (!['done', 'cancelled', 'failed'].includes(j.status)) setTimeout(tick, 2000); else onDone?.();
      } catch { setTimeout(tick, 4000); }
    };
    tick();
    return () => { stop = true; };
  }, [bulk?.jobId]); // eslint-disable-line

  const startDirect = () => a.run(async () => {
    const fd = new FormData();
    fd.append('send_consent', String(sendConsent)); fd.append('source', source);
    if (useAi) fd.append('use_ai', 'true');
    if (allowBlocked) fd.append('allow_blocked', 'true');
    if (owner) fd.append('owner_id', owner);
    if (req) fd.append('requirement_id', req);
    supported.forEach((f) => fd.append('files', f.file, f.file.name));
    const r = await api('/uploads/resumes', { form: fd });
    setOut(r); onDone?.();
    if (r.results.length === 1 && r.results[0].personId && r.results[0].status !== 'duplicate') setReview(r.results[0].personId);
  });
  /** Admin override for one file the block skipped: allow it again and upload it once more. */
  const importAnyway = (r: any) => a.run(async () => {
    const f = supported.find((x) => x.file.name === r.filename || x.path.endsWith(r.filename));
    await api(`/documents/${r.documentId}/unblock`, { body: {} });
    if (!f) throw new Error('Allowed again. Upload the file once more to import it.');
    const fd = new FormData();
    fd.append('send_consent', String(sendConsent)); fd.append('source', source); fd.append('allow_blocked', 'true');
    if (owner) fd.append('owner_id', owner);
    if (req) fd.append('requirement_id', req);
    fd.append('files', f.file, f.file.name);
    const again = await api('/uploads/resumes', { form: fd });
    setOut((o: any) => ({ ...o, results: o.results.map((x: any) => (x === r ? { filename: r.filename, ...again.results[0] } : x)) }));
    onDone?.();
  });
  const startBulk = () => a.run(async () => {
    cancel.current = { cancelled: false };
    await bulkUpload(supported, { source, ownerId: owner, requirementId: req, sendConsent, folderName, useAi, allowBlocked }, setBulk, cancel.current);
  });

  if (review) return <PersonReview personId={review} onClose={() => { setReview(null); onClose(); }} />;

  // ---- background import progress
  if (bulk) {
    const c = job?.counts ?? {};
    const done = (c.processed ?? 0) + (c.review ?? 0) + (c.duplicate ?? 0) + (c.failed ?? 0);
    const finished = job && ['done', 'cancelled', 'failed'].includes(job.status);
    const uploading = bulk.sent < bulk.total && !finished;
    const failedFiles = bulk.failedFiles ?? [];
    const li = linkedin?.summary;
    return (
      <Modal title={`Importing ${folderName}`} onClose={onClose} wide>
        <Alert>{a.error}</Alert>
        <div className="stack">
          <div>
            <div className="spread small"><span>Uploading files</span><b>{bulk.sent} / {bulk.total}</b></div>
            <div className="bar"><div style={{ width: `${(bulk.sent / Math.max(1, bulk.total)) * 100}%` }} /></div>
          </div>
          <div>
            <div className="spread small"><span>Reading, de-duplicating and categorising</span><b>{done} / {c.found ?? 0}</b></div>
            <div className="bar"><div style={{ width: `${(done / Math.max(1, c.found ?? 1)) * 100}%`, background: 'var(--good)' }} /></div>
          </div>
          <div className="row">
            <Badge tone="green">{`new people: ${c.created ?? 0}`}</Badge><Badge tone="blue">{`merged into existing: ${c.merged ?? 0}`}</Badge>
            <Badge tone="gray">{`duplicates skipped: ${c.duplicate ?? 0}`}</Badge><Badge tone="amber">{`to review: ${c.review ?? 0}`}</Badge>
            <Badge tone={c.failed ? 'red' : 'gray'}>{`failed: ${c.failed ?? 0}`}</Badge>
            {failedFiles.length > 0 && <Badge tone="red">{`${failedFiles.length} file(s) could not be uploaded`}</Badge>}
          </div>
          {uploading && <p className="small muted">Keep this tab open until every file is uploaded. Reading continues on the server after that, even if you close this window.{bulk.waiting ? <b> {bulk.waiting}</b> : null}</p>}
          {!uploading && failedFiles.length > 0 && <Alert tone="warn">
            {failedFiles.length} file(s) did not reach the server after several tries{bulk.lastError ? ` (${bulk.lastError})` : ''}: {failedFiles.slice(0, 5).map((f) => f.path).join(', ')}{failedFiles.length > 5 ? '…' : ''}.{' '}
            <button className="linklike" onClick={() => { const retry = failedFiles; setBulk(null); setJob(null); setFiles(retry); }}>Upload just these again</button>
          </Alert>}
          {finished && li && <div className="card" style={{ padding: '10px 14px' }}>
            <b className="small">LinkedIn profiles in this import</b>
            <div className="row small" style={{ marginTop: 4 }}>
              <Link href={`/linkedin?import=${bulk.jobId}&filter=has`}><Badge tone="green">{`${li.with_linkedin} have a LinkedIn link in their resume`}</Badge></Link>
              <Link href={`/linkedin?import=${bulk.jobId}&filter=missing`}><Badge tone={li.without_linkedin ? 'amber' : 'gray'}>{`${li.without_linkedin} without a LinkedIn link`}</Badge></Link>
              {li.without_linkedin > 0 && <Link href={`/linkedin?import=${bulk.jobId}&filter=missing`}>Add links or look them up →</Link>}
            </div>
          </div>}
          {finished && <Alert tone="good">Import {job.status}. {c.review ? <>{c.review} file(s) need a quick check in <Link href="/imports">Imports &amp; review</Link>.</> : 'Nothing needs review.'}</Alert>}
          <div className="modal-foot">
            {uploading && <Button kind="danger" onClick={() => { cancel.current.cancelled = true; }}>Stop upload</Button>}
            <Link className="btn" href="/imports">Open Imports &amp; review</Link>
            <Button kind="primary" onClick={onClose} disabled={uploading}>{finished ? 'Done' : 'Continue in background'}</Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Upload contractor resumes" onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      {!out ? (
        <div className="stack">
          <div className={`dropzone${over ? ' over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={async (e) => { e.preventDefault(); setOver(false); add(await fromDrop(e.dataTransfer)); }}>
            <b>Drop resumes or folders here: several folders at once is fine</b>
            <div className="small muted" style={{ margin: '4px 0 12px' }}>PDF (including scans), DOCX, DOC, RTF, TXT and images. Sub-folders are included, and folder names become searchable tags.
              To import several folders, select them together in Finder (Cmd-click) and drag them here, or use <b>Add folder</b> once per folder.</div>
            <div className="row" style={{ justifyContent: 'center' }}>
              <Button onClick={() => folderInput.current?.click()}>{folders.length ? 'Add another folder…' : 'Add folder…'}</Button>
              <Button kind="ghost" onClick={() => fileInput.current?.click()}>Choose files…</Button>
            </div>
            <input ref={fileInput} type="file" multiple hidden accept=".pdf,.doc,.docx,.txt,.rtf,.png,.jpg,.jpeg,.tif,.tiff,.zip" onChange={(e) => { add(fromInput(e.target.files)); e.target.value = ''; }} />
            <input ref={folderInput} type="file" hidden {...({ webkitdirectory: '', directory: '' } as any)} onChange={(e) => { add(fromInput(e.target.files)); e.target.value = ''; }} />
          </div>
          {files.length > 0 && (
            <div className="spread small">
              <span><b>{supported.length}</b> file{supported.length === 1 ? '' : 's'} ready{hasFolder && <> from <b>{folders.length > 1 ? `${folders.length} folders` : folderName}</b></>}{skipped > 0 && <span className="muted"> · {skipped} unsupported file(s) will be skipped</span>}</span>
              <Button small kind="ghost" onClick={() => setFiles([])}>Clear</Button>
            </div>
          )}
          {folders.length > 0 && <div className="card" style={{ padding: '6px 12px' }}>
            {folders.map(([name, n]) => <div key={name} className="spread small" style={{ padding: '4px 0' }}>
              <span>📁 <b>{name}</b> <span className="muted">· {n} file{n === 1 ? '' : 's'}</span></span>
              <button className="linklike" onClick={() => removeFolder(name)}>Remove</button></div>)}
            {looseFiles > 0 && <div className="small muted" style={{ padding: '4px 0' }}>+ {looseFiles} separate file{looseFiles === 1 ? '' : 's'}</div>}
          </div>}
          {files.length > 0 && files.length <= 12 && !folders.length && <div className="chips">{supported.map((f) => <span key={f.path} className="chip plain">{f.path}<button onClick={() => setFiles(files.filter((x) => x.path !== f.path))}>×</button></span>)}</div>}
          {isBulk && <Alert tone="info">This runs as a background import: files upload in batches while RAX reads, de-duplicates and categorises them. Duplicate files, the same resume saved in different formats and several versions of one person are merged automatically; in role folders the original resume in Others builds the profile.</Alert>}
          <div className="form three">
            <Field label="Source"><select value={source} onChange={(e) => setSource(e.target.value)}>{SOURCES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select></Field>
            <Field label="Owning recruiter"><select value={owner} onChange={(e) => setOwner(e.target.value)}><option value="">Me</option>{(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
            {!requirementId && <Field label="Add to requirement (optional)"><select value={req} onChange={(e) => setReq(e.target.value)}><option value="">—</option>{(reqs.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.client}: {r.title}</option>)}</select></Field>}
          </div>
          <label className="check-line"><input type="checkbox" checked={sendConsent} onChange={(e) => setSendConsent(e.target.checked)} /> Send new people a consent and confirmation message (only for people you have not worked with or contacted before)</label>
          {aiOn && <label className="check-line"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> Read these resumes with AI and have AI check new duplicates and junk (uses credits for every file; the built-in rules are used otherwise)</label>}
          {isAdmin && <label className="check-line"><input type="checkbox" checked={allowBlocked} onChange={(e) => setAllowBlocked(e.target.checked)} /> Import blocked files too: files whose profiles were deleted with “don&apos;t import again” are imported and allowed from now on</label>}
          <div className="modal-foot"><Button onClick={onClose}>Cancel</Button>
            <Button kind="primary" busy={a.busy} disabled={!supported.length} onClick={isBulk ? startBulk : startDirect}>
              {isBulk ? `Import ${supported.length} files` : `Upload ${supported.length || ''} file${supported.length === 1 ? '' : 's'}`}</Button></div>
        </div>
      ) : (
        <div className="stack">
          <div className="row">{Object.entries(out.counts).map(([k, v]) => <Badge key={k} tone={k === 'failed' && Number(v) ? 'red' : k === 'review' && Number(v) ? 'amber' : 'gray'}>{`${k}: ${v}`}</Badge>)}</div>
          <table className="t"><thead><tr><th>File</th><th>Result</th><th>Type</th><th>Person</th><th></th></tr></thead><tbody>
            {out.results.map((r: any, i: number) => (
              <tr key={i}><td>{r.filename}</td><td>{r.blocked ? <><Badge tone="red">blocked</Badge><div className="small muted">Its profile was deleted with “don&apos;t import again”</div></> : <Badge>{r.status}</Badge>}{r.created === false && r.personId && r.status !== 'duplicate' && <span className="small muted"> merged ({r.matchedBy})</span>}</td>
                <td>{r.docClass ?? '—'}</td><td>{r.duplicate && !r.blocked ? <DuplicateFile documentId={r.documentId} dup={r.duplicate} onDone={() => onDone?.()} /> : r.personId ? <Link href={`/talent/${r.personId}`}>{r.duplicate?.person_name ?? `#${r.personId}`}</Link> : '—'}{r.missing?.length ? <div className="small muted">missing: {r.missing.join(', ')}</div> : null}</td>
                <td>{r.personId && r.status !== 'duplicate' && <Button small onClick={() => setReview(r.personId)}>Review</Button>}
                  {r.blocked && isAdmin && <Button small busy={a.busy} title="Allow this file again and import it now" onClick={() => importAnyway(r)}>Import anyway</Button>}</td></tr>))}
          </tbody></table>
          <div className="modal-foot"><Button onClick={() => { setOut(null); setFiles([]); }}>Upload more</Button><Button kind="primary" onClick={onClose}>Done</Button></div>
        </div>
      )}
    </Modal>
  );
}
