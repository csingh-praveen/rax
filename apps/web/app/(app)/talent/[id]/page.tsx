'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Tabs, date, dateTime, rate, useAction, useApi, useForm } from '@/lib/ui';
import { PersonReview } from '@/components/PersonReview';

export default function PersonDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, error, reload } = useApi(`/persons/${id}`);
  const msgs = useApi<any[]>(`/messages?person_id=${id}`);
  const reqs = useApi<any[]>('/requirements');
  const [tab, setTab] = useState('profile');
  const [review, setReview] = useState(false);
  const [bank, setBank] = useState(false);
  const a = useAction();
  const user = getUser();
  if (error) return <Page title="Profile"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Profile"><Loading /></Page>;
  const p = data.person;
  const set = (body: any) => a.run(async () => { await api(`/persons/${id}`, { method: 'PATCH', body }); reload(); });
  return (
    <Page title={p.full_name} subtitle={<>{p.headline ?? p.current_designation ?? ''} {p.current_org && <>· {p.current_org}</>}</>}
      actions={<>
        <select style={{ width: 150 }} value={p.status} onChange={(e) => set({ status: e.target.value })}>{['candidate', 'active', 'bench', 'alumni', 'do_not_engage'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select>
        <select style={{ width: 230 }} value="" onChange={(e) => e.target.value && a.run(async () => { await api('/submissions', { body: { requirement_id: Number(e.target.value), person_id: Number(id) } }); router.push(`/requirements/${e.target.value}`); })}>
          <option value="">Add to requirement…</option>{(reqs.data ?? []).filter((r) => !['filled', 'cancelled'].includes(r.status)).map((r) => <option key={r.id} value={r.id}>{r.client}: {r.title}</option>)}</select>
        <Button kind="primary" onClick={() => setReview(true)}>{p.needs_review ? 'Review & approve' : 'Edit profile'}</Button></>}>
      <Alert>{a.error}</Alert>
      {p.needs_review && <Alert tone="warn">This profile was created automatically and needs a quick check. {data.documents.find((d: any) => d.error)?.error}</Alert>}
      <div className="row" style={{ marginBottom: 12 }}>
        {p.tags.map((t: string) => <span key={t} className="chip plain">{t}</span>)}
        <Badge tone={p.consent_status === 'given' ? 'green' : p.consent_status === 'withdrawn' ? 'red' : 'amber'}>{`consent ${p.consent_status}`}</Badge>
        {p.whatsapp_opt_in && <Badge tone="green">WhatsApp opt-in</Badge>}
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'profile', label: 'Profile' }, { id: 'docs', label: `Documents (${data.documents.length})` }, { id: 'work', label: `Submissions & assignments` }, { id: 'msgs', label: 'Messages' }]} />
      {tab === 'profile' && (
        <div className="grid g3">
          <Card title="Details">
            <dl className="kv">
              <dt>Email</dt><dd>{p.email ?? '—'}</dd><dt>Phone</dt><dd>{p.phone ?? '—'}</dd>
              <dt>LinkedIn</dt><dd>{p.linkedin_url ? <a href={p.linkedin_url.startsWith('http') ? p.linkedin_url : `https://${p.linkedin_url}`} target="_blank" rel="noreferrer">profile</a> : '—'}</dd>
              <dt>Location</dt><dd>{[p.city, p.state, p.country].filter(Boolean).join(', ') || '—'}</dd>
              <dt>Work mode</dt><dd>{p.work_mode ?? 'not stated'} {p.work_mode_verified_at && <span className="small muted">(verified {date(p.work_mode_verified_at)})</span>}</dd>
              <dt>Employment type</dt><dd>{p.employment_type ?? '—'}</dd>
              <dt>In role since</dt><dd>{date(p.current_start)}</dd>
              <dt>Total experience</dt><dd>{p.total_exp_months != null ? `${(p.total_exp_months / 12).toFixed(1)} yrs` : '—'}</dd>
              <dt>Practice · seniority</dt><dd>{p.practice ?? '—'} · {p.seniority ?? '—'}</dd>
              <dt>Notice</dt><dd>{p.notice_days != null ? `${p.notice_days} days` : '—'}</dd>
              <dt>Availability</dt><dd>{p.availability}</dd>
              <dt>Source</dt><dd>{p.source ?? '—'}</dd>
            </dl>
            {['admin', 'finance', 'hr_ops'].includes(user?.role ?? '') && <div style={{ marginTop: 12 }}>
              <b className="small">Bank details</b><div className="small">{data.bank ? `${data.bank.account_name} · ${data.bank.account} · ${data.bank.ifsc}` : 'Not added'}</div>
              <Button small onClick={() => setBank(true)}>{data.bank ? 'Update' : 'Add'} bank details</Button></div>}
          </Card>
          <Card title="Skills (years from roles where used)">
            {data.skills.length ? data.skills.map((s: any) => (
              <div key={s.skill} style={{ marginBottom: 6 }}>
                <div className="spread small"><span>{p.primary_stack.includes(s.skill) ? <b>{s.skill}</b> : s.skill}</span><span className="muted">{s.months ? `${(s.months / 12).toFixed(1)} yrs` : 'listed'}{s.last_used ? ` · last ${s.last_used.slice(0, 4)}` : ''}</span></div>
                <div className="bar"><div style={{ width: `${Math.min(100, (s.months / Math.max(1, p.total_exp_months ?? 120)) * 100)}%` }} /></div>
              </div>)) : <Empty>No skills extracted</Empty>}
            {p.certifications.length > 0 && <><h3 style={{ marginTop: 12 }}>Certifications</h3><ul className="small">{p.certifications.map((c: string) => <li key={c}>{c}</li>)}</ul></>}
          </Card>
          <Card title="Experience">
            {data.employment.length ? <div className="timeline">{data.employment.map((e: any) => (
              <div key={e.id} className="item"><b>{e.title ?? 'Role'}</b><span className="small">{e.employer ?? '—'} {e.location && `· ${e.location}`} {e.work_mode && <Badge>{e.work_mode}</Badge>}</span>
                <div className="small muted">{date(e.start_date)} – {e.end_date ? date(e.end_date) : 'Present'}</div></div>))}</div> : <Empty>No employment timeline</Empty>}
            {p.education?.length > 0 && <><h3 style={{ marginTop: 12 }}>Education</h3>{p.education.map((e: any, i: number) => <div key={i} className="small">{e.text}</div>)}</>}
          </Card>
          {p.summary && <Card title="Summary" style={{ gridColumn: '1 / -1' }}><p style={{ margin: 0 }}>{p.summary}</p></Card>}
        </div>
      )}
      {tab === 'docs' && (
        <div className="grid g2">
          <Card title="Source documents" pad={false}>
            {data.documents.length ? <table className="t"><tbody>{data.documents.map((d: any) => (
              <tr key={d.id}><td><a href={fileUrl(`/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{d.filename}</a><div className="small muted">{d.source}{d.source_path ? ` · ${d.source_path}` : ''} · {date(d.created_at)}</div></td>
                <td><Badge tone={d.sensitive ? 'red' : 'blue'}>{d.doc_class ?? 'unclassified'}</Badge></td><td><Badge>{d.status}</Badge></td></tr>))}</tbody></table> : <Empty>No documents</Empty>}
          </Card>
          <Card title="Generated resumes" pad={false}>
            {data.resumes.length ? <table className="t"><tbody>{data.resumes.map((r: any) => (
              <tr key={r.id}><td><a href={fileUrl(`/resumes/${r.id}/file`)}>Version {r.id}</a><div className="small muted">{r.template} · {dateTime(r.created_at)}</div></td><td>{r.approved_at ? <Badge tone="green">approved</Badge> : <Badge>draft</Badge>}</td></tr>))}</tbody></table>
              : <Empty>Generate a JD-aligned resume from a requirement&apos;s pipeline</Empty>}
          </Card>
        </div>
      )}
      {tab === 'work' && (
        <div className="grid g2">
          <Card title="Submissions" pad={false}>{data.submissions.length ? <table className="t"><tbody>{data.submissions.map((s: any) => (
            <tr key={s.id}><td><Link href={`/requirements/${s.requirement_id}`}>{s.title}</Link><div className="small muted">{s.client}</div></td><td><span className={`score ${s.match_score >= 75 ? 'hi' : 'mid'}`}>{s.match_score}</span></td><td><Badge>{s.stage}</Badge></td></tr>))}</tbody></table> : <Empty>Not submitted anywhere</Empty>}</Card>
          <Card title="Assignments" pad={false}>{data.placements.length ? <table className="t"><tbody>{data.placements.map((pl: any) => (
            <tr key={pl.id}><td>{pl.role_title}<div className="small muted">{pl.client} · {date(pl.start_date)} – {date(pl.end_date)}</div></td><td className="n small">bill {rate(pl.bill_rate, pl.rate_unit)}<br />pay {rate(pl.pay_rate, pl.rate_unit)}</td><td><Badge>{pl.status}</Badge></td></tr>))}</tbody></table> : <Empty>No assignments</Empty>}</Card>
        </div>
      )}
      {tab === 'msgs' && <Card pad={false}>{(msgs.data ?? []).length ? <table className="t"><tbody>{msgs.data!.map((m) => (
        <tr key={m.id}><td className="small">{dateTime(m.created_at)}</td><td><Badge tone="blue">{m.channel}</Badge></td><td className="small">{m.body}{m.reply && <div><b>Reply:</b> {m.reply}</div>}</td><td><Badge>{m.status}</Badge></td></tr>))}</tbody></table> : <Empty>No messages</Empty>}</Card>}
      {user?.role === 'admin' && <div style={{ marginTop: 24 }}><Button kind="danger" small onClick={() => confirm(`Erase ${p.full_name} and all their documents? This cannot be undone.`) && a.run(async () => { const r = await api(`/persons/${id}`, { method: 'DELETE' }); if (r.ok) router.push('/talent'); else throw new Error(r.error); })}>Erase person (data deletion request)</Button></div>}
      {review && <PersonReview personId={Number(id)} onClose={() => { setReview(false); reload(); }} />}
      {bank && <BankForm personId={Number(id)} onClose={() => { setBank(false); reload(); }} />}
    </Page>
  );
}

function BankForm({ personId, onClose }: { personId: number; onClose: () => void }) {
  const f = useForm({ account_name: '', account_number: '', ifsc: '', bank_name: '' }); const a = useAction();
  return <Modal title="Bank details (stored encrypted)" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Account holder"><input value={f.v.account_name} onChange={f.set('account_name')} /></Field>
    <Field label="Bank"><input value={f.v.bank_name} onChange={f.set('bank_name')} /></Field>
    <Field label="Account number"><input value={f.v.account_number} onChange={f.set('account_number')} /></Field>
    <Field label="IFSC"><input value={f.v.ifsc} onChange={f.set('ifsc')} /></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { const r = await api(`/persons/${personId}/bank`, { method: 'PUT', body: f.v }); if (!r.ok) throw new Error(r.error); onClose(); })}>Save</Button></div></Modal>;
}
