'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Button, Loading, Modal, useAction } from '@/lib/ui';

const REASONS = ['Duplicate or test record', 'Junk (not a candidate)', 'Candidate asked to be removed', 'Outdated profile', 'Other'];

/** Permanently delete one or more candidate profiles (admin). */
export function DeleteProfiles({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: (r: any) => void }) {
  const [preview, setPreview] = useState<any[] | null>(null);
  const [reason, setReason] = useState(REASONS[0]);
  const [block, setBlock] = useState(true);
  const [sure, setSure] = useState(false);
  const a = useAction();
  useEffect(() => { a.run(async () => setPreview(await api('/persons/delete-preview', { body: { ids } }))); }, [ids.join(',')]); // eslint-disable-line
  const ok = (preview ?? []).filter((p) => !p.blocked);
  const blocked = (preview ?? []).filter((p) => p.blocked);
  const sum = (k: string) => ok.reduce((s, p) => s + (p[k] ?? 0), 0);
  const go = () => a.run(async () => onDone(await api('/persons/delete', { body: { ids: ok.map((p) => p.id), reason, block_files: block } })));
  return (
    <Modal title={ids.length === 1 ? 'Delete this profile' : `Delete ${ids.length} profiles`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      {!preview ? <Loading /> : <div className="stack">
        {ok.length > 0 && <div className="small">
          {ok.length === 1 ? <><b>{ok[0].full_name}</b> will be deleted for good,</> : <><b>{ok.length} profiles</b> will be deleted for good,</>} with their work history, skills,
          {' '}{sum('documents')} uploaded file{sum('documents') === 1 ? '' : 's'}{sum('pipeline') ? `, ${sum('pipeline')} pipeline entr${sum('pipeline') === 1 ? 'y' : 'ies'}` : ''}{sum('resumes') ? `, ${sum('resumes')} generated resume${sum('resumes') === 1 ? '' : 's'}` : ''} and any bank details.
          Sent messages stay in the message log without the name. This cannot be undone; to hide a profile but keep it, use Archive in the Junk check instead.
          {ok.length > 1 && ok.length <= 12 && <div className="muted" style={{ marginTop: 4 }}>{ok.map((p) => p.full_name).join(', ')}</div>}
        </div>}
        {blocked.length > 0 && <Alert tone="warn">{blocked.length === 1 ? `${blocked[0].full_name} has` : `${blocked.length} people have`} assignments or payouts, so {blocked.length === 1 ? 'it is' : 'they are'} kept for the accounts. Archive instead.</Alert>}
        {ok.length > 0 && <>
          <label className="small"><b>Reason</b><select value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
          <label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={block} onChange={(e) => setBlock(e.target.checked)} /> Don&apos;t import these resume files again (only a fingerprint of each file is kept)</label>
          {block && <div className="small muted" style={{ marginTop: -6 }}>You can change your mind later: an admin can allow them again under Imports &amp; review → Blocked files, or tick “Import blocked files too” when importing.</div>}
          <label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand this deletes {ok.length === 1 ? 'the profile' : 'these profiles'} permanently</label>
        </>}
        <div className="modal-foot"><Button onClick={onClose}>Cancel</Button>
          {ok.length > 0 && <Button kind="danger" busy={a.busy} disabled={!sure} onClick={go}>Delete {ok.length === 1 ? 'profile' : `${ok.length} profiles`}</Button>}</div>
      </div>}
    </Modal>
  );
}
