'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Page, Tabs, dateTime, useAction, useApi } from '@/lib/ui';
import { PersonReview } from '@/components/PersonReview';
import { UploadResumes } from '@/components/UploadResumes';

export default function ImportsPage() {
  const [tab, setTab] = useState('review');
  const jobs = useApi<any[]>('/imports');
  const review = useApi<any[]>('/documents?status=review');
  const failed = useApi<any[]>('/documents?status=failed');
  const settings = useApi('/settings');
  const [kind, setKind] = useState<'drive' | 'local'>('drive');
  const [folder, setFolder] = useState('');
  const [consent, setConsent] = useState(true);
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [upload, setUpload] = useState(false);
  const a = useAction();
  const running = (jobs.data ?? []).some((j) => ['queued', 'running'].includes(j.status));
  useEffect(() => { if (!running) return; const t = setInterval(() => { jobs.reload(); review.reload(); }, 2500); return () => clearInterval(t); }, [running]); // eslint-disable-line
  const start = () => a.run(async () => { await api('/imports', { body: { kind, folder_ref: folder, send_consent: consent } }); setFolder(''); jobs.reload(); setTab('jobs'); });
  const driveReady = settings.data?.integrations?.googleDrive;
  return (
    <Page title="Imports & review" subtitle="Bring existing contractors in from Google Drive and check what the parser was unsure about"
      actions={<Button kind="primary" onClick={() => setUpload(true)}>Upload resumes</Button>}>
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <Card title="Import a folder">
          <Alert>{a.error}</Alert>
          <div className="stack">
            <div className="seg"><button className={kind === 'drive' ? 'on' : ''} onClick={() => setKind('drive')}>Google Drive</button><button className={kind === 'local' ? 'on' : ''} onClick={() => setKind('local')}>Server folder</button></div>
            {kind === 'drive' && !driveReady && <Alert tone="warn">Google Drive is not connected yet. Set GOOGLE_SERVICE_ACCOUNT_FILE on the API server, then share your contractor folders (read-only) with the service account&apos;s email.</Alert>}
            <Field label={kind === 'drive' ? 'Drive folder link or ID' : 'Folder path inside IMPORT_ROOT'} hint={kind === 'drive' ? 'All sub-folders are included. Folder names like Clients/Acme become client tags.' : 'For bulk loads copied onto the server.'}>
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={kind === 'drive' ? 'https://drive.google.com/drive/folders/…' : 'contractors/2024'} />
            </Field>
            <label className="row small"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> Send each new person a consent and confirmation message (recommended for DPDP)</label>
            <div><Button kind="primary" busy={a.busy} disabled={!folder || (kind === 'drive' && !driveReady)} onClick={start}>Start import</Button></div>
          </div>
        </Card>
        <Card title="What the import does">
          <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
            <li>Finds every file, skips exact duplicates by hash</li>
            <li>Extracts text from PDF, DOCX, DOC and Google Docs (scans go to review for OCR)</li>
            <li>Classifies each file: resume, contract, offer letter, timesheet, invoice, ID proof, bank, certificate</li>
            <li>Extracts contact details, work history, tech stack with years per skill, certifications</li>
            <li>Matches people by email, phone, PAN or LinkedIn URL; uncertain matches come here for review</li>
            <li>Tags practice, seniority, availability, work mode and client; ID and bank files are stored encrypted and hidden from recruiters</li>
            <li>Re-sync picks up new or changed Drive files</li>
          </ol>
        </Card>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'review', label: `Review queue (${review.data?.length ?? 0})` }, { id: 'jobs', label: 'Import jobs' }, { id: 'failed', label: `Failed (${failed.data?.length ?? 0})` }]} />
      {tab === 'review' && <Card pad={false}>{!review.data ? <Loading /> : !review.data.length ? <Empty>Nothing to review</Empty> : (
        <table className="t"><thead><tr><th>File</th><th>Type</th><th>Person</th><th>Why</th><th></th></tr></thead><tbody>
          {review.data.map((d) => <tr key={d.id}><td><a href={fileUrl(`/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{d.filename}</a><div className="small muted">{d.source} {d.source_path}</div></td>
            <td><Badge tone={d.sensitive ? 'red' : 'blue'}>{d.doc_class ?? '?'}</Badge></td>
            <td>{d.person_id ? <Link href={`/talent/${d.person_id}`}>{d.full_name}</Link> : '—'}</td>
            <td className="small">{d.error}{d.possible_duplicate_of && <> · <Link href={`/talent/${d.possible_duplicate_of}`}>compare #{d.possible_duplicate_of}</Link> <Button small kind="ghost" onClick={() => a.run(async () => { await api(`/persons/${d.person_id}/merge-into/${d.possible_duplicate_of}`, { body: {} }); review.reload(); })}>Merge</Button></>}</td>
            <td>{d.person_id && <Button small kind="primary" onClick={() => setReviewId(d.person_id)}>Review</Button>}</td></tr>)}
        </tbody></table>)}</Card>}
      {tab === 'jobs' && <Card pad={false}>{!jobs.data ? <Loading /> : !jobs.data.length ? <Empty>No imports yet</Empty> : (
        <table className="t"><thead><tr><th>Job</th><th>Source</th><th>Status</th><th>Found</th><th>Created</th><th>Merged</th><th>Review</th><th>Duplicates</th><th>Failed</th><th></th></tr></thead><tbody>
          {jobs.data.map((j) => <tr key={j.id}><td>#{j.id}<div className="small muted">{dateTime(j.created_at)} · {j.created_by_name}</div></td><td className="small">{j.kind}<div className="muted" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>{j.folder_ref}</div></td>
            <td><Badge>{j.status}</Badge>{j.error && <div className="small" style={{ color: 'var(--bad)' }}>{j.error}</div>}</td>
            {['found', 'created', 'merged', 'review', 'duplicate', 'failed'].map((k) => <td key={k} className="n">{j.counts?.[k] ?? 0}</td>)}
            <td>{j.kind === 'drive' && j.status === 'done' && <Button small onClick={() => a.run(async () => { await api(`/imports/${j.id}/sync`, { body: {} }); jobs.reload(); })}>Sync changes</Button>}</td></tr>)}
        </tbody></table>)}</Card>}
      {tab === 'failed' && <Card pad={false}>{!(failed.data ?? []).length ? <Empty>No failures</Empty> : <table className="t"><tbody>{failed.data!.map((d) => <tr key={d.id}><td>{d.filename}</td><td className="small">{d.error}</td></tr>)}</tbody></table>}</Card>}
      {reviewId && <PersonReview personId={reviewId} onClose={() => { setReviewId(null); review.reload(); }} />}
      {upload && <UploadResumes onClose={() => { setUpload(false); review.reload(); jobs.reload(); }} />}
    </Page>
  );
}
