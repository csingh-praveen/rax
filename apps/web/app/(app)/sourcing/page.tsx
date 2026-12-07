'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button, Loading, Page, useApi } from '@/lib/ui';
import { SearchPanel, criteriaFromRequirement } from '@/components/SearchPanel';
import { UploadResumes } from '@/components/UploadResumes';

function Sourcing() {
  const sp = useSearchParams();
  const reqs = useApi<any[]>('/requirements');
  const [reqId, setReqId] = useState(sp.get('requirement') ?? '');
  const [upload, setUpload] = useState(false);
  const req = (reqs.data ?? []).find((r) => String(r.id) === reqId);
  return (
    <Page title="Sourcing & search" subtitle="Boolean skill search with location, work mode and experience filters; upload resumes manually"
      actions={<>
        <select style={{ width: 300 }} value={reqId} onChange={(e) => setReqId(e.target.value)}>
          <option value="">No requirement (free search)</option>
          {(reqs.data ?? []).filter((r) => !['filled', 'cancelled'].includes(r.status)).map((r) => <option key={r.id} value={r.id}>{r.client}: {r.title}</option>)}
        </select>
        <Button kind="primary" onClick={() => setUpload(true)}>Upload resumes</Button></>}>
      <SearchPanel key={req ? `r${req.id}` : 'free'} requirement={req} initial={req ? criteriaFromRequirement(req) : undefined} />
      {upload && <UploadResumes requirementId={req?.id} onClose={() => setUpload(false)} />}
    </Page>
  );
}

export default function Page_() { return <Suspense fallback={<Loading />}><Sourcing /></Suspense>; }
