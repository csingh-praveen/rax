'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, ChipInput, Empty, Field, Snippet, label, useAction } from '@/lib/ui';

const MODES = [{ id: 'remote', label: 'Remote' }, { id: 'hybrid', label: 'Hybrid' }, { id: 'onsite', label: 'Work from office' }];
const SECTION_LABEL: Record<string, string> = { headline: 'Headline', summary: 'Summary', 'current role': 'Current role', 'past roles': 'Past roles', skills: 'Skills list', certifications: 'Certifications', resume: 'Resume text' };

export interface SearchCriteria { skills: string[]; skillMode: 'all' | 'any'; excludeSkills: string[]; countries: string[]; states: string[]; cities: string[]; workModes: string[]; expMin: string; expMax: string; statuses: string[] }

export const emptyCriteria = (): SearchCriteria => ({ skills: [], skillMode: 'all', excludeSkills: [], countries: [], states: [], cities: [], workModes: [], expMin: '', expMax: '', statuses: [] });

export function criteriaFromRequirement(r: any): SearchCriteria {
  return { ...emptyCriteria(), skills: r.must_skills ?? [], cities: (r.locations ?? []).map((l: any) => l.city).filter(Boolean),
    workModes: r.work_mode && r.work_mode !== 'any' ? [r.work_mode] : [], expMin: r.exp_min != null ? String(r.exp_min) : '', expMax: r.exp_max != null ? String(r.exp_max) : '' };
}

export function SearchPanel({ requirement, initial, onAdded }: { requirement?: any; initial?: SearchCriteria; onAdded?: () => void }) {
  const [c, setC] = useState<SearchCriteria>(initial ?? emptyCriteria());
  const [res, setRes] = useState<any>(null);
  const [added, setAdded] = useState<Record<number, boolean>>({});
  const a = useAction();
  const set = (p: Partial<SearchCriteria>) => setC((s) => ({ ...s, ...p }));
  const toggle = (k: 'workModes' | 'statuses', v: string) => set({ [k]: c[k].includes(v) ? c[k].filter((x) => x !== v) : [...c[k], v] } as any);

  const run = () => a.run(async () => setRes(await api('/search', { body: {
    skills: c.skills, skillMode: c.skillMode, excludeSkills: c.excludeSkills, countries: c.countries, states: c.states, cities: c.cities,
    workModes: c.workModes, statuses: c.statuses, expMin: c.expMin === '' ? undefined : Number(c.expMin), expMax: c.expMax === '' ? undefined : Number(c.expMax),
    requirementId: requirement?.id, limit: 100,
  } })));
  useEffect(() => { if (initial) run(); }, []); // eslint-disable-line

  const add = (personId: number) => a.run(async () => { await api('/submissions', { body: { requirement_id: requirement.id, person_id: personId } }); setAdded((s) => ({ ...s, [personId]: true })); onAdded?.(); });

  return (
    <div className="search-layout">
      <Card title="Search criteria">
        <div className="stack">
          <Field label="Technical skills"><ChipInput value={c.skills} onChange={(v) => set({ skills: v })} placeholder="e.g. Oracle Fusion SCM, OIC" /></Field>
          <div className="row"><span className="small">Match</span>
            <div className="seg"><button className={c.skillMode === 'all' ? 'on' : ''} onClick={() => set({ skillMode: 'all' })}>ALL skills</button><button className={c.skillMode === 'any' ? 'on' : ''} onClick={() => set({ skillMode: 'any' })}>ANY skill</button></div></div>
          <Field label="Exclude skills (NOT)"><ChipInput value={c.excludeSkills} onChange={(v) => set({ excludeSkills: v })} /></Field>
          <Field label="Country"><ChipInput value={c.countries} onChange={(v) => set({ countries: v })} placeholder="India" /></Field>
          <Field label="State"><ChipInput value={c.states} onChange={(v) => set({ states: v })} placeholder="Karnataka" /></Field>
          <Field label="City"><ChipInput value={c.cities} onChange={(v) => set({ cities: v })} placeholder="Bengaluru" /></Field>
          <Field label="Current work mode"><div className="checks">{MODES.map((m) => <label key={m.id}><input type="checkbox" checked={c.workModes.includes(m.id)} onChange={() => toggle('workModes', m.id)} />{m.label}</label>)}</div></Field>
          <Field label="Years of experience"><div className="row" style={{ flexWrap: 'nowrap' }}><input type="number" placeholder="min" value={c.expMin} onChange={(e) => set({ expMin: e.target.value })} /><span>to</span><input type="number" placeholder="max" value={c.expMax} onChange={(e) => set({ expMax: e.target.value })} /></div></Field>
          <Field label="Status"><div className="checks">{['candidate', 'bench', 'active', 'alumni'].map((s) => <label key={s}><input type="checkbox" checked={c.statuses.includes(s)} onChange={() => toggle('statuses', s)} />{label(s)}</label>)}</div></Field>
          <div className="row"><Button kind="primary" onClick={run} busy={a.busy}>Search</Button><Button kind="ghost" onClick={() => { setC(emptyCriteria()); setRes(null); }}>Clear</Button></div>
          <p className="small muted">Searches your contractor database: Drive imports, uploaded resumes, applications and past candidates.</p>
        </div>
      </Card>
      <Card title={res ? `${res.total} profile${res.total === 1 ? '' : 's'}` : 'Results'} pad={false}>
        <Alert>{a.error}</Alert>
        {!res ? <Empty>Set criteria and search</Empty> : !res.results.length ? <Empty>No profiles match. Try ANY instead of ALL, or widen the experience range.</Empty> : res.results.map((r: any) => (
          <div key={r.id} className="result">
            <div className="spread">
              <div className="row">
                {r.match_score != null && <span className={`score ${r.match_score >= 75 ? 'hi' : r.match_score >= 50 ? 'mid' : 'lo'}`} title={(r.match_reasons ?? []).join('\n')}>{r.match_score}</span>}
                <Link href={`/talent/${r.id}`}><b style={{ fontSize: 15 }}>{r.name}</b></Link>
                <span className="muted">{r.title}</span>
                {r.needs_review && <Badge tone="amber">needs review</Badge>}
              </div>
              <div className="row"><Badge>{r.status}</Badge>
                {requirement && <Button small kind={added[r.id] ? 'ghost' : 'primary'} disabled={added[r.id]} onClick={() => add(r.id)}>{added[r.id] ? 'Added' : 'Add to pipeline'}</Button>}</div>
            </div>
            <div className="result-meta">
              <div><span>Current organisation</span>{r.current_organisation ?? '—'}</div>
              <div><span>Current designation</span>{r.current_designation ?? '—'}</div>
              <div><span>Time in current role</span>{r.current_tenure ?? '—'}</div>
              <div><span>Employment type</span>{label(r.employment_type)}</div>
              <div><span>Work mode</span>{r.work_mode ? <>{label(r.work_mode === 'onsite' ? 'work_from_office' : r.work_mode)}{r.work_mode_verified ? ' ✓' : ''}</> : 'Not stated'}</div>
              <div><span>Location</span>{r.location || '—'}</div>
              <div><span>Total experience</span>{r.total_exp_years != null ? `${r.total_exp_years} yrs` : '—'}</div>
              <div><span>Primary stack</span>{(r.primary_stack ?? []).slice(0, 3).join(', ') || '—'}</div>
            </div>
            {r.keyword_hits?.length > 0 && (
              <div className="hits">{r.keyword_hits.map((h: any) => (
                <div key={h.term} className="hit-row">
                  <span className={`chip ${h.found ? 'hit' : 'miss'}`}>{h.term}</span>
                  <span>{h.found ? <><b className="small">{h.sections.map((s: string) => SECTION_LABEL[s] ?? s).join(' · ')}</b>{h.snippet && <> — <Snippet text={h.snippet} /></>}</> : <span className="muted">not found</span>}</span>
                </div>
              ))}</div>
            )}
          </div>
        ))}
      </Card>
    </div>
  );
}
