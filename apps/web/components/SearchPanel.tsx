'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, ChipInput, Empty, Field, Snippet, label, useAction } from '@/lib/ui';
import { Avatar, LinkedInLink } from '@/components/Profile';
import { KeywordsFound } from '@/components/Highlight';
import { ProfileDrawer } from '@/components/ProfileDrawer';

const MODES = [{ id: 'remote', label: 'Remote' }, { id: 'hybrid', label: 'Hybrid' }, { id: 'onsite', label: 'Work from office' }];
const SECTION_LABEL: Record<string, string> = { headline: 'Headline', summary: 'Summary', 'current role': 'Current role', 'past roles': 'Past roles', projects: 'Projects', skills: 'Skills list', certifications: 'Certifications', education: 'Education', other: 'Other sections', resume: 'Resume text' };

export interface SearchCriteria { skills: string[]; skillMode: 'all' | 'any'; excludeSkills: string[]; countries: string[]; states: string[]; cities: string[]; workModes: string[]; expMin: string; expMax: string; statuses: string[];
  text: string; practices: string[]; roleFamilies: string[]; seniorities: string[]; tags: string[]; availability: string[]; sort: string }

export const emptyCriteria = (): SearchCriteria => ({ skills: [], skillMode: 'all', excludeSkills: [], countries: [], states: [], cities: [], workModes: [], expMin: '', expMax: '', statuses: [],
  text: '', practices: [], roleFamilies: [], seniorities: [], tags: [], availability: [], sort: 'relevance' });
const FACET_LABEL: Record<string, string> = { practice: 'Practice', role_family: 'Role family', seniority: 'Seniority', city: 'City', work_mode: 'Work mode', availability: 'Availability', status: 'Status', folder: 'Folder' };
const FACET_KEY: Record<string, keyof SearchCriteria> = { practice: 'practices', role_family: 'roleFamilies', seniority: 'seniorities', city: 'cities', work_mode: 'workModes', availability: 'availability', status: 'statuses', folder: 'tags' };

export function criteriaFromRequirement(r: any): SearchCriteria {
  return { ...emptyCriteria(), skills: r.must_skills ?? [], cities: (r.locations ?? []).map((l: any) => l.city).filter(Boolean),
    workModes: r.work_mode && r.work_mode !== 'any' ? [r.work_mode] : [], expMin: r.exp_min != null ? String(r.exp_min) : '', expMax: r.exp_max != null ? String(r.exp_max) : '' };
}

export function SearchPanel({ requirement, initial, onAdded }: { requirement?: any; initial?: SearchCriteria; onAdded?: () => void }) {
  const [c, setC] = useState<SearchCriteria>(initial ?? emptyCriteria());
  const [res, setRes] = useState<any>(null);
  const [added, setAdded] = useState<Record<number, boolean>>({});
  const [view, setView] = useState<'profiles' | 'details'>('profiles');
  const [open, setOpen] = useState<number | null>(null); // index of the result shown in the drawer
  const a = useAction();
  const set = (p: Partial<SearchCriteria>) => setC((s) => ({ ...s, ...p }));
  const toggle = (k: 'workModes' | 'statuses', v: string) => set({ [k]: c[k].includes(v) ? c[k].filter((x) => x !== v) : [...c[k], v] } as any);

  const body = (crit: SearchCriteria, offset = 0) => ({
    skills: crit.skills, skillMode: crit.skillMode, excludeSkills: crit.excludeSkills, countries: crit.countries, states: crit.states, cities: crit.cities,
    workModes: crit.workModes, statuses: crit.statuses, expMin: crit.expMin === '' ? undefined : Number(crit.expMin), expMax: crit.expMax === '' ? undefined : Number(crit.expMax),
    text: crit.text || undefined, practices: crit.practices, roleFamilies: crit.roleFamilies, seniorities: crit.seniorities, tags: crit.tags, availability: crit.availability,
    sort: crit.sort, requirementId: requirement?.id, limit: 50, offset, facets: offset === 0,
  });
  const run = (crit: SearchCriteria = c) => a.run(async () => setRes(await api('/search', { body: body(crit) })));
  const more = () => a.run(async () => { const r = await api('/search', { body: body(c, res.results.length) }); setRes({ ...res, results: [...res.results, ...r.results] }); });
  // clicking a facet toggles it as a filter and searches again
  const toggleFacet = (facet: string, value: string) => {
    const key = FACET_KEY[facet]; const cur = c[key] as string[];
    const next = { ...c, [key]: cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value] } as SearchCriteria;
    setC(next); run(next);
  };
  useEffect(() => { if (initial) run(); }, []); // eslint-disable-line

  const add = (personId: number) => a.run(async () => { await api('/submissions', { body: { requirement_id: requirement.id, person_id: personId } }); setAdded((s) => ({ ...s, [personId]: true })); onAdded?.(); });

  return (
    <div className="search-layout">
      <Card title="Search criteria">
        <div className="stack">
          <Field label="Keywords" hint="Name, email, or any word in the resume"><input value={c.text} onChange={(e) => set({ text: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && run()} /></Field>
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
          <Field label="Sort by"><select value={c.sort} onChange={(e) => set({ sort: e.target.value })}><option value="relevance">Best match</option><option value="recent">Newest resume</option><option value="experience">Most experience</option><option value="name">Name</option></select></Field>
          <div className="row"><Button kind="primary" onClick={() => run()} busy={a.busy}>Search</Button><Button kind="ghost" onClick={() => { setC(emptyCriteria()); setRes(null); }}>Clear</Button></div>
          <p className="small muted">Searches your contractor database: Drive imports, uploaded resumes, applications and past candidates.</p>
        </div>
      </Card>
      <Card title={res ? `${res.total} profile${res.total === 1 ? '' : 's'}` : 'Results'} pad={false}
        actions={res?.results?.length > 0 && <div className="seg"><button className={view === 'profiles' ? 'on' : ''} onClick={() => setView('profiles')}>Profiles</button><button className={view === 'details' ? 'on' : ''} onClick={() => setView('details')}>Details</button></div>}>
        <Alert>{a.error}</Alert>
        {res?.facets && (
          <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--line-2)' }} className="stack">
            {Object.entries(res.facets).filter(([k, v]: any) => FACET_KEY[k] && (v.length > 1 || ((c[FACET_KEY[k]] as string[]) ?? []).length > 0)).map(([k, vals]: any) => (
              <div key={k} className="row" style={{ gap: 6 }}>
                <span className="small muted" style={{ width: 90 }}>{FACET_LABEL[k] ?? k}</span>
                {vals.map((f: any) => {
                  const on = ((c[FACET_KEY[k]] as string[]) ?? []).map((x) => x.toLowerCase()).includes(String(f.value).toLowerCase());
                  return <button key={f.value} className={`chip ${on ? '' : 'plain'}`} style={{ cursor: 'pointer', border: 0 }} onClick={() => toggleFacet(k, f.value)}>{String(f.value).replace(/^folder:/, '')} <b>{f.n}</b></button>;
                })}
              </div>))}
          </div>
        )}
        {!res ? <Empty>Set criteria and search</Empty> : !res.results.length ? <Empty>No profiles match. Try ANY instead of ALL, or widen the experience range.</Empty> : view === 'profiles' ? res.results.map((r: any, i: number) => (
          <div key={r.id} className="li-result">
            <Avatar name={r.name} size={56} />
            <div className="who">
              <div className="row" style={{ gap: 6 }}>
                <button className="nm" onClick={() => setOpen(i)}>{r.name}</button>
                {r.linkedin_url && <LinkedInLink url={r.linkedin_url} />}
                {r.needs_review && <Badge tone="amber">needs review</Badge>}
                {['junk', 'suspect'].includes(r.quality) && <Badge tone="red">{r.quality === 'junk' ? 'likely junk' : 'check: real?'}</Badge>}
                {r.status !== 'candidate' && <Badge>{label(r.status)}</Badge>}
              </div>
              <div className="hl clamp2">{r.profile_headline ?? r.title ?? [r.current_designation, r.current_organisation].filter(Boolean).join(' at ')}</div>
              <div className="mt">{[r.location, r.total_exp_years != null ? `${r.total_exp_years} yrs` : null, r.work_mode ? `${label(r.work_mode === 'onsite' ? 'work_from_office' : r.work_mode)}${r.work_mode_verified ? ' ✓' : ''}` : null, r.availability && r.availability !== 'unknown' ? label(r.availability) : null].filter(Boolean).join(' · ')}</div>
              {(r.current_designation || r.current_organisation) && <div className="cur"><b>Current:</b> {[r.current_designation, r.current_organisation].filter(Boolean).join(' at ')}{r.current_tenure ? ` · ${r.current_tenure}` : ''}</div>}
              <div className="sk">
                {(r.tech_roles ?? []).map((x: string) => <span key={x} className="pill blue" style={{ padding: '1px 8px', fontSize: 11.5 }}>{x}</span>)}
                {!(r.keyword_hits ?? []).length && (r.top_skills ?? []).slice(0, 6).map((x: string) => <span key={x} className="chip plain">{x}</span>)}
              </div>
              <KeywordsFound hits={r.keyword_hits} max={4} />
            </div>
            <div className="li-act">
              {r.match_score != null && <span className={`ring ${r.match_score >= 75 ? 'hi' : r.match_score >= 50 ? 'mid' : 'lo'}`} title={(r.match_reasons ?? []).join('\n')}>{r.match_score}</span>}
              <Button small onClick={() => setOpen(i)}>View profile</Button>
              {requirement && <Button small kind={added[r.id] ? 'ghost' : 'primary'} disabled={added[r.id]} onClick={() => add(r.id)}>{added[r.id] ? 'Added' : 'Add to pipeline'}</Button>}
            </div>
          </div>
        )) : res.results.map((r: any) => (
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
              <div><span>Practice · role</span>{r.practice ?? '—'}{r.role_family ? ` · ${r.role_family}` : ''}</div>
              <div><span>Seniority</span>{r.seniority ?? '—'}</div>
            </div>
            {r.keyword_hits?.length > 0 && (
              <div className="hits">{r.keyword_hits.map((h: any) => (
                <div key={h.term} className="hit-row">
                  <span className={`chip ${h.found ? 'hit' : 'miss'}`}>{h.term}</span>
                  <span>{h.found ? (h.places?.length ? h.places.map((pl: any, k: number) => <div key={k}><b className="small">{pl.where}</b> — <Snippet text={pl.snippet} /></div>)
                    : <><b className="small">{h.sections.map((s: string) => SECTION_LABEL[s] ?? s).join(' · ')}</b>{h.snippet && <> — <Snippet text={h.snippet} /></>}</>) : <span className="muted">not found</span>}</span>
                </div>
              ))}</div>
            )}
          </div>
        ))}
        {res && res.results.length < res.total && <div style={{ padding: 16, textAlign: 'center' }}><Button onClick={more} busy={a.busy}>Load more ({res.total - res.results.length} more)</Button></div>}
      </Card>
      {open !== null && res?.results?.[open] && <ProfileDrawer id={res.results[open].id} hit={res.results[open]} onDeleted={() => { setRes({ ...res, results: res.results.filter((_: any, i: number) => i !== open) }); }} onClose={() => setOpen(null)}
        position={`${open + 1} of ${res.total}`}
        onPrev={open > 0 ? () => setOpen(open - 1) : undefined}
        onNext={open < res.results.length - 1 ? () => setOpen(open + 1) : res.results.length < res.total ? () => { more(); setOpen(open + 1); } : undefined}
        actions={requirement && <Button small kind={added[res.results[open].id] ? 'ghost' : 'primary'} disabled={added[res.results[open].id]} onClick={() => add(res.results[open].id)}>{added[res.results[open].id] ? 'Added' : 'Add to pipeline'}</Button>} />}
    </div>
  );
}
