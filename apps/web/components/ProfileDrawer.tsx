'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getUser, downloadUrl, originalResume } from '@/lib/api';
import { Alert, Button, Loading, useApi } from '@/lib/ui';
import { LinkedInProfile } from '@/components/LinkedInProfile';
import { KeywordsFound } from '@/components/Highlight';
import { DeleteProfiles } from '@/components/DeleteProfiles';

/** Slide-over LinkedIn-style profile for browsing search results without leaving the list. */
export function ProfileDrawer({ id, onClose, onPrev, onNext, position, actions, hit, onDeleted }: { id: number; onClose: () => void; onPrev?: () => void; onNext?: () => void; position?: string; actions?: React.ReactNode; hit?: { keyword_hits?: any[]; highlight?: string[] }; onDeleted?: () => void }) {
  const [del, setDel] = useState(false);
  const { data, error, reload } = useApi(`/persons/${id}`, [id]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' || e.key === 'j') onNext?.();
      if (e.key === 'ArrowLeft' || e.key === 'k') onPrev?.();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose, onNext, onPrev]);
  const user = getUser();
  return (
    <>
      <div className="drawer-shade" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="Candidate profile">
        <div className="drawer-head">
          <div className="row" style={{ gap: 6 }}>
            <Button small onClick={onPrev} disabled={!onPrev} title="Previous (←)">‹ Prev</Button>
            <Button small onClick={onNext} disabled={!onNext} title="Next (→)">Next ›</Button>
            {position && <span className="small muted">{position}</span>}
          </div>
          <div className="row" style={{ gap: 6 }}>
            {actions}
            {user?.role === 'admin' && <Button small kind="ghost" onClick={() => setDel(true)} title="Delete this profile">Delete</Button>}
            {(() => { const o = originalResume(data?.documents, user?.role); return o ? <a className="btn small" href={downloadUrl(o.id)} download={o.filename} title={`Download ${o.filename} as uploaded`}>Resume ↓</a> : null; })()}
            <Link className="btn small" href={`/talent/${id}`} target="_blank">Open full profile</Link>
            {user?.role !== 'finance' && <Link className="btn small" href={`/talent/${id}/edit`} target="_blank">Edit</Link>}
            <Button small kind="ghost" onClick={onClose} title="Close (Esc)">✕</Button>
            {del && <DeleteProfiles ids={[id]} onClose={() => setDel(false)} onDone={(r) => { setDel(false); if (r.deleted) { onDeleted?.(); onClose(); } }} />}
          </div>
        </div>
        <div className="drawer-body">
          {hit?.keyword_hits?.length ? <div className="drawer-kw"><b className="small">Where the keywords appear</b> <span className="small muted">(highlighted in yellow below)</span><KeywordsFound hits={hit.keyword_hits} max={12} /></div> : null}
          {error ? <Alert>{error}</Alert> : !data ? <Loading /> : <LinkedInProfile data={data} onChanged={reload} canEdit={user?.role !== 'finance'} compact highlight={hit?.highlight} />}
        </div>
      </aside>
    </>
  );
}
