'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Page, Tabs, dateTime, years, useAction, useApi } from '@/lib/ui';
import { PersonReview } from '@/components/PersonReview';
import { UploadResumes } from '@/components/UploadResumes';

const ACTIVE = ['queued', 'uploading', 'running'];

export default function ImportsPage() {
  const [tab, setTab] = useState('jobs');
  const jobs = useApi<any[]>('/imports');
  const review = useApi<any[]>('/documents?status=review');
  const failed = useApi<any[]>('/documents?status=failed');
  const dupes = useApi<any[]>(tab === 'duplicates' ? '/persons/duplicates' : null, [tab]);
  const settings = useApi('/settings');
  const [kind, setKind] = useState<'drive' | 'local'>('drive');
  const [folder, setFolder] = useState('');
  const [consent, setConsent] = useState(false);
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [upload, setUpload] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const isAdmin = getUser()?.role === 'admin';
  const running = (jobs.data ?? []).some((j) => ACTIVE.includes(j.status));
  useEffect(() => { if (!running) return; const t = setInterval(() => { jobs.reload(); review.reload(); failed.reload(); }, 2500); return () => clearInterval(t); }, [running]); // eslint-disable-line
  const start = () => a.run(async () => { await api('/imports', { body: { kind, folder_ref: folder, send_consent: consent } }); setFolder(''); jobs.reload(); setTab('jobs'); });
  const act = (path: string, msg: (r: any) => string) => a.run(async () => { const r = await api(path, { body: {} }); setInfo(msg(r)); jobs.reload(); });
  const merge = (from: number, into: number) => a.run(async () => { const r = await api(`/persons/${from}/merge-into/${into}`, { body: {} }); if (!r.ok) throw new Error(r.error); dupes.reload(); review.reload(); setInfo('Merged'); });
  const driveReady = settings.data?.integrations?.googleDrive;
  return (
    <Page title="Imports & review" subtitle="Bring in your resume archive, then check what the parser was unsure about and merge duplicate people"
      actions={<Button kind="primary" onClick={() => setUpload(true)}>Upload folder or files</Button>}>
      <Alert>{a.error}</Alert><Alert tone="good">{info}</Alert>
      <div className="grid g2" style={{ marginBottom: 16 }}>
        <Card title="Import from Google Drive or a server folder">
          <div className="stack">
            <div className="seg"><button className={kind === 'drive' ? 'on' : ''} onClick={() => setKind('drive')}>Google Drive</button><button className={kind === 'local' ? 'on' : ''} onClick={() => setKind('local')}>Server folder</button></div>
            {kind === 'drive' && !driveReady && <Alert tone="warn">Google Drive is not connected yet. Set GOOGLE_SERVICE_ACCOUNT_FILE (or GOOGLE_DRIVE_KEY_JSON) on the API server, then share your resume folders read-only with the service account&apos;s email. To import a folder from your computer instead, use “Upload folder or files”.</Alert>}
            <Field label={kind === 'drive' ? 'Drive folder link or ID' : 'Folder path inside IMPORT_ROOT'} hint={kind === 'drive' ? 'All sub-folders are included. Folder names become searchable tags.' : 'For very large archives copied onto the server.'}>
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={kind === 'drive' ? 'https://drive.google.com/drive/folders/…' : 'contractors/2024'} />
            </Field>
            <label className="check-line"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> Send new people a consent and confirmation message (leave off for contractors you already work with)</label>
            <div><Button kind="primary" busy={a.busy} disabled={!folder || (kind === 'drive' && !driveReady)} onClick={start}>Start import</Button></div>
          </div>
        </Card>
        <Card title="What every import does">
          <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
            <li>Skips exact duplicate files, and the same resume saved in another format (same words)</li>
            <li>Reads PDF, DOCX, DOC, RTF and TXT; scanned PDFs and images are read with OCR</li>
            <li>Sorts each file into resume, contract, offer, timesheet, invoice, ID proof, bank document or certificate</li>
            <li>Extracts contact details, work history, years per skill, certifications and notice period</li>
            <li>Matches people by email, phone, PAN or LinkedIn and merges versions; the newest resume sets the profile</li>
            <li>Tags practice, role family, seniority, work mode and availability, plus every folder name</li>
            <li>Sends unsure matches and unreadable files to the review queue; ID and bank files are encrypted</li>
          </ol>
        </Card>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'jobs', label: `Imports${running ? ' (running)' : ''}` }, { id: 'review', label: `Review queue (${review.data?.length ?? 0})` }, { id: 'duplicates', label: 'Duplicate people' }, { id: 'failed', label: `Failed (${failed.data?.length ?? 0})` }]} />

      {tab === 'jobs' && <Card pad={false}>{!jobs.data ? <Loading /> : !jobs.data.length ? <Empty>No imports yet. Use “Upload folder or files” to bring in your resume archive.</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><th>Import</th><th>Status</th><th style={{ width: 220 }}>Progress</th><th className="n">New</th><th className="n">Merged</th><th className="n">Duplicates</th><th className="n">Review</th><th className="n">Failed</th><th></th></tr></thead><tbody>
          {jobs.data.map((j) => {
            const c = j.counts ?? {}; const found = c.found ?? 0;
            const doneN = (c.processed ?? 0) + (c.review ?? 0) + (c.duplicate ?? 0) + (c.failed ?? 0);
            return (
              <tr key={j.id}>
                <td><b>{j.folder_ref || `#${j.id}`}</b><div className="small muted">{j.kind} · {dateTime(j.created_at)} · {j.created_by_name}</div></td>
                <td><Badge>{j.status}</Badge>{j.error && <div className="small" style={{ color: 'var(--bad)' }}>{j.error}</div>}</td>
                <td><div className="small">{doneN} of {found} read{c.pending ? ` · ${c.pending} waiting` : ''}</div><div className="bar"><div style={{ width: `${(doneN / Math.max(1, found)) * 100}%` }} /></div></td>
                <td className="n">{c.created ?? 0}</td><td className="n">{c.merged ?? 0}</td><td className="n">{c.duplicate ?? 0}</td><td className="n">{c.review ?? 0}</td><td className="n">{c.failed ?? 0}</td>
                <td><div className="row" style={{ justifyContent: 'flex-end' }}>
                  {ACTIVE.includes(j.status) && <Button small kind="danger" onClick={() => act(`/imports/${j.id}/cancel`, () => 'Import stopped')}>Stop</Button>}
                  {!ACTIVE.includes(j.status) && (c.failed ?? 0) > 0 && <Button small onClick={() => act(`/imports/${j.id}/retry-failed`, (r) => `Retrying ${r.retried} file(s)`)}>Retry failed</Button>}
                  {j.kind === 'drive' && j.status === 'done' && <Button small onClick={() => act(`/imports/${j.id}/sync`, () => 'Drive changes synced')}>Sync Drive</Button>}
                  {isAdmin && !ACTIVE.includes(j.status) && <Button small kind="ghost" title="Read every resume in this import again, e.g. after a parser improvement" onClick={() => confirm('Re-read every resume in this import? Profiles are updated in place.') && act(`/imports/${j.id}/reprocess`, (r) => `Re-reading ${r.reprocessing} resume(s)`)}>Re-run</Button>}
                </div></td>
              </tr>);
          })}
        </tbody></table></div>)}</Card>}

      {tab === 'review' && <Card pad={false}>{!review.data ? <Loading /> : !review.data.length ? <Empty>Nothing to review</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><th>File</th><th>Type</th><th>Person</th><th>Why</th><th></th></tr></thead><tbody>
          {review.data.map((d) => <tr key={d.id}><td><a href={fileUrl(`/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{d.filename}</a><div className="small muted">{d.source} {d.source_path}</div></td>
            <td><Badge tone={d.sensitive ? 'red' : 'blue'}>{d.doc_class ?? '?'}</Badge></td>
            <td>{d.person_id ? <Link href={`/talent/${d.person_id}`}>{d.full_name}</Link> : '—'}</td>
            <td className="small">{d.error}{d.possible_duplicate_of && <> · <Link href={`/talent/${d.possible_duplicate_of}`}>compare #{d.possible_duplicate_of}</Link> <Button small kind="ghost" onClick={() => merge(d.person_id, d.possible_duplicate_of)}>Merge</Button></>}</td>
            <td>{d.person_id && <Button small kind="primary" onClick={() => setReviewId(d.person_id)}>Review</Button>}</td></tr>)}
        </tbody></table></div>)}</Card>}

      {tab === 'duplicates' && <Card pad={false}>{!dupes.data ? <Loading /> : !dupes.data.length ? <Empty>No likely duplicates found</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><th>Why</th><th>Person A</th><th>Person B</th><th></th></tr></thead><tbody>
          {dupes.data.map((p, i) => {
            const cell = (x: any) => <><Link href={`/talent/${x.id}`}><b>{x.full_name}</b></Link><div className="small muted">{x.email ?? '—'} · {x.phone ?? '—'}</div><div className="small muted">{x.current_designation ?? ''}{x.current_org ? ` at ${x.current_org}` : ''} · {x.city ?? '—'} · {years(x.total_exp_months)} · {x.documents} doc(s){x.resume_date ? ` · resume ${dateTime(x.resume_date)}` : ''}</div></>;
            const newerA = p.a.resume_date && (!p.b.resume_date || p.a.resume_date > p.b.resume_date);
            return (
              <tr key={i}><td className="small">{p.reasons}</td><td>{cell(p.a)}</td><td>{cell(p.b)}</td>
                <td><div className="stack" style={{ gap: 6 }}>
                  <Button small kind={newerA ? 'ghost' : 'primary'} onClick={() => merge(p.a.id, p.b.id)}>Merge A into B</Button>
                  <Button small kind={newerA ? 'primary' : 'ghost'} onClick={() => merge(p.b.id, p.a.id)}>Merge B into A</Button></div></td></tr>);
          })}
        </tbody></table><p className="small muted" style={{ padding: '0 16px' }}>Merging moves documents, pipeline entries, skills and tags; the profile with the newer resume sets the details.</p></div>)}</Card>}

      {tab === 'failed' && <Card pad={false}>{!(failed.data ?? []).length ? <Empty>No failures</Empty> : <table className="t"><tbody>{failed.data!.map((d) => <tr key={d.id}><td>{d.filename}<div className="small muted">{d.source_path}</div></td><td className="small">{d.error}</td></tr>)}</tbody></table>}</Card>}

      {reviewId && <PersonReview personId={reviewId} onClose={() => { setReviewId(null); review.reload(); }} />}
      {upload && <UploadResumes onClose={() => { setUpload(false); review.reload(); jobs.reload(); }} onDone={() => jobs.reload()} />}
    </Page>
  );
}
