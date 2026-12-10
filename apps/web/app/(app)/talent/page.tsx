'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Alert, Badge, Button, Card, Empty, Loading, Page, label, useApi } from '@/lib/ui';
import { UploadResumes } from '@/components/UploadResumes';
import { ProfileDrawer } from '@/components/ProfileDrawer';
import { ProfileCard, Avatar } from '@/components/Profile';

export default function TalentPage() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<'name' | 'text'>('name');
  const [sort, setSort] = useState('recent');
  const [upload, setUpload] = useState(false);
  const [view, setView] = useState<'cards' | 'table'>('cards');
  const [open, setOpen] = useState<number | null>(null);
  const { data, error, reload } = useApi(`/persons?limit=200${status === 'archived' ? '&archived=true' : status ? `&status=${status}` : ''}${q ? `&${mode}=${encodeURIComponent(q)}` : ''}&sort=${sort}`, [status, q, mode, sort]);
  return (
    <Page title="Contractor database" subtitle="Everyone you have worked with or could place: candidates, active contractors, bench and alumni"
      actions={<><Link className="btn" href="/imports">Import from Google Drive</Link><Button kind="primary" onClick={() => setUpload(true)}>Upload resumes</Button></>}>
      <div className="row" style={{ marginBottom: 12 }}>
        <form onSubmit={(e) => { e.preventDefault(); setQ(text.trim()); }} className="row">
          <select value={mode} onChange={(e) => setMode(e.target.value as any)} aria-label="Search in" style={{ width: 'auto' }}><option value="name">Name</option><option value="text">Anywhere in profile</option></select>
          <input style={{ width: 280 }} placeholder={mode === 'name' ? 'Contractor name…' : 'Keyword, skill, email…'} value={text} onChange={(e) => setText(e.target.value)} /><Button type="submit">Find</Button></form>
        <div className="seg">{['', 'candidate', 'active', 'bench', 'alumni', 'do_not_engage', 'archived'].map((s) => <button key={s} className={status === s ? 'on' : ''} onClick={() => setStatus(s)}>{s ? label(s) : 'All'}</button>)}</div>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort" style={{ width: 'auto' }}><option value="recent">Newest resume first</option><option value="name">Name A–Z</option><option value="experience">Most experience</option><option value="relevance">Best name match</option></select>
        <div className="seg"><button className={view === 'cards' ? 'on' : ''} onClick={() => setView('cards')}>Profiles</button><button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>Table</button></div>
        <Link href="/roles" className="small">Browse by role →</Link>
        <Link href="/sourcing" className="small">Advanced search →</Link>
      </div>
      <Alert>{error}</Alert>
      {view === 'cards' && data?.results.length > 0 && <div className="pcard-grid">{data.results.map((p: any, i: number) => <ProfileCard key={p.id} p={p} onOpen={() => setOpen(i)} />)}</div>}
      {(view === 'table' || !data?.results.length) && <Card pad={false}>
        {!data ? <Loading /> : !data.results.length ? <Empty>No people yet. Import a Drive folder or upload resumes.</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Name</th><th>Current role</th><th>Technical role / stack</th><th>Exp</th><th>Location · mode</th><th>Availability</th><th>Status</th></tr></thead>
            <tbody>{data.results.map((p: any) => (
              <tr key={p.id} className="click" onClick={() => router.push(`/talent/${p.id}`)}>
                <td><div className="row" style={{ flexWrap: 'nowrap' }}><Avatar name={p.name} size={34} /><div><b>{p.name}</b>{p.needs_review && <> <Badge tone="amber">review</Badge></>}<div className="small muted clamp2">{p.profile_headline ?? p.title}</div></div></div></td>
                <td>{p.current_designation ?? '—'}<div className="small muted">{p.current_organisation ?? ''}{p.current_tenure ? ` · ${p.current_tenure}` : ''}</div></td>
                <td>{(p.tech_roles ?? [])[0] ?? p.practice ?? '—'}<div className="small muted">{(p.primary_stack ?? []).slice(0, 3).join(', ')}</div></td>
                <td>{p.total_exp_years != null ? `${p.total_exp_years} yrs` : '—'}</td>
                <td>{p.location || '—'}<div className="small muted">{p.work_mode ?? 'mode not stated'}</div></td>
                <td><Badge tone={p.availability === 'available' ? 'green' : p.availability === 'ending_soon' ? 'amber' : 'gray'}>{p.availability}</Badge></td>
                <td><Badge>{p.status}</Badge></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>}
      {open !== null && data?.results?.[open] && <ProfileDrawer id={data.results[open].id} hit={data.results[open]} onDeleted={() => reload()} onClose={() => setOpen(null)} position={`${open + 1} of ${data.results.length}`}
        onPrev={open > 0 ? () => setOpen(open - 1) : undefined} onNext={open < data.results.length - 1 ? () => setOpen(open + 1) : undefined} />}
      {upload && <UploadResumes onClose={() => { setUpload(false); reload(); }} />}
    </Page>
  );
}
