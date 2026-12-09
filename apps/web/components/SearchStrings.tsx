'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, ChipInput, Field, Loading, useAction } from '@/lib/ui';

const WHERE: Record<string, { title: string; hint: string }> = {
  linkedin: { title: 'LinkedIn search (people)', hint: 'Paste into the LinkedIn search bar, or click Open. Then add filters: Locations, Current / Past company, Industry.' },
  recruiter: { title: 'LinkedIn Recruiter / Recruiter Lite', hint: 'Paste each into the matching box of a new Recruiter project search.' },
  google: { title: 'Google X-ray (public LinkedIn profiles)', hint: 'Finds profiles outside your network; works without a LinkedIn subscription.' },
};

/** Boolean search strings for sourcing by hand on LinkedIn, built from the JD; editable, optionally improved by AI. */
export function SearchStrings({ requirementId }: { requirementId: number }) {
  const [data, setData] = useState<any>(null);
  const [inputs, setInputs] = useState<any>(null);
  const [edit, setEdit] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const a = useAction();
  const load = (body?: any) => a.run(async () => {
    const r = await api(`/requirements/${requirementId}/search-strings`, body ? { body } : undefined);
    setData(r); setInputs(r.inputs);
  });
  useEffect(() => { load(); }, [requirementId]); // eslint-disable-line
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
    setCopied(id); setTimeout(() => setCopied(null), 1500);
  };
  const set = (k: string, v: any) => setInputs({ ...inputs, [k]: v });
  return (
    <Card title="LinkedIn search strings" actions={<>
      <Button small onClick={() => setEdit(!edit)}>{edit ? 'Hide inputs' : 'Adjust titles & skills'}</Button>
      {data?.ai_enabled && <Button small kind="ghost" busy={a.busy} onClick={() => load({ ai: true })}>Improve with AI (credits)</Button>}
    </>}>
      <Alert>{a.error}</Alert>
      <p className="small muted" style={{ marginTop: 0 }}>Built from this JD: job titles people actually use, each must-have skill with the spellings found on profiles, and words that pull in the wrong people (recruiters, interns). Start with <b>Best match</b>; if it returns too few people, use <b>Skills only</b> or <b>Broad</b>.</p>
      {edit && inputs && <div className="card" style={{ padding: 12, marginBottom: 12, background: '#fafbfc' }}>
        <div className="form">
          <Field label="Job titles (any of)" span={2}><ChipInput value={inputs.titles} onChange={(v) => set('titles', v)} placeholder="e.g. Data Engineer" /></Field>
          {[0, 1, 2, 3].map((g) => <Field key={g} label={`Must-have ${g + 1} (any spelling)`}><ChipInput value={inputs.skills[g] ?? []} onChange={(v) => { const s = [...inputs.skills]; s[g] = v; set('skills', s.filter((x: string[], i: number) => x?.length || i < g)); }} placeholder="Skill, Enter" /></Field>)}
          <Field label="Nice to have"><ChipInput value={inputs.optional} onChange={(v) => set('optional', v)} /></Field>
          <Field label="Locations"><ChipInput value={inputs.locations} onChange={(v) => set('locations', v)} placeholder="City" /></Field>
          <Field label="Exclude profiles mentioning" span={2}><ChipInput value={inputs.exclude} onChange={(v) => set('exclude', v)} /></Field>
        </div>
        <div className="row" style={{ marginTop: 8 }}><Button small kind="primary" busy={a.busy} onClick={() => load({ inputs: { ...inputs, skills: inputs.skills.filter((g: string[]) => g?.length) } })}>Rebuild strings</Button>
          <Button small kind="ghost" onClick={() => load()}>Reset to JD</Button></div>
      </div>}
      {!data ? <Loading /> : ['linkedin', 'recruiter', 'google'].map((w) => {
        const list = data.strings.filter((s: any) => s.where === w);
        if (!list.length) return null;
        return (
          <div key={w} style={{ marginBottom: 14 }}>
            <div className="spread"><b>{WHERE[w].title}</b><span className="small muted">{WHERE[w].hint}</span></div>
            {list.map((s: any) => (
              <div key={s.id} className="snip" style={{ marginTop: 8, padding: '8px 10px' }}>
                <div className="spread" style={{ alignItems: 'flex-start', gap: 10 }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="small"><b>{s.label}</b>{s.field && <> <Badge>{s.field}</Badge></>}{s.text.length > 250 && <> <Badge tone="amber">long: LinkedIn may cut it</Badge></>}</div>
                    <code className="mono" style={{ display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12.5, margin: '4px 0', color: 'var(--ink)' }}>{s.text}</code>
                    {s.note && <div className="small muted">{s.note}</div>}
                  </div>
                  <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
                    <Button small onClick={() => copy(s.id, s.text)}>{copied === s.id ? 'Copied' : 'Copy'}</Button>
                    {s.url && <a className="btn small" href={s.url} target="_blank" rel="noreferrer">Open</a>}
                  </div>
                </div>
              </div>))}
          </div>);
      })}
    </Card>
  );
}
