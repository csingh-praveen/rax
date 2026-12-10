'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, Modal, Page, Stat, Tabs, date, useAction, useApi, years } from '@/lib/ui';
import { useTable, QuickSearch, SortSelect } from '@/lib/table';
import { Avatar } from '@/components/Profile';
import { TaskButton } from '@/components/TaskButton';

const FILTERS = [{ id: 'all', label: 'All' }, { id: 'safe', label: 'Safe to merge' }, { id: 'review', label: 'Needs a look' }, { id: 'ai_same', label: 'Judged: same person' }, { id: 'ai_different', label: 'Judged: different people' }];
const confClass = (c: number) => (c >= 90 ? 'hi' : c >= 70 ? 'mid' : 'lo');
const FIELD_LABEL: Record<string, string> = { full_name: 'Name', email: 'Email', phone: 'Phone', linkedin_url: 'LinkedIn', pan: 'PAN', city: 'City', state: 'State', country: 'Country', headline: 'Headline', summary: 'Summary',
  current_org: 'Current company', current_designation: 'Current title', current_start: 'In role since', employment_type: 'Employment type', work_mode: 'Work mode', total_exp_months: 'Experience',
  practice: 'Practice', seniority: 'Seniority', role_family: 'Role family', availability: 'Availability', notice_days: 'Notice (days)', expected_ctc: 'Expected CTC', source: 'Source', owner_id: 'Owner', resume_text: 'Resume text', resume_date: 'Resume date' };

export default function DuplicatesPage() {
  const [filter, setFilter] = useState('all');
  const { data, error, reload } = useApi(`/duplicates?filter=${filter}`, [filter]);
  const t = useTable<any>(data?.clusters, { text: (c) => [c.members.map((m: any) => [m.full_name, m.email, m.phone, m.current_org, m.city]), c.reasons],
    sorts: { confidence: (c) => c.confidence, size: (c) => c.members.length, name: (c) => c.members[0]?.full_name }, initial: ['confidence', 'desc'] });
  const [merge, setMerge] = useState<any>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [opt, setOpt] = useState({ reconsiderDismissed: false, redoAi: false, ai: false });
  const a = useAction();
  const s = data?.stats;
  return (
    <Page title="Duplicates" subtitle="Records that look like the same person: matched on email, phone, LinkedIn, PAN, name, employers with joining dates, education and skills. Built-in rules judge every pair same / different / unsure for free; AI is an optional second opinion."
      actions={<>
        {s?.ai_enabled && <TaskButton task="dedupe_ai" kind="ghost" label={`AI second opinion on unsure${s.ai_pending ? ` (${s.ai_pending})` : ''}`} confirmText="Ask AI about the pairs the built-in rules could not decide? This uses Anthropic credits." done={() => reload()} />}
        <TaskButton task="dedupe_merge_safe" label={`Merge all safe${s ? ` (${s.safe})` : ''}`} confirmText="Merge every group marked safe? Each merge keeps all documents, jobs, skills, emails and phone numbers on one profile." done={() => reload()} />
      </>}>
      <Alert>{error ?? a.error}</Alert><Alert tone="good">{info}</Alert>
      {s && <Alert tone="info">Every look-alike pair is checked by the built-in rules: same email, phone, LinkedIn or PAN; the same employers with the same joining dates (TCS and Tata Consultancy Services count as one); careers that cannot both be true. {s.rules_checked ?? 0} pairs judged{s.rules_unsure ? `, ${s.rules_unsure} left as unsure for you` : ''}.</Alert>}
      <div className="card" style={{ padding: '12px 16px', marginBottom: 14 }}>
        <div className="spread" style={{ alignItems: 'center' }}>
          <div>
            <b>Re-run deduplication on every profile already in the system</b>
            <div className="small muted">Compares all profiles again and judges every pair with the built-in rules (free). Runs in the background; you can keep working.
              {data?.scan?.finished && <> Last run {new Date(data.scan.finished).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{data.scan.result ? ` · ${data.scan.result.candidates ?? 0} pairs compared, ${data.scan.result.flagged ?? 0} flagged` : ''}.</>}</div>
            <div className="row small" style={{ marginTop: 6, gap: 14 }}>
              <label className="row" style={{ gap: 4 }}><input type="checkbox" style={{ width: 'auto' }} checked={opt.reconsiderDismissed} onChange={(e) => setOpt({ ...opt, reconsiderDismissed: e.target.checked })} />Also re-check pairs marked “Not the same”</label>
              <label className="row" style={{ gap: 4 }}><input type="checkbox" style={{ width: 'auto' }} checked={opt.redoAi} onChange={(e) => setOpt({ ...opt, redoAi: e.target.checked })} />Judge every pair again (also clears earlier AI verdicts)</label>
              {s?.ai_enabled && <label className="row" style={{ gap: 4 }}><input type="checkbox" style={{ width: 'auto' }} checked={opt.ai} onChange={(e) => setOpt({ ...opt, ai: e.target.checked })} />Also ask AI about unsure pairs (uses credits)</label>}
            </div>
          </div>
          <TaskButton task="dedupe_scan" kind="primary" label="Re-run deduplication" args={opt} done={() => reload()} />
        </div>
      </div>
      {s && <div className="grid g4" style={{ marginBottom: 14 }}>
        <Stat label="Groups to resolve" value={s.clusters} />
        <Stat label="Safe to merge" value={s.safe} hint="Same email, phone, LinkedIn or PAN plus matching career" tone={s.safe ? 'good' : undefined} />
        <Stat label="Checked by AI" value={s.ai_checked} hint={s.ai_enabled ? `${s.ai_pending} waiting` : 'AI not set up'} />
        <Stat label="AI says different people" value={s.ai_different} hint="Hidden from the list" />
      </div>}
      <Tabs value={filter} onChange={setFilter} tabs={FILTERS} />
      {data?.clusters.length > 0 && <QuickSearch t={t} placeholder="Find a person in the duplicate groups: name, email, phone, company…"><SortSelect t={t} options={[['confidence', 'Most certain first', 'desc'], ['confidence', 'Least certain first'], ['size', 'Biggest groups first', 'desc'], ['name', 'Name']]} /></QuickSearch>}
      {!data ? <Loading /> : !data.clusters.length ? <Empty>{filter === 'all' ? 'No duplicates found. Scans also run after every import.' : 'Nothing in this view.'}</Empty> : !t.rows.length ? <Empty>No group matches “{t.q}”</Empty> : t.rows.slice(0, 200).map((c: any) => (
        <Card key={c.key} title={<span className="row" style={{ gap: 8 }}>
          <span className={`conf ${confClass(c.confidence)}`}>{c.confidence}%</span>
          <span>{c.members.length} records{c.safe && <> · <Badge tone="green">safe</Badge></>}</span>
          {c.reasons.slice(0, 6).map((r: string) => <span key={r} className="pill" style={{ fontWeight: 500 }}>{r}</span>)}
          {c.conflicts.map((r: string) => <span key={r} className="pill" style={{ color: 'var(--bad)', fontWeight: 500 }}>{r}</span>)}
        </span>} actions={<>
          {s?.ai_enabled && <Button small kind="ghost" onClick={() => a.run(async () => { const r = await api('/ai/duplicates', { body: { ids: c.members.map((m: any) => m.id) } });
            setInfo(`AI: ${(r.verdicts ?? []).map((v: any) => `${v.verdict}${v.reason ? ` (${v.reason})` : ''}`).join('; ') || 'no verdict'}`); reload(); })}>Ask AI (credits)</Button>}
          <Button small onClick={() => a.run(async () => { await api('/duplicates/dismiss', { body: { ids: c.members.map((m: any) => m.id) } }); setInfo('Marked as different people. They will not be suggested again.'); reload(); })}>Not the same</Button>
          <Button small kind="primary" onClick={() => setMerge(c)}>Review & merge</Button></>}>
          {c.ai.length > 0 && <div className="small" style={{ marginBottom: 8 }}>{c.ai.map((x: any, i: number) => <div key={i}><b>{x.by === 'rules' ? 'Rules' : 'AI'}:</b> {x.verdict === 'same' ? 'same person' : x.verdict === 'different' ? 'different people' : 'unsure'} ({Math.round(x.confidence * 100)}%) · {x.reason}</div>)}</div>}
          <div className="dup-members">{c.members.map((m: any) => <Member key={m.id} m={m} primary={m.id === c.primary} />)}</div>
        </Card>))}
      {merge && <MergeModal cluster={merge} ai={!!s?.ai_enabled} onClose={() => setMerge(null)} onDone={(r: any) => { setMerge(null); setInfo(`Merged ${r.merged.length + 1} records into one profile.`); reload(); }} />}
    </Page>
  );
}

function Member({ m, primary }: { m: any; primary?: boolean }) {
  return (
    <div className={`dup-member ${primary ? 'primary' : ''}`}>
      <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}><Avatar name={m.full_name} size={32} />
        <div style={{ minWidth: 0 }}><Link href={`/talent/${m.id}`} target="_blank"><b>{m.full_name}</b></Link>{primary && <span className="small" style={{ color: 'var(--accent)' }}> · suggested keeper</span>}
          <div className="muted clamp2">{[m.current_designation, m.current_org].filter(Boolean).join(' at ') || '—'}</div></div></div>
      <div style={{ marginTop: 6 }}>{m.email ?? 'no email'} · {m.phone ?? 'no phone'}</div>
      <div className="muted">{[m.city, years(m.total_exp_months), `${m.documents} doc${m.documents === 1 ? '' : 's'}`, m.resume_date ? `resume ${date(m.resume_date)}` : null, m.live_placements ? 'on assignment' : null].filter(Boolean).join(' · ')}</div>
    </div>
  );
}

const show = (f: string, v: any) => {
  if (v === null || v === undefined || v === '') return <span className="muted">—</span>;
  if (f === 'total_exp_months') return years(v);
  if (/date|start/.test(f)) return date(String(v).slice(0, 10));
  return String(v);
};

function MergeModal({ cluster, ai, onClose, onDone }: any) {
  const [primary, setPrimary] = useState<number>(cluster.primary);
  const [useAi, setUseAi] = useState(false);
  const [plan, setPlan] = useState<any>(null);
  const [choices, setChoices] = useState<Record<string, number>>({});
  const a = useAction();
  const ids = cluster.members.map((m: any) => m.id);
  const name = (id: number) => cluster.members.find((m: any) => m.id === id)?.full_name ?? `#${id}`;
  useEffect(() => { setPlan(null); setChoices({}); a.run(async () => setPlan(await api('/duplicates/plan', { body: { primary, ids, ai: useAi } }))); }, [primary, useAi]); // eslint-disable-line
  const contested = (plan?.fields ?? []).filter((f: any) => new Set(f.options.map((o: any) => JSON.stringify(o.value))).size > 1);
  return (
    <Modal title={`Merge ${cluster.members.length} records`} onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      <div className="row" style={{ marginBottom: 10 }}>
        <b className="small">Keep as the main record:</b>
        {cluster.members.map((m: any) => <label key={m.id} className="row small" style={{ gap: 4 }}><input type="radio" style={{ width: 'auto' }} checked={primary === m.id} onChange={() => setPrimary(m.id)} />{m.full_name} <span className="muted">#{m.id}</span></label>)}
        {ai && <label className="row small" style={{ gap: 4, marginLeft: 'auto' }}><input type="checkbox" style={{ width: 'auto' }} checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />Use AI to combine job histories (credits)</label>}
      </div>
      {!plan ? <Loading /> : <>
        {plan.warnings.map((w: string) => <Alert key={w} tone="warn">{w}</Alert>)}
        <div className="grid g2">
          <div>
            <h3>Details {contested.length ? `(${contested.length} differ: pick the right one)` : '(no differences)'}</h3>
            <table className="t plan-t"><tbody>{contested.map((f: any) => (
              <tr key={f.field}><td className="small" style={{ width: 120 }}><b>{FIELD_LABEL[f.field] ?? f.field}</b></td><td>
                {f.options.filter((o: any, i: number, arr: any[]) => arr.findIndex((x) => JSON.stringify(x.value) === JSON.stringify(o.value)) === i).map((o: any) => (
                  <label key={o.id}><input type="radio" name={f.field} checked={JSON.stringify(f.options.find((x: any) => x.id === (choices[f.field] ?? f.from))?.value) === JSON.stringify(o.value)} onChange={() => setChoices({ ...choices, [f.field]: o.id })} />
                    <span><span className={f.field === 'summary' || f.field === 'resume_text' ? 'clamp3' : ''}>{show(f.field, o.value)}</span> <span className="muted">({name(o.id)})</span></span></label>))}
              </td></tr>))}</tbody></table>
            {(plan.alt_emails.length > 0 || plan.alt_phones.length > 0) && <p className="small">Also kept on the profile: {[...plan.alt_emails, ...plan.alt_phones].join(', ')}</p>}
            <p className="small muted">Status after merge: <b>{plan.status}</b> · consent: <b>{plan.consent_status}</b> · {plan.skills} skills (longest experience kept) · {plan.certifications.length} certifications · {plan.education.length} education entries · tags combined.</p>
            <p className="small muted">Moving to the main record: {Object.entries(plan.moves).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ') || 'nothing else'}.</p>
          </div>
          <div>
            <h3>Experience after merge ({plan.employment.length} jobs){plan.ai_used && <Badge tone="violet">AI</Badge>}</h3>
            {plan.employment.length ? plan.employment.map((j: any, i: number) => (
              <div key={i} className="li-exp" style={{ padding: '8px 0' }}><div>
                <div className="li-t">{j.title ?? 'Role'}</div><div className="li-s">{j.employer ?? '—'}</div>
                <div className="li-d">{date(j.start_date)} – {j.end_date ? date(j.end_date) : 'Present'}</div></div></div>)) : <Empty>No jobs on these records</Empty>}
          </div>
        </div>
      </>}
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" busy={a.busy} disabled={!plan} onClick={() => a.run(async () => onDone(await api('/duplicates/merge', { body: { primary, ids, choices, ai: useAi } })))}>Merge into {name(primary)}</Button></div>
    </Modal>
  );
}
