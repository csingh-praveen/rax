'use client';
import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, getUser } from '@/lib/api';
import { Alert, Button, Card, ChipInput, Field, Loading, Page, Tabs, useAction, useApi } from '@/lib/ui';

const TABS = [
  { id: 'details', label: 'Details, contact & LinkedIn' },
  { id: 'skills', label: 'Skills' },
  { id: 'work', label: 'Work history & projects' },
  { id: 'resume', label: 'Resume sections' },
];
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const text = (a?: string[]) => (a ?? []).join('\n');

export default function EditProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, error, reload } = useApi<any>(`/persons/${id}/edit`);
  const [tab, setTab] = useState('details');
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => { const sp = new URLSearchParams(location.search); if (sp.get('tab')) setTab(sp.get('tab')!); }, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const go = (t: string) => { if (dirty && !confirm('You have unsaved changes on this tab. Leave without saving?')) return; setDirty(false); setSaved(null); setTab(t); };
  const done = (msg: string) => { setDirty(false); setSaved(msg); reload(); };
  if (error) return <Page title="Edit profile"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Edit profile"><Loading /></Page>;
  const p = data.person;
  return (
    <Page title={`Edit ${p.full_name}`} subtitle={<><Link href={`/talent/${id}`}>Back to the profile</Link> · changes show everywhere at once: search, roles, exports and the LinkedIn-style profile</>}
      actions={<Button kind="primary" onClick={() => { if (!dirty || confirm('Leave without saving this tab?')) router.push(`/talent/${id}`); }}>Done</Button>}>
      <Tabs value={tab} onChange={go} tabs={TABS.map((t) => ({ ...t, label: <>{t.label}{dirty && t.id === tab ? ' •' : ''}</> }))} />
      <Alert tone="good">{saved}</Alert>
      {tab === 'details' && <Details key={`d${p.updated_at}`} p={p} onDirty={() => setDirty(true)} onSaved={() => done('Details saved.')} />}
      {tab === 'skills' && <Skills key={`s${p.updated_at}`} id={id} skills={data.skills} onDirty={() => setDirty(true)} onSaved={() => done('Skills saved.')} />}
      {tab === 'work' && <Work key={`w${p.updated_at}`} id={id} jobs={data.jobs} onDirty={() => setDirty(true)} onSaved={() => done('Work history saved.')} />}
      {tab === 'resume' && <ResumeSections key={`r${p.updated_at}`} id={id} r={data.resume} hasText={data.has_resume_text} onDirty={() => setDirty(true)} onSaved={() => done('Resume sections saved.')} />}
    </Page>
  );
}

// ---------------------------------------------------------------- details
function Details({ p, onDirty, onSaved }: { p: any; onDirty: () => void; onSaved: () => void }) {
  const users = useApi<any[]>(getUser()?.role === 'admin' ? '/users' : null);
  const [v, setV] = useState<any>(() => ({
    full_name: p.full_name ?? '', email: p.email ?? '', phone: p.phone ?? '', alt_emails: p.alt_emails ?? [], alt_phones: p.alt_phones ?? [], linkedin_url: p.linkedin_url ?? '', pan: p.pan ?? '',
    city: p.city ?? '', state: p.state ?? '', country: p.country ?? '',
    current_org: p.current_org ?? '', current_designation: p.current_designation ?? '', current_start: p.current_start ? String(p.current_start).slice(0, 7) : '',
    total_exp_years: p.total_exp_months != null ? String(Math.round((p.total_exp_months / 12) * 10) / 10) : '',
    employment_type: p.employment_type ?? '', work_mode: p.work_mode ?? '', status: p.status, availability: p.availability ?? 'unknown', notice_days: p.notice_days ?? '', expected_ctc: p.expected_ctc ?? '',
    source: p.source ?? '', owner_id: p.owner_id ?? '', consent_status: p.consent_status, whatsapp_opt_in: !!p.whatsapp_opt_in,
    profile_headline: p.profile_headline ?? '', profile_about: p.profile_about ?? '',
    custom_tags: (p.tags ?? []).filter((t: string) => t.startsWith('custom:')).map((t: string) => t.slice(7)),
  }));
  const a = useAction();
  const set = (k: string, val: any) => { setV({ ...v, [k]: val }); onDirty(); };
  const inp = (k: string, props: any = {}) => <input value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)} {...props} />;
  const sel = (k: string, opts: [string, string][]) => <select value={v[k] ?? ''} onChange={(e) => set(k, e.target.value)}>{opts.map(([val, l]) => <option key={val} value={val}>{l}</option>)}</select>;
  const save = () => a.run(async () => { await api(`/persons/${p.id}/basics`, { method: 'PUT', body: v }); onSaved(); });
  return (
    <div className="stack" style={{ gap: 14 }}>
      <Alert>{a.error}</Alert>
      <Card title="Contact details & LinkedIn">
        <div className="grid g3">
          <Field label="Full name">{inp('full_name')}</Field>
          <Field label="Email">{inp('email', { type: 'email' })}</Field>
          <Field label="Phone">{inp('phone')}</Field>
          <Field label="LinkedIn profile" span={2} hint="Paste the link, e.g. linkedin.com/in/name. A link saved here counts as confirmed.">{inp('linkedin_url', { placeholder: 'https://www.linkedin.com/in/…' })}</Field>
          <Field label="PAN">{inp('pan')}</Field>
          <Field label="Other emails" span={2}><ChipInput value={v.alt_emails} onChange={(x) => set('alt_emails', x)} placeholder="Add an email and press Enter" /></Field>
          <Field label="Other phone numbers"><ChipInput value={v.alt_phones} onChange={(x) => set('alt_phones', x)} placeholder="Add a number" /></Field>
          <Field label="City">{inp('city')}</Field>
          <Field label="State">{inp('state')}</Field>
          <Field label="Country">{inp('country')}</Field>
        </div>
      </Card>
      <Card title="Current role & experience">
        <div className="grid g3">
          <Field label="Current company">{inp('current_org')}</Field>
          <Field label="Current designation">{inp('current_designation')}</Field>
          <Field label="In this role since">{inp('current_start', { type: 'month' })}</Field>
          <Field label="Total experience (years)" hint="Saving the work history works this out again">{inp('total_exp_years', { type: 'number', step: '0.5', min: 0 })}</Field>
          <Field label="Employment type">{sel('employment_type', [['', '—'], ['full_time', 'Full time'], ['contract', 'Contract'], ['freelance', 'Freelance'], ['part_time', 'Part time']])}</Field>
          <Field label="Work mode">{sel('work_mode', [['', '—'], ['remote', 'Remote'], ['hybrid', 'Hybrid'], ['onsite', 'Onsite']])}</Field>
        </div>
      </Card>
      <Card title="Status & preferences">
        <div className="grid g3">
          <Field label="Status">{sel('status', [['candidate', 'Candidate'], ['active', 'Active'], ['bench', 'Bench'], ['alumni', 'Alumni'], ['do_not_engage', 'Do not engage']])}</Field>
          <Field label="Availability">{sel('availability', [['unknown', 'Unknown'], ['immediate', 'Immediate'], ['notice', 'Serving notice'], ['open', 'Open to offers'], ['not_looking', 'Not looking'], ['on_assignment', 'On assignment']])}</Field>
          <Field label="Notice period (days)">{inp('notice_days', { type: 'number', min: 0 })}</Field>
          <Field label="Expected CTC (₹ a year)">{inp('expected_ctc', { type: 'number', min: 0 })}</Field>
          <Field label="Source">{inp('source')}</Field>
          {users.data && <Field label="Owner">{sel('owner_id', [['', '—'], ...users.data.map((u: any) => [String(u.id), u.name ?? u.email] as [string, string])])}</Field>}
          <Field label="Consent">{sel('consent_status', [['pending', 'Pending'], ['given', 'Given'], ['withdrawn', 'Withdrawn']])}</Field>
          <Field label="WhatsApp"><label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={v.whatsapp_opt_in} onChange={(e) => set('whatsapp_opt_in', e.target.checked)} /> Agreed to WhatsApp messages</label></Field>
          <Field label="Your own tags"><ChipInput value={v.custom_tags} onChange={(x) => set('custom_tags', x)} placeholder="e.g. strong communicator" /></Field>
        </div>
      </Card>
      <Card title="Headline & About (the LinkedIn-style profile)">
        <div className="grid g1">
          <Field label="Headline" hint="Leave both empty to have them written from the resume again">{inp('profile_headline', { placeholder: 'e.g. Azure Data Engineer | Databricks, ADF, PySpark' })}</Field>
          <Field label="About"><textarea rows={6} value={v.profile_about} onChange={(e) => set('profile_about', e.target.value)} /></Field>
        </div>
      </Card>
      <div className="row" style={{ justifyContent: 'flex-end' }}><Button kind="primary" busy={a.busy} onClick={save}>Save details</Button></div>
    </div>
  );
}

// ---------------------------------------------------------------- skills
function Skills({ id, skills, onDirty, onSaved }: { id: string; skills: any[]; onDirty: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState<{ skill: string; years: string; source?: string }[]>(() => skills.map((s) => ({ skill: s.skill, years: s.months ? String(Math.round((s.months / 12) * 10) / 10) : '', source: s.source })));
  const [add, setAdd] = useState('');
  const a = useAction();
  const upd = (i: number, k: string, val: string) => { setRows(rows.map((r, j) => (j === i ? { ...r, [k]: val } : r))); onDirty(); };
  const addSkills = () => { const items = add.split(',').map((x) => x.trim()).filter(Boolean).filter((x) => !rows.some((r) => r.skill.toLowerCase() === x.toLowerCase())); if (items.length) { setRows([...items.map((skill) => ({ skill, years: '' })), ...rows]); onDirty(); } setAdd(''); };
  return (
    <Card title={`Skills (${rows.length})`} actions={<Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/skills`, { method: 'PUT', body: { skills: rows } }); onSaved(); })}>Save skills</Button>}>
      <Alert>{a.error}</Alert>
      <p className="small muted" style={{ marginTop: 0 }}>Years of hands-on use decide search ranking and role placement. Skills removed here are removed from the profile.</p>
      <div className="row" style={{ marginBottom: 10 }}>
        <input placeholder="Add skills, separated by commas" value={add} onChange={(e) => setAdd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSkills(); } }} />
        <Button onClick={addSkills} disabled={!add.trim()}>Add</Button>
      </div>
      <table className="t"><thead><tr><th>Skill</th><th style={{ width: 160 }}>Years used</th><th style={{ width: 110 }}>From</th><th style={{ width: 60 }} /></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>
          <td><input value={r.skill} onChange={(e) => upd(i, 'skill', e.target.value)} /></td>
          <td><input type="number" min={0} step="0.5" value={r.years} onChange={(e) => upd(i, 'years', e.target.value)} placeholder="0" /></td>
          <td className="small muted">{r.source === 'manual' ? 'your team' : r.source ? 'resume' : 'new'}</td>
          <td><button className="linklike" title="Remove" onClick={() => { setRows(rows.filter((_, j) => j !== i)); onDirty(); }}>Remove</button></td>
        </tr>)}</tbody></table>
    </Card>
  );
}

// ---------------------------------------------------------------- work history
const emptyProject = () => ({ name: '', client: '', role: '', duration: '', team_size: '', domain: '', description: [], responsibilities: [], technologies: [] });
const emptyJob = () => ({ employer: '', title: '', location: '', employment_type: '', work_mode: '', start_date: '', end_date: '', current: false, lines: [], technologies: [], projects: [] });

function Work({ id, jobs, onDirty, onSaved }: { id: string; jobs: any[]; onDirty: () => void; onSaved: () => void }) {
  const [list, setList] = useState<any[]>(() => jobs.map((j) => ({ ...j, current: !j.end_date && !!j.start_date })));
  const [open, setOpen] = useState<number | null>(jobs.length ? 0 : null);
  const a = useAction();
  const change = (i: number, patch: any) => { setList(list.map((j, k) => (k === i ? { ...j, ...patch } : j))); onDirty(); };
  const move = (i: number, d: number) => { const n = [...list]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setList(n); setOpen(i + d); onDirty(); };
  return (
    <div className="stack" style={{ gap: 12 }}>
      <Alert>{a.error}</Alert>
      <div className="spread">
        <span className="small muted">Every role with its responsibilities, tools and the projects done there. Saving also updates the current company, designation and total experience.</span>
        <div className="row">
          <Button onClick={() => { setList([emptyJob(), ...list]); setOpen(0); onDirty(); }}>Add a role</Button>
          <Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/employment`, { method: 'PUT', body: { jobs: list } }); onSaved(); })}>Save work history</Button>
        </div>
      </div>
      {!list.length && <Card><div className="muted">No roles yet. Add one.</div></Card>}
      {list.map((j, i) => (
        <Card key={i} title={<span>{j.title || 'New role'}{j.employer ? <span className="muted"> · {j.employer}</span> : ''}<span className="small muted"> · {j.start_date || '?'} – {j.current ? 'present' : j.end_date || '?'}{j.projects?.length ? ` · ${j.projects.length} project${j.projects.length > 1 ? 's' : ''}` : ''}</span></span>}
          actions={<>
            {i > 0 && <Button small kind="ghost" onClick={() => move(i, -1)} title="Move up">↑</Button>}
            {i < list.length - 1 && <Button small kind="ghost" onClick={() => move(i, 1)} title="Move down">↓</Button>}
            <Button small onClick={() => setOpen(open === i ? null : i)}>{open === i ? 'Close' : 'Edit'}</Button>
            <Button small kind="ghost" onClick={() => { if (confirm('Remove this role?')) { setList(list.filter((_, k) => k !== i)); onDirty(); } }}>Remove</Button></>}>
          {open === i && <div className="stack" style={{ gap: 10 }}>
            <div className="grid g3">
              <Field label="Job title"><input value={j.title ?? ''} onChange={(e) => change(i, { title: e.target.value })} /></Field>
              <Field label="Company"><input value={j.employer ?? ''} onChange={(e) => change(i, { employer: e.target.value })} /></Field>
              <Field label="Location"><input value={j.location ?? ''} onChange={(e) => change(i, { location: e.target.value })} /></Field>
              <Field label="From"><input type="month" value={j.start_date ?? ''} onChange={(e) => change(i, { start_date: e.target.value })} /></Field>
              <Field label="To">{j.current ? <input disabled value="Present" /> : <input type="month" value={j.end_date ?? ''} onChange={(e) => change(i, { end_date: e.target.value })} />}</Field>
              <Field label="Still here"><label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={j.current} onChange={(e) => change(i, { current: e.target.checked, end_date: e.target.checked ? '' : j.end_date })} /> Current role</label></Field>
              <Field label="Employment type"><select value={j.employment_type ?? ''} onChange={(e) => change(i, { employment_type: e.target.value })}><option value="">—</option><option value="full_time">Full time</option><option value="contract">Contract</option><option value="freelance">Freelance</option><option value="part_time">Part time</option></select></Field>
              <Field label="Work mode"><select value={j.work_mode ?? ''} onChange={(e) => change(i, { work_mode: e.target.value })}><option value="">—</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">Onsite</option></select></Field>
              <Field label="Tools & technologies"><input value={(j.technologies ?? []).join(', ')} onChange={(e) => change(i, { technologies: e.target.value.split(',').map((x: string) => x.trim()) })} placeholder="comma separated" /></Field>
            </div>
            <Field label="Responsibilities (one per line)"><textarea rows={5} value={text(j.lines)} onChange={(e) => change(i, { lines: e.target.value.split('\n') })} /></Field>
            <div className="spread"><b className="small">Projects at {j.employer || 'this company'}</b>
              <Button small onClick={() => change(i, { projects: [...(j.projects ?? []), emptyProject()] })}>Add a project</Button></div>
            {(j.projects ?? []).map((p: any, k: number) => <ProjectEditor key={k} p={p} onChange={(np) => change(i, { projects: j.projects.map((x: any, m: number) => (m === k ? np : x)) })}
              onRemove={() => change(i, { projects: j.projects.filter((_: any, m: number) => m !== k) })} />)}
          </div>}
        </Card>))}
      {list.length > 0 && <div className="row" style={{ justifyContent: 'flex-end' }}><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/employment`, { method: 'PUT', body: { jobs: list } }); onSaved(); })}>Save work history</Button></div>}
    </div>
  );
}

function ProjectEditor({ p, onChange, onRemove }: { p: any; onChange: (p: any) => void; onRemove: () => void }) {
  const f = (k: string) => <input value={p[k] ?? ''} onChange={(e) => onChange({ ...p, [k]: e.target.value })} />;
  return (
    <div className="proj-edit">
      <div className="spread"><b className="small">📁 {p.name || 'New project'}</b><button className="linklike small" onClick={() => confirm('Remove this project?') && onRemove()}>Remove project</button></div>
      <div className="grid g3">
        <Field label="Project name">{f('name')}</Field><Field label="Client">{f('client')}</Field><Field label="Role">{f('role')}</Field>
        <Field label="Duration">{f('duration')}</Field><Field label="Team size">{f('team_size')}</Field><Field label="Domain">{f('domain')}</Field>
      </div>
      <Field label="Technologies"><input value={(p.technologies ?? []).join(', ')} onChange={(e) => onChange({ ...p, technologies: e.target.value.split(',').map((x) => x.trim()) })} placeholder="comma separated" /></Field>
      <div className="grid g2">
        <Field label="Description"><textarea rows={4} value={text(p.description)} onChange={(e) => onChange({ ...p, description: e.target.value.split('\n') })} /></Field>
        <Field label="Responsibilities (one per line)"><textarea rows={4} value={text(p.responsibilities)} onChange={(e) => onChange({ ...p, responsibilities: e.target.value.split('\n') })} /></Field>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- resume sections
function ResumeSections({ id, r, hasText, onDirty, onSaved }: { id: string; r: any; hasText: boolean; onDirty: () => void; onSaved: () => void }) {
  const [v, setV] = useState<any>(() => ({
    summary: text(r.summary), skills: (r.skills ?? []).map((g: any) => ({ category: g.category ?? '', items: (g.items ?? []).join(', ') })),
    projects: r.projects ?? [], education: text(r.education), certifications: text(r.certifications),
    sections: (r.sections ?? []).map((s: any) => ({ title: s.title, lines: text(s.lines) })),
  }));
  const a = useAction();
  const set = (k: string, val: any) => { setV({ ...v, [k]: val }); onDirty(); };
  const body = () => ({ summary: lines(v.summary), skills: v.skills, projects: v.projects, education: lines(v.education), certifications: lines(v.certifications), sections: v.sections.map((s: any) => ({ title: s.title, lines: lines(s.lines) })) });
  return (
    <div className="stack" style={{ gap: 14 }}>
      <Alert>{a.error}</Alert>
      <div className="spread">
        <span className="small muted">{r.edited ? 'These sections have been edited in the app; a new resume import will not overwrite them.' : 'Taken from the imported resume. Once saved here, your version is kept.'}</span>
        <div className="row">
          {r.edited && hasText && <Button kind="ghost" onClick={() => confirm('Throw away the edits and rebuild these sections from the imported resume?') && a.run(async () => { await api(`/persons/${id}/resume-sections/reset`, { body: {} }); onSaved(); })}>Rebuild from resume</Button>}
          <Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/resume-sections`, { method: 'PUT', body: body() }); onSaved(); })}>Save resume sections</Button>
        </div>
      </div>
      <Card title="Summary"><Field label="One point per line"><textarea rows={6} value={v.summary} onChange={(e) => set('summary', e.target.value)} /></Field></Card>
      <Card title="Technical skills by category" actions={<Button small onClick={() => set('skills', [...v.skills, { category: '', items: '' }])}>Add a category</Button>}>
        <table className="t"><thead><tr><th style={{ width: 220 }}>Category</th><th>Skills (comma separated)</th><th style={{ width: 60 }} /></tr></thead>
          <tbody>{v.skills.map((g: any, i: number) => <tr key={i}>
            <td><input value={g.category} placeholder="e.g. Cloud & DevOps" onChange={(e) => set('skills', v.skills.map((x: any, k: number) => (k === i ? { ...x, category: e.target.value } : x)))} /></td>
            <td><input value={g.items} onChange={(e) => set('skills', v.skills.map((x: any, k: number) => (k === i ? { ...x, items: e.target.value } : x)))} /></td>
            <td><button className="linklike" onClick={() => set('skills', v.skills.filter((_: any, k: number) => k !== i))}>Remove</button></td></tr>)}</tbody></table>
      </Card>
      <Card title="Other projects (not under a role)" actions={<Button small onClick={() => set('projects', [...v.projects, emptyProject()])}>Add a project</Button>}>
        {!v.projects.length && <div className="small muted">Projects done under an employer are edited in Work history.</div>}
        {v.projects.map((p: any, k: number) => <ProjectEditor key={k} p={p} onChange={(np) => set('projects', v.projects.map((x: any, m: number) => (m === k ? np : x)))} onRemove={() => set('projects', v.projects.filter((_: any, m: number) => m !== k))} />)}
      </Card>
      <div className="grid g2" style={{ alignItems: 'start' }}>
        <Card title="Education"><Field label="One qualification per line" hint="e.g. B.E. Computer Science – Anna University, 2014"><textarea rows={5} value={v.education} onChange={(e) => set('education', e.target.value)} /></Field></Card>
        <Card title="Certifications"><Field label="One per line"><textarea rows={5} value={v.certifications} onChange={(e) => set('certifications', e.target.value)} /></Field></Card>
      </div>
      <Card title="Other sections" actions={<Button small onClick={() => set('sections', [...v.sections, { title: '', lines: '' }])}>Add a section</Button>}>
        {!v.sections.length && <div className="small muted">Achievements, awards, trainings, languages, publications… add any section the resume should have.</div>}
        {v.sections.map((s: any, i: number) => <div key={i} className="proj-edit">
          <div className="spread"><input style={{ maxWidth: 320 }} placeholder="Section title, e.g. Achievements" value={s.title} onChange={(e) => set('sections', v.sections.map((x: any, k: number) => (k === i ? { ...x, title: e.target.value } : x)))} />
            <button className="linklike small" onClick={() => set('sections', v.sections.filter((_: any, k: number) => k !== i))}>Remove section</button></div>
          <textarea rows={4} style={{ marginTop: 6 }} value={s.lines} placeholder="One point per line" onChange={(e) => set('sections', v.sections.map((x: any, k: number) => (k === i ? { ...x, lines: e.target.value } : x)))} />
        </div>)}
      </Card>
      <div className="row" style={{ justifyContent: 'flex-end' }}><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/resume-sections`, { method: 'PUT', body: body() }); onSaved(); })}>Save resume sections</Button></div>
    </div>
  );
}
