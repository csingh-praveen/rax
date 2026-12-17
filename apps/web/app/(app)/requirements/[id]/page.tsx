'use client';
import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { getUser, api } from '@/lib/api';
import { Alert, Badge, Button, Card, Loading, Page, Tabs, inr, rate, years, useAction, useApi } from '@/lib/ui';
import { useRouter } from 'next/navigation';
import { RequirementForm } from '@/components/RequirementForm';
import { SubmissionModal, STAGES } from '@/components/SubmissionModal';
import { OfferLetterModal, OfferDownloads } from '@/components/OfferLetterModal';
import { ExportResumes } from '@/components/ExportResumes';
import { SearchStrings } from '@/components/SearchStrings';
import { SearchPanel, criteriaFromRequirement } from '@/components/SearchPanel';
import { UploadResumes } from '@/components/UploadResumes';
import { SuggestedCandidates } from '@/components/SuggestedCandidates';
import { timingLabel } from '@/lib/timing';
import { AssignToContract } from '@/components/ContractForm';

export default function RequirementDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, reload } = useApi(`/requirements/${id}`);
  const [tab, setTab] = useState('pipeline');
  const [ready, setReady] = useState(false);
  useEffect(() => { const t = new URLSearchParams(location.search).get('tab'); if (t) setTab(t); setReady(true); }, []);
  const [edit, setEdit] = useState(false);
  const [upload, setUpload] = useState(false);
  const [subId, setSubId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const [assign, setAssign] = useState<number[] | null>(null);
  const [offerFor, setOfferFor] = useState<number[] | null>(null);
  const canOffer = ['admin', 'recruiter', 'account_manager', 'hr_ops'].includes(getUser()?.role ?? '');
  const [pq, setPq] = useState('');
  const router = useRouter();
  const act = useAction();
  if (error) return <Page title="Requirement"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Requirement"><Loading /></Page>;
  const r = data.requirement;
  const sub = data.pipeline.find((s: any) => s.id === subId);
  const move = async (s: any, stage: string) => { try { await api(`/submissions/${s.id}`, { method: 'PATCH', body: { stage } }); } catch (e: any) { alert(e.message); } reload(); };
  const timing = timingLabel(r);
  const pwords = pq.toLowerCase().split(/\s+/).filter(Boolean);
  const pmatch = (s: any) => !pwords.length || pwords.every((w) => [s.full_name, s.headline, s.current_org, s.city, s.email, s.phone, s.stage].join(' ').toLowerCase().includes(w));
  const waiting = data.pipeline.filter((s: any) => ['selected', 'offered'].includes(s.stage) && !s.placement_id);
  const toOffer = data.pipeline.filter((s: any) => s.stage === 'selected' && !(s.offer && ['issued', 'accepted'].includes(s.offer.status)));
  // on hold / delete: only while nobody is placed, no contract is attached and it is not filled
  const locked = r.status === 'filled' ? 'it is filled' : r.contract_id ? 'a contract is assigned to it' : data.pipeline.some((s: any) => s.placement_id) ? 'a contractor is placed on it' : null;
  const hold = (on: boolean) => act.run(async () => { await api(`/requirements/${id}/hold`, { body: { on } }); reload(); });
  const remove = () => {
    if (!confirm(`Delete "${r.title}"? Its pipeline (${data.pipeline.length} candidate${data.pipeline.length === 1 ? '' : 's'}) and any interviews go with it; the candidates' profiles stay. This cannot be undone.`)) return;
    act.run(async () => { await api(`/requirements/${id}`, { method: 'DELETE' }); router.push('/requirements'); });
  };
  return (
    <Page title={r.title} subtitle={<><Link href={`/clients/${r.client_id}`}>{r.client}</Link> · SPOC {r.spoc ?? '—'} · {r.positions} position(s) · {rate(r.bill_rate, r.rate_unit)}{timing && <> · 🕒 {timing}</>}</>}
      actions={<><Badge>{r.priority}</Badge><Badge>{r.status}</Badge>{canOffer && toOffer.length > 0 && <Button kind="primary" onClick={() => setOfferFor(toOffer.map((s: any) => s.id))} title="Offer letters for the candidates at Selected">Issue offer letter{toOffer.length > 1 ? `s (${toOffer.length})` : ''}</Button>}{waiting.length > 0 && <Button kind={toOffer.length && canOffer ? undefined : 'primary'} onClick={() => setAssign([])} title="Put the candidates the client selected on a contract">Assign {waiting.length} selected to contract</Button>}<Button onClick={() => setExporting(true)}>Export resumes (Word)</Button><Button onClick={() => setUpload(true)}>Upload resumes</Button><Button onClick={() => setEdit(true)}>Edit</Button>
        {r.status === 'on_hold' ? <Button onClick={() => hold(false)} busy={act.busy}>Resume</Button> : <Button onClick={() => hold(true)} disabled={!!locked} title={locked ? `Cannot be put on hold: ${locked}` : 'Pause the search; resume any time'}>Put on hold</Button>}
        <Button kind="danger" onClick={remove} disabled={!!locked} title={locked ? `Cannot be deleted: ${locked}` : 'Delete this requirement'}>Delete</Button></>}>
      <Alert>{act.error}</Alert>
      {r.status === 'on_hold' && <Alert tone="warn">On hold. It stays out of the open requirements until you resume it.</Alert>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'pipeline', label: `Pipeline (${data.pipeline.length})` }, { id: 'suggested', label: 'Suggested candidates' }, { id: 'search', label: 'Find candidates' }, { id: 'jd', label: 'Job description' }]} />
      {tab === 'pipeline' && data.pipeline.length > 4 && <div className="quick-search row"><input type="search" value={pq} onChange={(e) => setPq(e.target.value)} placeholder="Find a candidate in the pipeline: name, company, city…" style={{ width: 340 }} aria-label="Search the pipeline" />{pq && <span className="small muted">{data.pipeline.filter((s: any) => pmatch(s)).length} of {data.pipeline.length}</span>}</div>}
      {tab === 'pipeline' && (
        <div className="kanban">
          {STAGES.map((stage) => {
            const items = data.pipeline.filter((s: any) => s.stage === stage && pmatch(s));
            return (
              <div key={stage} className="lane" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const s = data.pipeline.find((x: any) => x.id === Number(e.dataTransfer.getData('id'))); if (s && s.stage !== stage) move(s, stage); }}>
                <div className="lane-head"><span>{stage.replace('_', ' ')}</span><span>{items.length}</span></div>
                {stage === 'selected' && canOffer && toOffer.length > 0 && <button className="lane-action" onClick={() => setOfferFor(toOffer.map((s: any) => s.id))}>Offer letters →</button>}
                {stage === 'selected' && waiting.length > 0 && <button className="lane-action" onClick={() => setAssign([])}>Assign to contract →</button>}
                {items.map((s: any) => (
                  <div key={s.id} className="kcard" draggable onDragStart={(e) => e.dataTransfer.setData('id', String(s.id))} onClick={() => setSubId(s.id)}>
                    <div className="spread"><b>{s.full_name}</b><span className={`score ${s.match_score >= 75 ? 'hi' : s.match_score >= 50 ? 'mid' : 'lo'}`}>{s.match_score ?? '—'}</span></div>
                    <div className="small muted">{s.headline ?? s.current_org}</div>
                    <div className="small muted">{years(s.total_exp_months)} · {s.city ?? '—'} · {s.work_mode ?? 'mode ?'}</div>
                    {s.bill_rate != null && Number(s.bill_rate) !== Number(r.bill_rate) && <div className="small">Bid {rate(s.bill_rate, r.rate_unit)}</div>}
                    {s.offered_pay && <div className="small">Offer {inr(s.offered_pay)}/{s.pay_unit === 'hour' ? 'hr' : 'mo'} · <b style={{ color: s.margin_pct < 15 ? 'var(--bad)' : 'var(--good)' }}>{s.margin_pct}%</b></div>}
                    {s.interviews?.length > 0 && <div className="small"><Badge tone="violet">{s.interviews.length} interview(s)</Badge></div>}
                    {s.contract_name && <div className="small"><Badge tone="green">{`on ${s.contract_name}`}</Badge></div>}
                    {s.offer && <div className="small offer-line" onClick={(e) => e.stopPropagation()}><span className="mono" title={`Offer letter ${s.offer.status}`}>{s.offer.ref_no.split('/').slice(-2).join('/')}</span> <Badge tone={s.offer.status === 'accepted' ? 'green' : s.offer.status === 'issued' ? 'blue' : 'gray'}>{s.offer.status}</Badge>{canOffer && <OfferDownloads id={s.offer.id} />}</div>}
                    {canOffer && s.stage === 'selected' && !(s.offer && ['issued', 'accepted'].includes(s.offer.status)) && <button className="link small" onClick={(e) => { e.stopPropagation(); setOfferFor([s.id]); }}>Issue offer letter</button>}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {tab === 'suggested' && ready && <SuggestedCandidates requirement={r} onShortlisted={reload} />}
      {tab === 'search' && <SearchPanel requirement={r} initial={criteriaFromRequirement(r)} onAdded={reload} />}
      {tab === 'jd' && (<>
        <div className="grid g2">
          <Card title="Job description"><pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', margin: 0 }}>{r.jd_text || '—'}</pre></Card>
          <Card title="Parsed criteria">
            <dl className="kv">
              <dt>Must-have</dt><dd className="chips">{r.must_skills.map((s: string) => <span key={s} className="chip">{s}</span>)}</dd>
              <dt>Nice-to-have</dt><dd className="chips">{r.nice_skills.map((s: string) => <span key={s} className="chip plain">{s}</span>)}</dd>
              <dt>Experience</dt><dd>{r.exp_min ?? '?'} – {r.exp_max ?? '?'} years</dd>
              <dt>Work mode</dt><dd>{r.work_mode}</dd>
              <dt>Locations</dt><dd>{(r.locations ?? []).map((l: any) => l.city).join(', ') || 'Any'}</dd>
              <dt>Work timings</dt><dd>{timing || <span className="muted">Not set: add them with Edit</span>}</dd>
              <dt>Start / duration</dt><dd>{r.start_date ?? '—'} · {r.duration_months ? `${r.duration_months} months` : '—'}</dd>
            </dl>
          </Card>
        </div>
        <div style={{ marginTop: 12 }}><SearchStrings requirementId={r.id} /></div>
      </>)}
      {edit && <RequirementForm initial={r} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
      {upload && <UploadResumes requirementId={r.id} onClose={() => { setUpload(false); reload(); }} onDone={reload} />}
      {exporting && <ExportResumes requirement={r} pipeline={data.pipeline} onClose={() => setExporting(false)} onDone={reload} />}
      {offerFor && <OfferLetterModal submissionIds={offerFor} onClose={() => setOfferFor(null)} onDone={reload} />}
      {sub && <SubmissionModal sub={sub} requirement={r} onClose={() => setSubId(null)} onChanged={reload} onAssign={() => { setSubId(null); setAssign([sub.id]); }} />}
      {assign && <AssignToContract requirement={r} preselect={assign.length ? assign : undefined} onClose={() => setAssign(null)} onDone={() => { setAssign(null); reload(); }} />}
    </Page>
  );
}
