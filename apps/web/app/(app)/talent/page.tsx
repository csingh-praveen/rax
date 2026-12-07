'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Alert, Badge, Button, Card, Empty, Loading, Page, label, useApi } from '@/lib/ui';
import { UploadResumes } from '@/components/UploadResumes';

export default function TalentPage() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [upload, setUpload] = useState(false);
  const { data, error, reload } = useApi(`/persons?limit=200${status ? `&status=${status}` : ''}${q ? `&text=${encodeURIComponent(q)}` : ''}`, [status, q]);
  return (
    <Page title="Contractor database" subtitle="Everyone you have worked with or could place: candidates, active contractors, bench and alumni"
      actions={<><Link className="btn" href="/imports">Import from Google Drive</Link><Button kind="primary" onClick={() => setUpload(true)}>Upload resumes</Button></>}>
      <div className="row" style={{ marginBottom: 12 }}>
        <form onSubmit={(e) => { e.preventDefault(); setQ(text); }} className="row"><input style={{ width: 280 }} placeholder="Name, email, keyword…" value={text} onChange={(e) => setText(e.target.value)} /><Button type="submit">Find</Button></form>
        <div className="seg">{['', 'candidate', 'active', 'bench', 'alumni', 'do_not_engage'].map((s) => <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s ? label(s) : 'All'}</button>)}</div>
        <Link href="/sourcing" className="small">Advanced search →</Link>
      </div>
      <Alert>{error}</Alert>
      <Card pad={false}>
        {!data ? <Loading /> : !data.results.length ? <Empty>No people yet. Import a Drive folder or upload resumes.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Name</th><th>Current role</th><th>Practice / stack</th><th>Exp</th><th>Location · mode</th><th>Availability</th><th>Status</th></tr></thead>
            <tbody>{data.results.map((p: any) => (
              <tr key={p.id} className="click" onClick={() => router.push(`/talent/${p.id}`)}>
                <td><b>{p.name}</b>{p.needs_review && <> <Badge tone="amber">review</Badge></>}<div className="small muted">{p.title}</div></td>
                <td>{p.current_designation ?? '—'}<div className="small muted">{p.current_organisation ?? ''}{p.current_tenure ? ` · ${p.current_tenure}` : ''}</div></td>
                <td>{p.practice ?? '—'}<div className="small muted">{(p.primary_stack ?? []).slice(0, 3).join(', ')}</div></td>
                <td>{p.total_exp_years != null ? `${p.total_exp_years} yrs` : '—'}</td>
                <td>{p.location || '—'}<div className="small muted">{p.work_mode ?? 'mode not stated'}</div></td>
                <td><Badge tone={p.availability === 'available' ? 'green' : p.availability === 'ending_soon' ? 'amber' : 'gray'}>{p.availability}</Badge></td>
                <td><Badge>{p.status}</Badge></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {upload && <UploadResumes onClose={() => { setUpload(false); reload(); }} />}
    </Page>
  );
}
