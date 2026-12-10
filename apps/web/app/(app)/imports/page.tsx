'use client';
import { useAiAvailable } from '@/lib/ai';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Page, Tabs, dateTime, years, useAction, useApi, useOpenFromUrl } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';
import { PersonReview } from '@/components/PersonReview';
import { UploadResumes } from '@/components/UploadResumes';
import { DuplicateFile } from '@/components/DuplicateFile';

const ACTIVE = ['queued', 'uploading', 'running'];

export default function ImportsPage() {
  const [tab, setTab] = useState('jobs');
  const jobs = useApi<any[]>('/imports');
  const review = useApi<any[]>('/documents?status=review');
  const failed = useApi<any[]>('/documents?status=failed');
  const [dupJob, setDupJob] = useState('');
  const jt = useTable(jobs.data, { text: (j) => [j.folder_ref, j.kind, j.status, j.created_by_name, j.error, `#${j.id}`],
    sorts: { name: (j) => j.folder_ref ?? '', status: (j) => j.status, when: (j) => j.created_at, created: (j) => j.counts?.created ?? 0, merged: (j) => j.counts?.merged ?? 0, dups: (j) => j.counts?.duplicate ?? 0, review: (j) => j.counts?.review ?? 0, failed: (j) => j.counts?.failed ?? 0 } });
  const rt = useTable(review.data, { text: (d) => [d.filename, d.source_path, d.full_name, d.error, d.doc_class], sorts: { file: (d) => d.filename, type: (d) => d.doc_class, person: (d) => d.full_name, why: (d) => d.error } });
  const ft = useTable(failed.data, { text: (d) => [d.filename, d.source_path, d.error], sorts: { file: (d) => d.filename, why: (d) => d.error } });
  const dups = useApi<any[]>(tab === 'dups' ? `/documents?status=duplicate${dupJob ? `&import_job_id=${dupJob}` : ''}` : null, [tab, dupJob]);
  const settings = useApi('/settings');
  const [kind, setKind] = useState<'drive' | 'local'>('drive');
  const [folder, setFolder] = useState('');
  const [consent, setConsent] = useState(false);
  const [useAi, setUseAi] = useState(false);
  const [allowBlocked, setAllowBlocked] = useState(false);
  const aiOn = useAiAvailable();
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [upload, setUpload] = useState(false);
  useOpenFromUrl('upload', () => setUpload(true));
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const isAdmin = getUser()?.role === 'admin';
  const errors = useApi<any[]>(isAdmin ? '/system/errors' : null);
  const blockedList = useApi<any[]>(isAdmin ? '/blocked-files' : null);
  const recent = (errors.data ?? []).filter((e) => Date.now() - new Date(e.at).getTime() < 48 * 3600e3);
  const running = (jobs.data ?? []).some((j) => ACTIVE.includes(j.status));
  useEffect(() => { if (!running) return; const t = setInterval(() => { jobs.reload(); review.reload(); failed.reload(); }, 2500); return () => clearInterval(t); }, [running]); // eslint-disable-line
  // one or more folders, one per line: each becomes its own import (they run one after another)
  const folderList = folder.split(/\n+/).map((f) => f.trim()).filter(Boolean);
  const start = () => a.run(async () => {
    for (const f of folderList) await api('/imports', { body: { kind, folder_ref: f, send_consent: consent, use_ai: useAi, allow_blocked: isAdmin && allowBlocked } });
    setInfo(folderList.length > 1 ? `Started ${folderList.length} imports.` : null);
    setFolder(''); jobs.reload(); setTab('jobs');
  });
  const act = (path: string, msg: (r: any) => string) => a.run(async () => { const r = await api(path, { body: {} }); setInfo(msg(r)); jobs.reload(); });
  const merge = (from: number, into: number) => a.run(async () => { const r = await api(`/persons/${from}/merge-into/${into}`, { body: {} }); if (!r.ok) throw new Error(r.error); review.reload(); setInfo('Merged'); });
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
            <Field label={kind === 'drive' ? 'Drive folder links or IDs (one per line)' : 'Folder paths inside IMPORT_ROOT (one per line)'} hint={kind === 'drive' ? 'Add as many folders as you like. All sub-folders are included; folder names become searchable tags.' : 'For very large archives copied onto the server.'}>
              <textarea rows={3} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={kind === 'drive' ? 'https://drive.google.com/drive/folders/…\nhttps://drive.google.com/drive/folders/…' : 'contractors/java\ncontractors/sap'} />
            </Field>
            <label className="check-line"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> Send new people a consent and confirmation message (leave off for contractors you already work with)</label>
            {aiOn && <label className="check-line"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> Read these resumes with AI (uses credits for every file; the built-in rules are used otherwise)</label>}
            {isAdmin && <label className="check-line"><input type="checkbox" checked={allowBlocked} onChange={(e) => setAllowBlocked(e.target.checked)} /> Import blocked files too (files whose profiles were deleted with “don&apos;t import again”)</label>}
            <div><Button kind="primary" busy={a.busy} disabled={!folderList.length || (kind === 'drive' && !driveReady)} onClick={start}>{folderList.length > 1 ? `Start ${folderList.length} imports` : 'Start import'}</Button></div>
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
      {recent.length > 0 && <details className="card" style={{ padding: '10px 14px', marginBottom: 12 }}>
        <summary className="small" style={{ cursor: 'pointer' }}><b style={{ color: 'var(--bad)' }}>{recent.length} server problem{recent.length > 1 ? 's' : ''} in the last 48 hours</b> · imports keep going; send a screenshot of this to whoever supports RAX</summary>
        <table className="t" style={{ marginTop: 8 }}><tbody>{recent.slice(0, 15).map((e, i) => <tr key={i}><td className="small" style={{ whiteSpace: 'nowrap' }}>{dateTime(e.at)}</td><td className="small mono">{e.source}</td><td className="small">{e.message}{e.code ? ` (${e.code})` : ''}<div className="muted">{e.stack}</div></td></tr>)}</tbody></table>
      </details>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'jobs', label: `Imports${running ? ' (running)' : ''}` }, { id: 'review', label: `Review queue (${review.data?.length ?? 0})` }, { id: 'duplicates', label: 'Duplicate people' }, { id: 'dups', label: 'Duplicates skipped' }, { id: 'failed', label: `Failed (${failed.data?.length ?? 0})` }, ...(isAdmin ? [{ id: 'blocked', label: `Blocked files (${blockedList.data?.length ?? 0})` }] : [])]} />

      {tab === 'jobs' && (jobs.data?.length ?? 0) > 3 && <QuickSearch t={jt} placeholder="Search imports by folder, status, person…" />}
      {tab === 'review' && (review.data?.length ?? 0) > 3 && <QuickSearch t={rt} placeholder="Search file, person, reason…" />}
      {tab === 'failed' && (failed.data?.length ?? 0) > 3 && <QuickSearch t={ft} placeholder="Search file or error…" />}
      {tab === 'jobs' && <Card pad={false}>{!jobs.data ? <Loading /> : !jobs.data.length ? <Empty>No imports yet. Use “Upload folder or files” to bring in your resume archive.</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><jt.Th k="name">Import</jt.Th><jt.Th k="status">Status</jt.Th><jt.Th k="when">Progress</jt.Th><jt.Th k="created" className="n">New</jt.Th><jt.Th k="merged" className="n">Merged</jt.Th><jt.Th k="dups" className="n">Duplicates</jt.Th><jt.Th k="review" className="n">Review</jt.Th><jt.Th k="failed" className="n">Failed</jt.Th><th></th></tr></thead><tbody>
          {jt.rows.map((j) => {
            const c = j.counts ?? {}; const found = c.found ?? 0;
            const doneN = (c.processed ?? 0) + (c.review ?? 0) + (c.duplicate ?? 0) + (c.failed ?? 0);
            return (
              <tr key={j.id}>
                <td><b>{j.folder_ref || `#${j.id}`}</b><div className="small muted">{j.kind} · {dateTime(j.created_at)} · {j.created_by_name}</div></td>
                <td><Badge>{j.status}</Badge>{j.error && <div className="small" style={{ color: 'var(--bad)' }}>{j.error}</div>}{j.blocked_files > 0 && <div className="small" style={{ color: 'var(--warn)' }} title="Files whose profiles were deleted with “don't import again”">{j.blocked_files} blocked file{j.blocked_files > 1 ? 's' : ''} skipped</div>}</td>
                <td><div className="small">{doneN} of {found} read{c.pending ? ` · ${c.pending} waiting` : ''}</div><div className="bar"><div style={{ width: `${(doneN / Math.max(1, found)) * 100}%` }} /></div></td>
                <td className="n">{c.created ?? 0}</td><td className="n">{c.merged ?? 0}</td><td className="n">{(c.duplicate ?? 0) > 0 ? <a href="#" title="See which files were skipped and what they matched" onClick={(e) => { e.preventDefault(); setDupJob(String(j.id)); setTab('dups'); }}>{c.duplicate}</a> : 0}</td><td className="n">{c.review ?? 0}</td><td className="n">{c.failed ?? 0}</td>
                <td><div className="row" style={{ justifyContent: 'flex-end' }}>
                  {ACTIVE.includes(j.status) && <Button small kind="danger" onClick={() => act(`/imports/${j.id}/cancel`, () => 'Import stopped')}>Stop</Button>}
                  {!ACTIVE.includes(j.status) && <Link className="btn small" href={`/linkedin?import=${j.id}`}>LinkedIn</Link>}
                  {!ACTIVE.includes(j.status) && (c.failed ?? 0) > 0 && <Button small onClick={() => act(`/imports/${j.id}/retry-failed`, (r) => `Retrying ${r.retried} file(s)`)}>Retry failed</Button>}
                  {j.kind === 'drive' && j.status === 'done' && <Button small onClick={() => act(`/imports/${j.id}/sync`, () => 'Drive changes synced')}>Sync Drive</Button>}
                  {isAdmin && !ACTIVE.includes(j.status) && j.blocked_files > 0 && ['drive', 'local'].includes(j.kind) && <Button small title="Run this import again, this time bringing in the files that were blocked" onClick={() => confirm(`Import the ${j.blocked_files} blocked file(s) from this folder? Their profiles were deleted earlier with “don't import again”; they will be allowed from now on.`) && a.run(async () => { await api(`/imports/${j.id}/rerun`, { body: { allow_blocked: true } }); setInfo('Re-running the import with the blocked files included'); jobs.reload(); blockedList.reload(); })}>Import blocked files</Button>}
                  {isAdmin && !ACTIVE.includes(j.status) && <Button small kind="ghost" title="Read every resume in this import again, e.g. after a parser improvement" onClick={() => confirm('Re-read every resume in this import? Profiles are updated in place.') && act(`/imports/${j.id}/reprocess`, (r) => `Re-reading ${r.reprocessing} resume(s)`)}>Re-run</Button>}
                </div></td>
              </tr>);
          })}
        </tbody></table></div>)}</Card>}

      {tab === 'review' && <Card pad={false}>{!review.data ? <Loading /> : !review.data.length ? <Empty>Nothing to review</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><rt.Th k="file">File</rt.Th><rt.Th k="type">Type</rt.Th><rt.Th k="person">Person</rt.Th><rt.Th k="why">Why</rt.Th><th></th></tr></thead><tbody>
          {rt.rows.map((d) => <tr key={d.id}><td><a href={fileUrl(`/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{d.filename}</a><div className="small muted">{d.source} {d.source_path}</div></td>
            <td><Badge tone={d.sensitive ? 'red' : 'blue'}>{d.doc_class ?? '?'}</Badge></td>
            <td>{d.person_id ? <Link href={`/talent/${d.person_id}`}>{d.full_name}</Link> : '—'}</td>
            <td className="small">{d.error}{d.possible_duplicate_of && <> · <Link href={`/talent/${d.possible_duplicate_of}`}>compare #{d.possible_duplicate_of}</Link> <Button small kind="ghost" onClick={() => merge(d.person_id, d.possible_duplicate_of)}>Merge</Button></>}</td>
            <td>{d.person_id && <Button small kind="primary" onClick={() => setReviewId(d.person_id)}>Review</Button>}</td></tr>)}
        </tbody></table></div>)}</Card>}

      {tab === 'duplicates' && <Card><p style={{ margin: 0 }}>Duplicate people are now handled on the <Link href="/duplicates">Duplicates</Link> page: grouped records, AI checks, a field-by-field merge preview and one-click merging of the safe ones. A scan runs automatically after every import.</p></Card>}

      {tab === 'dups' && <Card pad={false} title="Files skipped as duplicates" actions={<select style={{ width: 'auto' }} value={dupJob} onChange={(e) => setDupJob(e.target.value)} aria-label="Import">
          <option value="">All imports (latest 500)</option>{(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{j.folder_ref || `Import #${j.id}`} · {dateTime(j.created_at)}</option>)}</select>}>
        <p className="small muted" style={{ margin: '10px 16px' }}>A file is skipped when the same file, or the same resume text in another format, was imported before. Each row says which profile already has it, including profiles archived in Junk clean-up (hidden from search). If the match is wrong, import it as a new profile, or merge it into the right one.</p>
        {!dups.data ? <Loading /> : !dups.data.length ? <Empty>No duplicates skipped{dupJob ? ' in this import' : ''}</Empty> : <div className="table-wrap"><table className="t">
          <thead><tr><th>File</th><th>What it matched, and what to do</th><th>When</th></tr></thead>
          <tbody>{dups.data.map((d) => <tr key={d.id}>
            <td style={{ maxWidth: 280 }}><b className="small">{d.filename}</b><div className="small muted">{d.source_path}</div></td>
            <td>{d.duplicate ? <DuplicateFile documentId={d.id} dup={d.duplicate} onDone={() => { jobs.reload(); }} /> : <span className="small">{d.error}</span>}</td>
            <td className="small" style={{ whiteSpace: 'nowrap' }}>{dateTime(d.created_at)}</td>
          </tr>)}</tbody></table></div>}
      </Card>}

      {tab === 'failed' && <Card pad={false}>{!(failed.data ?? []).length ? <Empty>No failures</Empty> : <table className="t"><thead><tr><ft.Th k="file">File</ft.Th><ft.Th k="why">Error</ft.Th></tr></thead><tbody>{ft.rows.map((d) => <tr key={d.id}><td>{d.filename}<div className="small muted">{d.source_path}</div></td><td className="small">{d.error}</td></tr>)}</tbody></table>}</Card>}

      {tab === 'blocked' && isAdmin && <Card title="Files blocked when their profiles were deleted" pad={false}
        actions={(blockedList.data?.length ?? 0) > 1 && <Button small onClick={() => confirm(`Allow all ${blockedList.data!.length} blocked files to be imported again?`) && a.run(async () => { const r = await api('/blocked-files/unblock', { body: { all: true } }); setInfo(`${r.unblocked} file(s) allowed again. Upload them again or re-run their imports.`); blockedList.reload(); jobs.reload(); })}>Allow all again</Button>}>
        <p className="small muted" style={{ margin: '10px 16px' }}>When a profile is deleted with “don&apos;t import again”, only a fingerprint of each resume file is kept, so the same file is skipped by later imports. Allow a file again to import it the next time it is uploaded or its folder is imported.</p>
        {!blockedList.data ? <Loading /> : !blockedList.data.length ? <Empty>No blocked files</Empty> : <div className="table-wrap"><table className="t">
          <thead><tr><th>File</th><th>Deleted profile</th><th>Reason</th><th>Blocked</th><th className="n">Skipped since</th><th></th></tr></thead>
          <tbody>{blockedList.data.map((b) => <tr key={b.sha256}>
            <td>{b.filename ?? <span className="muted">name not kept</span>}<div className="small muted mono" title={b.sha256}>{b.sha256.slice(0, 12)}…</div></td>
            <td>{b.person_name ?? <span className="muted">{b.filename ? '—' : 'removed at their request'}</span>}</td>
            <td className="small">{b.reason}</td>
            <td className="small">{dateTime(b.created_at)}{b.blocked_by ? <div className="muted">by {b.blocked_by}</div> : null}</td>
            <td className="n">{b.times_skipped}{b.last_skipped && <div className="small muted">last {dateTime(b.last_skipped)}</div>}</td>
            <td><Button small onClick={() => a.run(async () => { await api('/blocked-files/unblock', { body: { sha256: [b.sha256] } }); setInfo(`${b.filename ?? 'The file'} can be imported again: upload it again or re-run its import.`); blockedList.reload(); jobs.reload(); })}>Allow import again</Button></td>
          </tr>)}</tbody></table></div>}
      </Card>}

      {reviewId && <PersonReview personId={reviewId} onClose={() => { setReviewId(null); review.reload(); }} />}
      {upload && <UploadResumes onClose={() => { setUpload(false); review.reload(); jobs.reload(); }} onDone={() => jobs.reload()} />}
    </Page>
  );
}
