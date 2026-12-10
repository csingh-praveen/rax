'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, label, useAction, CheckAll } from '@/lib/ui';
import { Avatar, LinkedInLink } from '@/components/Profile';
import { ProfileDrawer } from '@/components/ProfileDrawer';
import { KeywordsFound } from '@/components/Highlight';

const PAGE = 25;

/** Best-suited candidates from the whole database for a requirement, found automatically from its JD. */
export function SuggestedCandidates({ requirement, onShortlisted }: { requirement: any; onShortlisted: () => void }) {
  const [res, setRes] = useState<any>(null);
  const [opts, setOpts] = useState({ include_pipeline: false, hide_active: true, min_score: 35 });
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState<number | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const q = (offset: number) => `/requirements/${requirement.id}/suggestions?offset=${offset}&limit=${PAGE}&include_pipeline=${opts.include_pipeline}&hide_active=${opts.hide_active}&min_score=${opts.min_score}`;
  const load = (more = false) => a.run(async () => {
    const r = await api(q(more ? res?.results.length ?? 0 : 0));
    setRes(more ? { ...r, results: [...res.results, ...r.results] } : r);
    if (!more) setSel(new Set());
  });
  useEffect(() => { load(); }, [requirement.id, requirement.must_skills?.join(), opts.include_pipeline, opts.hide_active, opts.min_score]); // eslint-disable-line
  const rows: any[] = res?.results ?? [];
  const shortlist = (ids: number[]) => a.run(async () => {
    for (const id of ids) await api('/submissions', { body: { requirement_id: requirement.id, person_id: id, stage: 'shortlisted' } });
    setInfo(`Shortlisted ${ids.length} candidate${ids.length === 1 ? '' : 's'}. They are in the Pipeline tab under Shortlisted.`);
    setRes((r: any) => ({ ...r, results: r.results.map((p: any) => (ids.includes(p.id) ? { ...p, in_pipeline: true, pipeline_stage: 'shortlisted' } : p)) }));
    setSel(new Set());
    onShortlisted();
  });
  const toggle = (id: number) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const open = shown !== null ? rows[shown] : null;
  return (
    <>
      <Alert>{a.error}</Alert><Alert tone="good">{info}</Alert>
      <Card pad={false} title={<span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>{rows.length > 0 && <CheckAll ids={rows.filter((r: any) => !r.in_pipeline).map((r: any) => r.id)} selected={sel} onChange={(ids) => setSel(new Set(ids))} label="Tick all" />}<span>{res ? `${res.total} suggested candidate${res.total === 1 ? '' : 's'}` : 'Finding the best matches…'}
          <span className="small muted" style={{ fontWeight: 400 }}> · matched on {(requirement.must_skills ?? []).length ? requirement.must_skills.join(', ') : 'the JD'}{res?.role ? `, role ${res.role}` : ''}, experience, location and work mode</span></span></span>}
        actions={<>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" style={{ width: 'auto' }} checked={opts.hide_active} onChange={(e) => setOpts({ ...opts, hide_active: e.target.checked })} />Hide people on assignment</label>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" style={{ width: 'auto' }} checked={opts.include_pipeline} onChange={(e) => setOpts({ ...opts, include_pipeline: e.target.checked })} />Show those already in the pipeline</label>
          <select className="small" style={{ width: 150 }} value={opts.min_score} onChange={(e) => setOpts({ ...opts, min_score: Number(e.target.value) })}>
            <option value={60}>Strong matches (60+)</option><option value={35}>Good matches (35+)</option><option value={0}>Everyone with a skill</option></select>
          {sel.size > 0 && <Button small kind="primary" busy={a.busy} onClick={() => shortlist([...sel])}>Shortlist {sel.size}</Button>}
        </>}>
        {!res ? <Loading /> : !rows.length ? <Empty>No matching profiles yet. Lower the match level, import more resumes, or check the must-have skills on the JD.</Empty> : rows.map((r, i) => (
          <div key={r.id} className="li-result">
            {!r.in_pipeline ? <input type="checkbox" style={{ width: 'auto', marginTop: 20 }} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /> : <span style={{ width: 13 }} />}
            <Avatar name={r.name} size={56} />
            <div className="who">
              <div className="row" style={{ gap: 6 }}>
                <button className="nm" onClick={() => setShown(i)}>{r.name}</button>
                {r.linkedin_url && <LinkedInLink url={r.linkedin_url} />}
                {r.in_pipeline && <Badge tone="green">{`in pipeline: ${label(r.pipeline_stage)}`}</Badge>}
                {r.status !== 'candidate' && <Badge>{label(r.status)}</Badge>}
                {r.quality === 'suspect' && <Badge tone="amber">check: real?</Badge>}
              </div>
              <div className="hl clamp2">{r.profile_headline ?? [r.current_designation, r.current_organisation].filter(Boolean).join(' at ')}</div>
              <div className="mt">{[r.location, r.total_exp_years != null ? `${r.total_exp_years} yrs` : null, r.work_mode ? label(r.work_mode === 'onsite' ? 'work_from_office' : r.work_mode) : null,
                r.availability && r.availability !== 'unknown' ? label(r.availability) : null, r.notice_days != null ? `${r.notice_days} days notice` : null].filter(Boolean).join(' · ')}</div>
              {(r.tech_roles ?? []).length > 0 && <div className="sk">{(r.tech_roles ?? []).slice(0, 2).map((x: string) => <span key={x} className="pill blue" style={{ padding: '1px 8px', fontSize: 11.5 }}>{x}</span>)}</div>}
              <KeywordsFound hits={r.keyword_hits} max={4} />
              {(r.match_reasons ?? []).length > 0 && <div className="cur small">{r.match_reasons.join(' · ')}</div>}
            </div>
            <div className="li-act">
              <span className={`ring ${r.match_score >= 75 ? 'hi' : r.match_score >= 50 ? 'mid' : 'lo'}`} title="Match with the JD">{r.match_score}</span>
              <Button small onClick={() => setShown(i)}>View profile</Button>
              {r.in_pipeline ? <Link className="btn small" href="#" onClick={(e) => { e.preventDefault(); onShortlisted(); }}>In pipeline</Link>
                : <Button small kind="primary" busy={a.busy} onClick={() => shortlist([r.id])}>Shortlist</Button>}
            </div>
          </div>))}
        {res && rows.length < res.total && <div style={{ padding: 16, textAlign: 'center' }}><Button busy={a.busy} onClick={() => load(true)}>Show more ({res.total - rows.length} more)</Button></div>}
      </Card>
      {open && <ProfileDrawer id={open.id} hit={open} onDeleted={() => load()} onClose={() => setShown(null)} position={`${shown! + 1} of ${res.total}`}
        onPrev={shown! > 0 ? () => setShown(shown! - 1) : undefined}
        onNext={shown! < rows.length - 1 ? () => setShown(shown! + 1) : undefined}
        actions={open.in_pipeline ? <Badge tone="green">in pipeline</Badge> : <Button small kind="primary" onClick={() => shortlist([open.id])}>Shortlist</Button>} />}
    </>
  );
}
