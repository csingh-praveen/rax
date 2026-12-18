'use client';
import { InterviewOutcomeModal, InterviewStatusMenu, OutcomeBadges } from './InterviewOutcome';
import { useState } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, Tabs, dateTime, inr, rate, useAction, useApi, useForm } from '@/lib/ui';

const STAGES = ['sourced', 'screened', 'shortlisted', 'submitted', 'client_interview', 'selected', 'offered', 'joined', 'dropped'];

export function SubmissionModal({ sub, requirement, onClose, onChanged, onAssign }: { sub: any; requirement: any; onClose: () => void; onChanged: () => void; onAssign?: () => void }) {
  const [tab, setTab] = useState('offer');
  return (
    <Modal title={`${sub.full_name} · ${requirement.title}`} onClose={onClose} wide>
      <div className="spread" style={{ marginBottom: 12 }}>
        <div className="row"><span className={`score ${sub.match_score >= 75 ? 'hi' : sub.match_score >= 50 ? 'mid' : 'lo'}`}>{sub.match_score ?? '—'}</span>
          <span className="small muted">{(sub.match_reasons ?? []).join(' · ')}</span></div>
        <Link href={`/talent/${sub.person_id}`} className="small">Open profile</Link>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'offer', label: 'Stage & pay' }, { id: 'resume', label: 'JD-aligned resume' }, { id: 'interviews', label: `Interviews (${sub.interviews?.length ?? 0})` }]} />
      {tab === 'offer' && <StageTab sub={sub} requirement={requirement} onChanged={onChanged} onAssign={onAssign} />}
      {tab === 'resume' && <ResumeTab sub={sub} requirement={requirement} onChanged={onChanged} />}
      {tab === 'interviews' && <InterviewTab sub={sub} onChanged={onChanged} />}
    </Modal>
  );
}

function StageTab({ sub, requirement, onChanged, onAssign }: any) {
  const f = useForm({ stage: sub.stage, bill_rate: sub.bill_rate ?? requirement.bill_rate ?? '', offered_pay: sub.offered_pay ?? '', pay_unit: sub.pay_unit ?? requirement.rate_unit ?? 'month', expected_ctc: sub.expected_ctc ?? '', notice_days: sub.notice_days ?? '', available_from: sub.available_from ?? '', notes: sub.notes ?? '' });
  const a = useAction();
  const [result, setResult] = useState<any>(null);
  const n = (v: any) => (v === '' || v == null ? null : Number(v));
  const toMonth = (v: number, u: string) => (u === 'hour' ? v * 168 : v);
  const bill = Number(f.v.bill_rate) || 0;
  const preview = bill && f.v.offered_pay ? Math.round(((toMonth(bill, requirement.rate_unit) - toMonth(Number(f.v.offered_pay), f.v.pay_unit)) / toMonth(bill, requirement.rate_unit)) * 1000) / 10 : null;
  const diff = requirement.bill_rate && bill ? Math.round(((bill - Number(requirement.bill_rate)) / Number(requirement.bill_rate)) * 1000) / 10 : 0;
  const save = () => a.run(async () => {
    const r = await api(`/submissions/${sub.id}`, { method: 'PATCH', body: { ...f.v, bill_rate: n(f.v.bill_rate), offered_pay: n(f.v.offered_pay), expected_ctc: n(f.v.expected_ctc), notice_days: n(f.v.notice_days), available_from: f.v.available_from || null } });
    setResult(r); onChanged();
  });
  return (
    <div className="stack">
      <Alert>{a.error}</Alert>
      {result?.margin_warning && <Alert tone="warn">{result.margin_warning}. An account manager must approve before the offer stage.</Alert>}
      {result && !result.margin_warning && <Alert tone="good">Saved</Alert>}
      <div className="form three">
        <Field label="Stage"><select value={f.v.stage} onChange={f.set('stage')}>{STAGES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></Field>
        <Field label={`Bill rate for this candidate (₹/${requirement.rate_unit === 'hour' ? 'hr' : 'mo'})`} hint={requirement.bill_rate ? <>Requirement: {rate(requirement.bill_rate, requirement.rate_unit)}{diff ? <span style={{ color: diff > 0 ? 'var(--good)' : 'var(--warn)' }}> · bidding {diff > 0 ? '+' : ''}{diff}%</span> : ''}{Number(f.v.bill_rate) !== Number(requirement.bill_rate) && <> · <button type="button" className="linklike" onClick={() => f.patch({ bill_rate: requirement.bill_rate })}>use it</button></>}</> : 'Bid higher or lower than the requirement for this candidate'}>
          <input type="number" min={0} value={f.v.bill_rate} onChange={f.set('bill_rate')} /></Field>
        <Field label="Margin" hint="Hourly ↔ monthly at 168 h/month"><input disabled value={preview == null ? '—' : `${preview}%`} style={{ color: preview != null && preview < 15 ? 'var(--bad)' : undefined, fontWeight: 600 }} /></Field>
        <Field label="Salary / pay offered (₹)"><input type="number" value={f.v.offered_pay} onChange={f.set('offered_pay')} /></Field>
        <Field label="Pay unit"><select value={f.v.pay_unit} onChange={f.set('pay_unit')}><option value="month">per month</option><option value="hour">per hour</option></select></Field>
        <Field label="Expected CTC (₹/yr)"><input type="number" value={f.v.expected_ctc} onChange={f.set('expected_ctc')} /></Field>
        <Field label="Notice (days)"><input type="number" value={f.v.notice_days} onChange={f.set('notice_days')} /></Field>
        <Field label="Available from"><input type="date" value={f.v.available_from ?? ''} onChange={f.set('available_from')} /></Field>
        <Field label="Notes"><input value={f.v.notes} onChange={f.set('notes')} /></Field>
      </div>
      <div className="row">
        <Button kind="primary" busy={a.busy} onClick={save}>Save</Button>
        {sub.margin_pct != null && sub.margin_pct < 15 && !sub.margin_approved_by && <Button onClick={() => a.run(async () => { await api(`/submissions/${sub.id}/approve-margin`, { body: {} }); onChanged(); setResult({}); })}>Approve low margin (AM)</Button>}
        {['selected', 'offered'].includes(sub.stage) && !sub.placement_id && (onAssign ? <Button onClick={onAssign}>Assign to contract →</Button> : <Link className="btn" href={`/contractors?new=${sub.id}`}>Create placement →</Link>)}
        {sub.placement_id && <span className="small">Assigned{sub.contract_name ? ` on ${sub.contract_name}` : ''} · <Link href="/contractors">Contractors</Link></span>}
      </div>
    </div>
  );
}

function ResumeTab({ sub, requirement, onChanged }: any) {
  const templates = useApi<any[]>('/resume-templates');
  const [template, setTemplate] = useState('standard');
  const [useAi, setUseAi] = useState(false);
  const [contact, setContact] = useState({ phone: false, email: false, linkedin: false });
  const [out, setOut] = useState<any>(null);
  const a = useAction();
  const gen = () => a.run(async () => { setOut(await api('/resumes/generate', { body: { person_id: sub.person_id, requirement_id: requirement.id, submission_id: sub.id, template, use_ai: useAi, contact } })); onChanged(); });
  return (
    <div className="stack">
      <Alert>{a.error}</Alert>
      <div className="row">
        <select style={{ width: 260 }} value={template} onChange={(e) => setTemplate(e.target.value)}>{(templates.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
        <label className="row small"><input type="checkbox" checked={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.checked })} /> Phone</label>
        <label className="row small"><input type="checkbox" checked={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.checked })} /> Email</label>
        <label className="row small"><input type="checkbox" checked={contact.linkedin} onChange={(e) => setContact({ ...contact, linkedin: e.target.checked })} /> LinkedIn</label>
        <label className="row small"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> AI polish (uses credits)</label>
        <Button kind="primary" busy={a.busy} onClick={gen}>Generate resume</Button>
        {sub.resume_version_id && !out && <a className="btn" href={fileUrl(`/resumes/${sub.resume_version_id}/file`)}>Download last version</a>}
      </div>
      <p className="small muted">Built from the candidate&apos;s full imported resume and aligned with this JD. Skills, employers and dates come only from the profile; where a role has no project in the source, a generic project is added and listed below for review.</p>
      {out && (
        <div className="grid g2">
          <div>
            <h3>JD coverage</h3>
            <div className="chips">{out.content.jd_coverage.map((c: any) => <span key={c.skill} className={`chip ${c.present ? 'hit' : 'miss'}`}>{c.skill}</span>)}</div>
            <h3 style={{ marginTop: 14 }}>Changes for your approval</h3>
            <ul className="small">{out.changes.map((c: any, i: number) => <li key={i}><b>{c.section}:</b> {c.change}</li>)}</ul>
            <div className="row"><a className="btn primary" href={fileUrl(`/resumes/${out.id}/file`)}>Download DOCX</a>
              <Button onClick={() => a.run(async () => { await api(`/resumes/${out.id}/approve`, { body: {} }); setOut({ ...out, approved: true }); })} disabled={out.approved}>{out.approved ? 'Approved' : 'Approve version'}</Button></div>
          </div>
          <div className="card card-body small" style={{ maxHeight: 420, overflow: 'auto' }}>
            <b style={{ fontSize: 16 }}>{out.content.header.name}</b><div className="muted">{out.content.header.headline}</div>
            <ul>{out.content.summary.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
            <b>Technical skills</b>{out.content.skills.map((g: any) => <div key={g.category}><span className="muted">{g.category}:</span> {g.items.join(', ')}</div>)}
            {out.content.experience.map((e: any, i: number) => <div key={i} style={{ margin: '8px 0' }}><b>{e.title} – {e.employer}</b><ul style={{ margin: '4px 0' }}>{e.responsibilities.map((b: string, j: number) => <li key={j}>{b}</li>)}</ul>
              {e.projects.map((p: any, k: number) => <div key={k} style={{ marginLeft: 12 }}>📁 <b>{p.name}</b>{p.generic && <span className="pill" style={{ marginLeft: 6 }}>generic</span>}{p.client ? ` · ${p.client}` : ''}</div>)}</div>)}
          </div>
        </div>
      )}
    </div>
  );
}

function InterviewTab({ sub, onChanged }: any) {
  const f = useForm({ round: 'L1', start_at: '', duration_minutes: '60', mode: 'video', link: '', panel: '', whatsapp: true, sms: true, email: true });
  const a = useAction();
  const schedule = () => a.run(async () => {
    const channels = (['whatsapp', 'sms', 'email'] as const).filter((c) => f.v[c]);
    await api('/interviews', { body: { submission_id: sub.id, round: f.v.round, start_at: new Date(f.v.start_at).toISOString(), duration_minutes: Number(f.v.duration_minutes), mode: f.v.mode, link: f.v.link, panel: f.v.panel, reminder_channels: channels } });
    onChanged();
  });
  const [outcomeFor, setOutcomeFor] = useState<any>(null);
  return (
    <div className="stack">
      <Alert>{a.error}</Alert>
      {(sub.interviews ?? []).map((i: any) => (
        <div key={i.id} className="card card-body">
          <div className="spread"><b>{i.round} · {dateTime(i.start_at)}</b><OutcomeBadges i={i} /></div>
          <div className="small muted">{i.mode} {i.link && <>· <a href={i.link} target="_blank" rel="noreferrer">{i.link}</a></>} {i.panel && `· Panel: ${i.panel}`}</div>
          {i.feedback && <div className="small" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{i.feedback}</div>}
          <div className="row" style={{ marginTop: 8, gap: 6 }}>
            {['scheduled', 'confirmed', 'reschedule_requested'].includes(i.status) && <Button small kind="primary" onClick={() => setOutcomeFor(i)}>Done…</Button>}
            {i.status === 'completed' && <Button small onClick={() => setOutcomeFor(i)}>{i.outcome ? 'Edit outcome' : 'Record outcome'}</Button>}
            <InterviewStatusMenu i={{ ...i, full_name: sub.full_name, submission_stage: sub.stage }} onDone={() => setOutcomeFor(i)} onChanged={() => onChanged()} onError={(m) => a.run(async () => { throw new Error(m); })} />
          </div>
        </div>
      ))}
      {outcomeFor && <InterviewOutcomeModal i={{ ...outcomeFor, full_name: sub.full_name, submission_stage: sub.stage }} onClose={() => setOutcomeFor(null)} onSaved={() => { setOutcomeFor(null); onChanged(); }} />}
      <h3>Schedule a client interview</h3>
      <div className="form three">
        <Field label="Round"><input value={f.v.round} onChange={f.set('round')} /></Field>
        <Field label="Date & time (your timezone)"><input type="datetime-local" value={f.v.start_at} onChange={f.set('start_at')} /></Field>
        <Field label="Duration (min)"><input type="number" value={f.v.duration_minutes} onChange={f.set('duration_minutes')} /></Field>
        <Field label="Mode"><select value={f.v.mode} onChange={f.set('mode')}><option value="video">Video</option><option value="phone">Phone</option><option value="in_person">In person</option></select></Field>
        <Field label="Meeting link / venue"><input value={f.v.link} onChange={f.set('link')} /></Field>
        <Field label="Panel"><input value={f.v.panel} onChange={f.set('panel')} /></Field>
      </div>
      <div className="checks">Reminders (confirmation, T-24h, T-2h, T-15m):
        <label><input type="checkbox" checked={f.v.whatsapp} onChange={f.set('whatsapp')} /> WhatsApp</label>
        <label><input type="checkbox" checked={f.v.sms} onChange={f.set('sms')} /> SMS</label>
        <label><input type="checkbox" checked={f.v.email} onChange={f.set('email')} /> Email + calendar invite</label></div>
      <div><Button kind="primary" busy={a.busy} disabled={!f.v.start_at} onClick={schedule}>Schedule & send confirmation</Button></div>
    </div>
  );
}

export { STAGES, inr };
