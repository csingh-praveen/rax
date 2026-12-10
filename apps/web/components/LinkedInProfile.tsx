'use client';
import { useAiAvailable } from '@/lib/ai';
import { useState } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, date, inr, useAction, useApi, useForm } from '@/lib/ui';
import { Avatar, OrgLogo } from '@/components/Profile';
import { HighlightProvider, HL } from '@/components/Highlight';

const yrs = (m?: number | null) => (m == null ? null : m >= 12 ? `${Math.round(m / 12 * 10) / 10} yrs` : `${m} mos`);
const inst = (t?: string) => String(t ?? '').match(/[A-Z][\w.&' -]*?(University|Institute|College|School|Academy|IIT|NIT|IIIT|BITS)[\w ,.&'-]*/)?.[0]?.trim() ?? t ?? '';
const url = (u: string) => (u.startsWith('http') ? u : `https://${u}`);

export function LinkedInProfile({ data, onChanged, canEdit, finance, compact, highlight }: { data: any; onChanged: () => void; canEdit: boolean; finance?: React.ReactNode; compact?: boolean; highlight?: string[] }) {
  const p = data.person;
  const prof = useApi(`/persons/${p.id}/profile`, [p.updated_at]);
  const [edit, setEdit] = useState(false);
  const [roles, setRoles] = useState(false);
  const [allSkills, setAllSkills] = useState(false);
  const [fromResume, setFromResume] = useState(false);
  const a = useAction();
  const x = prof.data;
  const location = [p.city, p.state, p.country].filter(Boolean).join(', ');
  const edu = (p.education ?? [])[0];
  const skills = data.skills as any[];
  const reload = () => { prof.reload(); onChanged(); };
  const rp = x?.resume; // the whole resume, organised
  const [fullText, setFullText] = useState(false);
  const summaryLines: string[] = rp?.summary?.length ? rp.summary : p.summary ? [p.summary] : [];
  const educationLines: string[] = rp?.education?.length ? rp.education : (p.education ?? []).map((e: any) => e.text);
  const certs: string[] = [...new Set([...(rp?.certifications ?? []), ...(p.certifications ?? [])].map((c: string) => c.trim()).filter(Boolean))];
  return (
    <HighlightProvider words={highlight}>
    <div className={compact ? '' : 'li-wrap'}>
      <div>
        <Alert>{a.error}</Alert>
        {p.archived_at && <Alert tone="warn">Archived as junk{p.archived_reason ? ` (${p.archived_reason})` : ''}. It is hidden from search, roles and duplicate checks.{' '}
          {canEdit && <button className="linklike" onClick={() => a.run(async () => { await api('/quality/restore', { body: { ids: [p.id] } }); reload(); })}>Restore as a real candidate</button>}</Alert>}
        {!p.archived_at && ['junk', 'suspect'].includes(p.quality) && <Alert tone="warn">{p.quality === 'junk' ? 'Looks like junk, not a real candidate' : 'Might not be a real candidate'}: {(p.quality_reasons ?? []).join('; ')}.{' '}
          {canEdit && <><button className="linklike" onClick={() => a.run(async () => { await api('/quality/keep', { body: { ids: [p.id] } }); reload(); })}>It is a real candidate</button>{' · '}
            <button className="linklike" onClick={() => a.run(async () => { await api('/quality/archive', { body: { ids: [p.id], reason: p.quality_type ?? 'junk' } }); reload(); })}>Archive</button></>}</Alert>}
        <div className="li-card">
          <div className="li-banner" />
          <div className="li-top">
            <div className="spread" style={{ alignItems: 'flex-start' }}>
              <Avatar name={p.full_name} size={124} />
              <div className="li-side-orgs" style={{ marginTop: 14, maxWidth: 260 }}>
                {p.current_org && <div><OrgLogo name={p.current_org} size={32} /><span>{p.current_org}</span></div>}
                {edu?.text && <div><OrgLogo name={inst(edu.text)} size={32} /><span className="clamp2" style={{ fontWeight: 500 }}>{inst(edu.text)}</span></div>}
              </div>
            </div>
            <div className="li-name">{p.full_name}</div>
            <div className="li-headline">{x?.profile_headline ?? p.headline ?? p.current_designation ?? ''}</div>
            <div className="li-meta">
              {[location, p.total_exp_months != null ? `${yrs(p.total_exp_months)} experience` : null, p.seniority,
                p.email ? <a key="e" href={`mailto:${p.email}`}>{p.email}</a> : null, p.phone,
                p.linkedin_url ? <a key="l" href={url(p.linkedin_url)} target="_blank" rel="noreferrer">LinkedIn{p.linkedin_status === 'found' ? ' (found by search)' : ''}</a> : null]
                .filter(Boolean).map((x, i) => <span key={i}>{i > 0 && ' · '}{x}</span>)}
            </div>
            {canEdit && !p.linkedin_url && <div className="small" style={{ marginTop: 6 }}>
              {p.linkedin_status === 'suggested' ? <>Possible LinkedIn: {(p.linkedin_candidates ?? []).filter((c: any) => c.picked).map((c: any) => <a key={c.url} href={c.url} target="_blank" rel="noreferrer">{c.title ?? c.url}</a>)}{' '}
                <button className="linklike" onClick={() => a.run(async () => { await api(`/persons/${p.id}/linkedin`, { body: { url: (p.linkedin_candidates ?? []).find((c: any) => c.picked)?.url } }); reload(); })}>Confirm</button>{' · '}
                <button className="linklike" onClick={() => a.run(async () => { await api(`/persons/${p.id}/linkedin`, { body: { reject: true } }); reload(); })}>Not them</button></>
              : <>{p.linkedin_status === 'not_found' ? 'No LinkedIn profile found. ' : p.linkedin_status === 'rejected' ? 'Marked: no LinkedIn match. ' : 'No LinkedIn link yet. '}
                {x?.ai_enabled && <button className="linklike" onClick={() => a.run(async () => { await api(`/persons/${p.id}/linkedin/find`, { body: {} }); reload(); })}>{a.busy ? 'Searching…' : 'Find on LinkedIn'}</button>}
                {' · '}<button className="linklike" onClick={() => { const u = prompt('Paste their LinkedIn profile link (linkedin.com/in/…)'); if (u) a.run(async () => { await api(`/persons/${p.id}/linkedin`, { body: { url: u } }); reload(); }); }}>Add link</button></>}
            </div>}
            <div className="li-pills">
              {(x?.tech_roles ?? p.tech_roles ?? []).map((r: string) => <Link key={r} className="pill blue" href={`/roles?role=${encodeURIComponent(r)}`}>{r}</Link>)}
              {!(x?.tech_roles ?? p.tech_roles ?? []).length && <span className="pill">No role yet</span>}
              {canEdit && <button className="linklike small" onClick={() => setRoles(true)}>change roles</button>}
            </div>
            <div className="li-open">
              <b>Open to work</b> · {String(p.availability ?? 'unknown').replace(/_/g, ' ')}
              {p.notice_days != null && ` · ${p.notice_days} days notice`}
              {p.work_mode && ` · ${p.work_mode}${p.work_mode_verified_at ? ' (verified)' : ''}`}
              {p.employment_type && ` · ${p.employment_type.replace(/_/g, ' ')}`}
              {p.expected_ctc != null && ` · expects ${inr(p.expected_ctc)}`}
            </div>
            {canEdit && <div className="row" style={{ marginTop: 12 }}>
              <Link className="btn small primary" href={`/talent/${p.id}/edit`}>Edit everything</Link>
              <Button small onClick={() => setEdit(true)}>Edit headline & About</Button>
              {x?.ai_enabled && <Button small busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${p.id}/profile/ai`, { body: {} }); reload(); })}>Write with AI (uses credits)</Button>}
              {x?.ai_enabled && p.resume_text && <Button small kind="ghost" busy={a.busy} onClick={() => confirm('Read this resume again with AI? Work history, dates, skills and education are replaced with what AI reads. Uses credits.') && a.run(async () => { await api(`/ai/reread/${p.id}`, { body: {} }); reload(); })}>Re-read resume with AI (credits)</Button>}
              {p.parse_source === 'ai' && <span className="small muted">Work history read by AI</span>}
              {x?.profile_source && x.profile_source !== 'auto' && <Button small kind="ghost" onClick={() => a.run(async () => { await api(`/persons/${p.id}/profile`, { method: 'PATCH', body: { reset: true } }); reload(); })}>Rewrite from resume (free)</Button>}
              {x?.profile_source && <span className="small muted">{x.profile_source === 'ai' ? 'Written by AI from the resume' : x.profile_source === 'edited' ? 'Edited by your team' : 'Generated from the imported resume'}</span>}
            </div>}
          </div>
        </div>

        <div className="li-card"><div className="li-body">
          <div className="spread"><h2 className="li-h">About</h2>{summaryLines.length > 0 && x?.profile_about && <button className="linklike small" onClick={() => setFromResume(!fromResume)}>{fromResume ? 'Show profile text' : 'Show resume summary'}</button>}</div>
          {fromResume || !x?.profile_about
            ? (summaryLines.length ? <Lines lines={summaryLines} /> : <span className="muted">No summary yet.</span>)
            : <p style={{ margin: 0, whiteSpace: 'pre-line' }}><HL>{x.profile_about}</HL></p>}
          {(rp?.top ?? []).length > 0 && <div className="small muted" style={{ marginTop: 8 }}>{rp.top.join(' · ')}</div>}
        </div></div>

        <div className="li-card"><div className="li-body">
          <h2 className="li-h">Experience</h2>
          {(rp?.experience_intro ?? []).length > 0 && <div style={{ marginBottom: 10 }}><Lines lines={rp.experience_intro} /></div>}
          {!x ? <span className="muted">Loading…</span> : !x.experience.length ? <span className="muted">No work history extracted.</span> : x.experience.map((g: any, i: number) => (
            <div key={i} className="li-exp">
              <OrgLogo name={g.company} size={48} />
              <div style={{ flex: 1, minWidth: 0 }}>
                {g.roles.length > 1 && <><div className="li-t">{g.company}</div><div className="li-d">{g.total}</div></>}
                <div className={`roles ${g.roles.length > 1 ? 'multi' : ''}`}>
                  {g.roles.map((r: any) => (
                    <div key={r.id} className="role">
                      <div className="li-t"><HL>{r.title ?? 'Role'}</HL></div>
                      {g.roles.length === 1 && <div className="li-s"><HL>{g.company}</HL>{r.employment_type ? ` · ${r.employment_type.replace(/_/g, ' ')}` : ''}</div>}
                      <div className="li-d">{r.range}{r.duration && ` · ${r.duration}`}</div>
                      {(r.location || r.work_mode) && <div className="li-d">{[r.location, r.work_mode].filter(Boolean).join(' · ')}</div>}
                      {r.details ? <RoleDetails d={r.details} /> : r.description && <Desc text={r.description} />}
                    </div>))}
                </div>
              </div>
            </div>))}
        </div></div>

        {x?.submitted_roles?.length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Selected for</h2>
          <p className="small muted" style={{ marginTop: -6 }}>From your role folders. {x.profile_basis === 'repurposed' ? 'Only a repurposed resume is on file, so this profile comes from it: add the original resume for accurate details.' : 'This profile is built from the original resume; repurposed versions are kept here.'}</p>
          {x.submitted_roles.map((r: any) => (
            <div key={r.role_folder} className="li-exp"><OrgLogo name={r.role_name} size={40} /><div style={{ minWidth: 0 }}>
              <div className="li-t">{r.role_name}</div>
              <div className="li-d">{r.role_folder}{r.at ? ` · ${date(r.at)}` : ''}</div>
              <div className="small" style={{ marginTop: 4 }}>{r.documents.map((d: any) => <span key={d.id} style={{ marginRight: 10 }}>
                <Badge tone={d.variant === 'original' ? 'green' : 'violet'}>{d.variant === 'original' ? 'original' : 'repurposed'}</Badge> <a href={fileUrl(`/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{d.filename}</a></span>)}</div>
            </div></div>))}
        </div></div>}

        {(rp?.projects ?? []).length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Projects</h2>
          {rp.projects.map((pr: any, i: number) => <Project key={i} p={pr} />)}
        </div></div>}

        {educationLines.length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Education</h2>
          {educationLines.map((t: string, i: number) => { const name = inst(t); const rest = name && name !== t ? t.replace(name, '').replace(/^[\s,|–-]+|[\s,|–-]+$/g, '') : ''; return <div key={i} className="li-exp"><OrgLogo name={name || t} size={44} /><div>
            <div className="li-t"><HL>{name || t}</HL></div>{rest && <div className="li-s"><HL>{rest}</HL></div>}</div></div>; })}
        </div></div>}

        {certs.length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Licenses & certifications</h2>
          {certs.map((c: string) => <div key={c} className="li-exp"><OrgLogo name={c} size={40} /><div className="li-t" style={{ alignSelf: 'center' }}><HL>{c}</HL></div></div>)}
        </div></div>}

        {(rp?.skills ?? []).length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Technical skills</h2>
          <dl className="tskills">{rp.skills.map((g: any, i: number) => <div key={i} className="tskill-row">
            <dt>{g.category ? <HL>{g.category}</HL> : <span className="muted">General</span>}</dt>
            <dd>{g.items.map((it: string, k: number) => <span key={k} className="chip plain"><HL>{it}</HL></span>)}</dd></div>)}</dl>
        </div></div>}

        <div className="li-card"><div className="li-body">
          <h2 className="li-h">{(rp?.skills ?? []).length ? 'Skills and experience' : 'Skills'}</h2>
          {!skills.length ? <span className="muted">No skills extracted.</span> : (allSkills ? skills : skills.slice(0, 8)).map((s) => (
            <div key={s.skill} className="li-skill">
              <div className="li-t"><HL>{s.skill}</HL> {p.primary_stack?.includes(s.skill) && <Badge tone="blue">core</Badge>}</div>
              <div className="li-d">{s.months ? `${yrs(s.months)} hands-on` : 'Listed on resume'}{s.last_used ? ` · last used ${String(s.last_used).slice(0, 4)}` : ''}{s.source === 'manual' ? ' · confirmed by your team' : ''}</div>
            </div>))}
          {skills.length > 8 && <div style={{ textAlign: 'center', marginTop: 8 }}><button className="linklike" onClick={() => setAllSkills(!allSkills)}>{allSkills ? 'Show fewer' : `Show all ${skills.length} skills`}</button></div>}
        </div></div>

        {(rp?.sections ?? []).map((sec: any, i: number) => <div key={i} className="li-card"><div className="li-body">
          <h2 className="li-h">{sec.title}</h2>
          <Lines lines={sec.lines} />
        </div></div>)}

        {p.resume_text && <div className="li-card"><div className="li-body">
          <div className="spread"><h2 className="li-h" style={{ margin: 0 }}>Full resume text</h2>
            <button className="linklike small" onClick={() => setFullText(!fullText)}>{fullText ? 'Hide' : 'Show everything as imported'}</button></div>
          {fullText && <div className="li-desc resume-raw"><HL>{p.resume_text}</HL></div>}
        </div></div>}
      </div>

      {!compact && <div>
        <div className="li-card"><div className="li-body">
          <h2 className="li-h">Recruiter view</h2>
          <dl className="kv">
            <dt>Status</dt><dd>{p.status.replace(/_/g, ' ')}</dd>
            <dt>Consent</dt><dd>{p.consent_status}{p.whatsapp_opt_in ? ' · WhatsApp opt-in' : ''}</dd>
            <dt>Practice</dt><dd>{p.practice ?? '—'}</dd>
            <dt>In role since</dt><dd>{date(p.current_start)}</dd>
            <dt>Source</dt><dd>{p.source ?? '—'}</dd>
            <dt>Resume date</dt><dd>{date(p.resume_date)}</dd>
            {(x?.alt_emails?.length > 0 || x?.alt_phones?.length > 0) && <><dt>Also reachable</dt><dd className="small">{[...(x.alt_emails ?? []), ...(x.alt_phones ?? [])].join(', ')}</dd></>}
            {x?.merged_from?.length > 0 && <><dt>Merged from</dt><dd className="small">{x.merged_from.length} duplicate record{x.merged_from.length > 1 ? 's' : ''}</dd></>}
          </dl>
          {finance}
        </div></div>

        {x?.possible_duplicates?.length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Possible duplicates</h2>
          {x.possible_duplicates.map((d: any) => <div key={d.other} className="small"><Link href={`/talent/${d.other}`}>Record #{d.other}</Link> · {d.score}% match{d.ai_verdict ? ` · AI: ${d.ai_verdict}` : ''}</div>)}
          <Link className="small" href="/duplicates">Review on the Duplicates page</Link>
        </div></div>}

        {x?.similar?.length > 0 && <div className="li-card"><div className="li-body">
          <h2 className="li-h">Others in {x.tech_roles[0]}</h2>
          {x.similar.map((s: any) => (
            <div key={s.id} className="li-person"><Avatar name={s.full_name} size={40} /><div style={{ minWidth: 0 }}>
              <Link href={`/talent/${s.id}`} className="li-t" style={{ color: 'var(--ink)' }}>{s.full_name}</Link>
              <div className="li-d clamp2">{s.profile_headline ?? [s.current_designation, s.current_org].filter(Boolean).join(' at ')}</div></div></div>))}
          <Link className="small" href={`/roles?role=${encodeURIComponent(x.tech_roles[0])}`}>See everyone in this role</Link>
        </div></div>}

        <div className="li-card"><div className="li-body">
          <h2 className="li-h">Tags</h2>
          <div className="row" style={{ gap: 4 }}>{p.tags.map((t: string) => <span key={t} className="chip plain">{t}</span>)}</div>
        </div></div>
      </div>}

      {edit && <EditProfile id={p.id} headline={x?.profile_headline ?? ''} about={x?.profile_about ?? ''} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
      {roles && <EditRoles id={p.id} current={x?.tech_roles ?? []} source={x?.roles_source} onClose={() => setRoles(false)} onSaved={() => { setRoles(false); reload(); }} />}
    </div>
    </HighlightProvider>
  );
}

/** Paragraphs and bullet points from the resume, keywords marked. */
function Lines({ lines, bullets }: { lines: string[]; bullets?: boolean }) {
  const [more, setMore] = useState(false);
  const many = lines.length > 8;
  const shown = many && !more ? lines.slice(0, 6) : lines;
  const asList = bullets ?? lines.length > 1;
  return <div className="li-lines">
    {asList ? <ul>{shown.map((l, i) => <li key={i}><HL>{l}</HL></li>)}</ul> : shown.map((l, i) => <p key={i}><HL>{l}</HL></p>)}
    {many && <button className="linklike small" onClick={() => setMore(!more)}>{more ? 'show less' : `see all ${lines.length}`}</button>}
  </div>;
}

/** A role's responsibilities, environment and the projects done in it. */
function RoleDetails({ d }: { d: any }) {
  return <div style={{ marginTop: 6 }}>
    {d.lines?.length > 0 && <Lines lines={d.lines} bullets />}
    {d.technologies?.length > 0 && <div className="li-env"><span className="small muted">Environment</span> {d.technologies.map((t: string, i: number) => <span key={i} className="chip plain"><HL>{t}</HL></span>)}</div>}
    {(d.projects ?? []).map((pr: any, i: number) => <Project key={i} p={pr} nested />)}
  </div>;
}

function Project({ p, nested }: { p: any; nested?: boolean }) {
  const meta = [p.client && `Client: ${p.client}`, p.role && `Role: ${p.role}`, p.duration, p.team_size && `Team size: ${p.team_size}`, p.domain && `Domain: ${p.domain}`].filter(Boolean) as string[];
  return <div className={`li-proj ${nested ? 'nested' : ''}`}>
    <div className="li-t">📁 <HL>{p.name ?? p.client ?? 'Project'}</HL></div>
    {meta.length > 0 && <div className="li-d"><HL>{meta.join(' · ')}</HL></div>}
    {p.description?.length > 0 && <div className="li-pdesc">{p.description.map((l: string, i: number) => <p key={i}><HL>{l}</HL></p>)}</div>}
    {p.responsibilities?.length > 0 && <><div className="small muted" style={{ marginTop: 6 }}>Responsibilities</div><Lines lines={p.responsibilities} bullets /></>}
    {(p.other ?? []).map((o: any, i: number) => <div key={i} className="small" style={{ marginTop: 4, whiteSpace: 'pre-line' }}><b>{o.label}:</b> <HL>{o.value}</HL></div>)}
    {p.technologies?.length > 0 && <div className="li-env"><span className="small muted">Technologies</span> {p.technologies.map((t: string, i: number) => <span key={i} className="chip plain"><HL>{t}</HL></span>)}</div>}
  </div>;
}

function Desc({ text }: { text: string }) {
  const [more, setMore] = useState(false);
  const long = text.length > 280;
  return <div className="li-desc">{long && !more ? `${text.slice(0, 280)}…` : text}{long && <> <button className="linklike small" onClick={() => setMore(!more)}>{more ? 'less' : 'see more'}</button></>}</div>;
}

function EditProfile({ id, headline, about, onClose, onSaved }: any) {
  const f = useForm({ headline, about }); const a = useAction();
  return <Modal title="Headline & About" onClose={onClose}><Alert>{a.error}</Alert>
    <div className="form"><Field label="Headline" span={2} hint={`${f.v.headline.length}/220`}><input value={f.v.headline} maxLength={220} onChange={f.set('headline')} /></Field>
      <Field label="About" span={2}><textarea style={{ minHeight: 180 }} value={f.v.about} onChange={f.set('about')} /></Field></div>
    <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/profile`, { method: 'PATCH', body: f.v }); onSaved(); })}>Save</Button></div></Modal>;
}

function EditRoles({ id, current, source, onClose, onSaved }: any) {
  const tree = useApi('/roles/tree');
  const [sel, setSel] = useState<string[]>(current);
  const [q, setQ] = useState('');
  const a = useAction();
  const aiOn = useAiAvailable();
  const all = (tree.data?.categories ?? []).flatMap((c: any) => c.roles.map((r: any) => ({ ...r, category: c.category }))).filter((r: any) => !q || r.name.toLowerCase().includes(q.toLowerCase()));
  return <Modal title="Technical roles" onClose={onClose}><Alert>{a.error}</Alert>
    <p className="small muted">Pick up to 5. Your choice stays even when the profile is re-scanned{source === 'manual' ? '' : ''}. “Automatic” hands it back to the rules.</p>
    <div className="row" style={{ marginBottom: 8 }}>{sel.map((r) => <span key={r} className="pill blue">{r} <button className="linklike" onClick={() => setSel(sel.filter((x) => x !== r))}>×</button></span>)}</div>
    <input placeholder="Find a role" value={q} onChange={(e) => setQ(e.target.value)} />
    <div style={{ maxHeight: 280, overflow: 'auto', marginTop: 8 }} className="nav-tree">{all.map((r: any) => (
      <div key={r.name} className={`role ${sel.includes(r.name) ? 'on' : ''}`} style={{ paddingLeft: 10 }} onClick={() => setSel(sel.includes(r.name) ? sel.filter((x) => x !== r.name) : [...sel, r.name].slice(0, 5))}>
        <span>{r.name}</span><span className="n">{r.category}</span></div>))}</div>
    <div className="modal-foot"><Button kind="ghost" onClick={() => a.run(async () => { await api(`/persons/${id}/roles`, { method: 'PUT', body: { auto: true } }); onSaved(); })}>Automatic</Button>
      {aiOn && <Button kind="ghost" busy={a.busy} onClick={() => a.run(async () => { await api('/ai/roles', { body: { ids: [id] } }); onSaved(); })}>Let AI choose (credits)</Button>}<span style={{ flex: 1 }} />
      <Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api(`/persons/${id}/roles`, { method: 'PUT', body: { roles: sel } }); onSaved(); })}>Save</Button></div></Modal>;
}
