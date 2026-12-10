'use client';
import { api, getUser } from '@/lib/api';
import { Alert, Card, Loading, Page, useAction, useApi } from '@/lib/ui';
import { TaskButton } from '@/components/TaskButton';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const when = (t?: string | null) => (t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'not yet');

function Status({ s }: { s?: any }) {
  if (!s) return <span className="pill">not trained yet</span>;
  const ok = s.status === 'trained';
  return <span className={`pill ${ok ? 'green' : ''}`}>{ok ? 'learning in use' : 'collecting decisions'}</span>;
}
function Metric({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return <div className="lm"><div className="small muted">{label}</div><div className="lm-v">{value}</div>{hint && <div className="small muted">{hint}</div>}</div>;
}

export default function LearningPage() {
  const { data, error, reload } = useApi<any>('/learning');
  const a = useAction();
  const isAdmin = getUser()?.role === 'admin';
  const r = data?.report ?? {};
  const ex = (kind: string, source?: string) => (data?.examples ?? []).filter((e: any) => e.kind === kind && (!source || e.source === source)).reduce((s: number, e: any) => s + e.n, 0);
  const d = data?.decisions ?? {};
  return (
    <Page title="Rules & learning" subtitle="The built-in rules do the work for free. They also learn from decisions already made, by AI on earlier runs and by your team, and get better as those decisions pile up."
      actions={<>
        <TaskButton task="learn_rules" label="Learn now" done={() => reload()} />
        <TaskButton task="learn_and_apply" kind="primary" label="Learn and re-check existing records" confirmText="Learn from all decisions so far, then run the duplicate review, role placement and junk check again over existing records with what was learned? No AI is used." done={() => reload()} />
      </>}>
      <Alert>{error ?? a.error}</Alert>
      {!data ? <Loading /> : <div className="stack" style={{ gap: 14 }}>
        <Card>
          <div className="spread" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div className="small">Last learned: <b>{when(data.trained_at)}</b>{r.took_ms != null && <span className="muted"> · took {(r.took_ms / 1000).toFixed(1)}s</span>}. It learns again after every AI batch and after merges and junk decisions, and once a day.</div>
            {isAdmin && <label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={data.enabled} onChange={(e) => a.run(async () => { await api('/learning', { method: 'PUT', body: { enabled: e.target.checked } }); reload(); })} /> Use what the rules learned (off = hand-written rules only)</label>}
          </div>
          <div className="grid g4" style={{ marginTop: 12 }}>
            <Metric label="Duplicate decisions" value={`${Math.max(r.dedupe?.examples ?? 0, Math.max(d.ai_pairs ?? 0, ex('dedupe_pair', 'ai')) + ex('dedupe_pair', 'human'))}`} hint={`${Math.max(d.ai_pairs ?? 0, ex('dedupe_pair', 'ai'))} by AI · ${ex('dedupe_pair', 'human')} by your team`} />
            <Metric label="Junk decisions" value={`${(d.ai_quality ?? 0) + (d.manual_quality ?? 0)}`} hint={`${d.ai_quality ?? 0} by AI · ${d.manual_quality ?? 0} by your team`} />
            <Metric label="Role decisions" value={`${(d.ai_roles ?? 0) + (d.manual_roles ?? 0)}`} hint={`${d.ai_roles ?? 0} by AI · ${d.manual_roles ?? 0} by your team`} />
            <Metric label="Resumes read by AI" value={`${d.ai_parsed ?? 0}`} hint={`${ex('resume_parse')} kept for learning`} />
          </div>
        </Card>

        <div className="grid g2" style={{ alignItems: 'start' }}>
          <Card title="Duplicates" actions={<Status s={r.dedupe} />}>
            <p className="small muted" style={{ marginTop: 0 }}>When the hand-written rules can only say “unsure”, a model trained on earlier same / different decisions decides, but only where it was right at least 95% of the time on those decisions.</p>
            <div className="grid g3">
              <Metric label="Decisions learned from" value={r.dedupe?.examples ?? 0} hint={r.dedupe ? `${r.dedupe.same} same · ${r.dedupe.different} different · ${r.dedupe.from_people} by your team` : undefined} />
              <Metric label="Right on held-back decisions" value={pct(r.dedupe?.accuracy)} hint={r.dedupe?.held_out ? `${r.dedupe.held_out} decisions held back to test` : undefined} />
              <Metric label="Hand rules agree with AI" value={pct(r.dedupe?.rules_agree_with_ai)} hint={r.dedupe?.rules_compared ? `on ${r.dedupe.rules_compared} pairs AI judged` : 'no AI verdicts yet'} />
            </div>
            {r.dedupe?.status && r.dedupe.status !== 'trained' && <div className="small muted" style={{ marginTop: 8 }}>{cap(r.dedupe.status)}.</div>}
            {r.dedupe?.top_evidence && <div className="small" style={{ marginTop: 8 }}><b>What it weighs most:</b> {r.dedupe.top_evidence.map((e: any) => `${e.feature} (${e.weight > 0 ? 'points to same' : 'points to different'})`).join(' · ')}</div>}
          </Card>

          <Card title="Company names" actions={<Status s={r.aliases?.learned ? { status: 'trained' } : undefined} />}>
            <p className="small muted" style={{ marginTop: 0 }}>Employer spellings that turned out to be one company, from AI grouping jobs while merging and from merges where the same job had different employer names. Used by duplicate checks and merges.</p>
            <Metric label="Name pairs learned" value={r.aliases?.learned ?? 0} hint={r.aliases ? `${r.aliases.candidates} seen so far (needs AI once, or two merges)` : undefined} />
            {r.aliases?.examples?.length > 0 && <div className="small" style={{ marginTop: 8 }}>{r.aliases.examples.map((x: any, i: number) => <div key={i}>{x.a} = {x.b} <span className="muted">· seen {x.seen}×</span></div>)}</div>}
          </Card>

          <Card title="Junk check" actions={<Status s={r.junk} />}>
            <p className="small muted" style={{ marginTop: 0 }}>Words of documents AI or your team judged junk, against those judged real. Adds weight when a new document reads like earlier junk (it only acts when very sure).</p>
            <div className="grid g3">
              <Metric label="Decisions learned from" value={(r.junk?.junk_examples ?? 0) + (r.junk?.real_examples ?? 0)} hint={r.junk ? `${r.junk.junk_examples} junk · ${r.junk.real_examples} real` : undefined} />
              <Metric label="Right when sure" value={pct(r.junk?.accuracy_when_sure)} hint={r.junk?.sure_share != null ? `sure on ${pct(r.junk.sure_share)} of held-back profiles` : undefined} />
              <Metric label="Hand rules agree with AI" value={pct(r.junk?.rules_agree_with_ai)} hint={r.junk?.rules_compared ? `on ${r.junk.rules_compared} profiles AI judged` : 'no AI verdicts yet'} />
            </div>
            {r.junk?.status && r.junk.status !== 'trained' && <div className="small muted" style={{ marginTop: 8 }}>{cap(r.junk.status)}.</div>}
            {r.junk?.junk_words?.length > 0 && <div className="small" style={{ marginTop: 8 }}><b>Words typical of junk here:</b> {r.junk.junk_words.join(', ')}</div>}
          </Card>

          <Card title="Technical roles" actions={<Status s={r.roles} />}>
            <p className="small muted" style={{ marginTop: 0 }}>What people placed under each role by AI or by your team have in common (skills, title words). Used for people the hand-written role rules cannot place.</p>
            <div className="grid g3">
              <Metric label="People learned from" value={r.roles?.people ?? 0} hint={r.roles ? `${r.roles.by_ai} by AI · ${r.roles.by_hand} by your team` : undefined} />
              <Metric label="Roles learned" value={r.roles?.roles_learned ?? 0} />
              <Metric label="Right when it places someone" value={pct(r.roles?.precision)} hint={r.roles?.coverage != null ? `places ${pct(r.roles.coverage)} of those people` : undefined} />
            </div>
            {r.roles?.status && r.roles.status !== 'trained' && <div className="small muted" style={{ marginTop: 8 }}>{cap(r.roles.status)}.</div>}
            {r.roles?.sample?.length > 0 && <div className="small" style={{ marginTop: 8 }}>{r.roles.sample.map((x: any) => <div key={x.role}><b>{x.role}</b> <span className="muted">({x.people} people):</span> {x.skills.join(', ')}</div>)}</div>}
          </Card>

          <Card title="Reading resumes" actions={<Status s={r.vocabulary?.employers ? { status: 'trained' } : undefined} />}>
            <p className="small muted" style={{ marginTop: 0 }}>Employers and job titles that appear across many histories (and in resumes AI read) help the rules tell the company from the job title in lines like “Infosys | Senior Developer”.</p>
            <div className="grid g3">
              <Metric label="Known employers" value={r.vocabulary?.employers ?? 0} />
              <Metric label="Known job titles" value={r.vocabulary?.titles ?? 0} />
              <Metric label="Rules found AI's employers" value={pct(r.vocabulary?.rules_found_ai_employers)} hint={r.vocabulary?.ai_reads ? `on ${r.vocabulary.ai_reads} resumes AI read` : 'no AI reads kept yet'} />
            </div>
          </Card>

          <Card title="LinkedIn search titles" actions={<Status s={r.search?.titles ? { status: 'trained' } : undefined} />}>
            <p className="small muted" style={{ marginTop: 0 }}>Job titles AI suggested for a requirement are reused for similar requirements, next to the built-in title list.</p>
            <Metric label="Job titles with learned search titles" value={r.search?.titles ?? 0} />
          </Card>
        </div>

        <Card title="Where AI can still be used, by hand">
          <p className="small" style={{ marginTop: 0 }}>Each of these appears only when an Anthropic key is set, is marked <b>(credits)</b>, and is logged on the AI usage page. Every answer AI gives is kept so the rules learn from it.</p>
          <ul className="small">
            <li><b>Uploads and imports:</b> “Read these resumes with AI” for one import.</li>
            <li><b>Candidate profile:</b> “Re-read resume with AI”, “Write with AI” (headline and About), “Find on LinkedIn”; in Technical roles, “Let AI choose”.</li>
            <li><b>Requirement:</b> “Extract with AI” for the JD; “Improve with AI” for LinkedIn search strings; “Polish the wording with AI” when exporting resumes.</li>
            <li><b>Duplicates:</b> “Ask AI” on a group; “AI second opinion on unsure”; AI when combining job histories in a merge.</li>
            <li><b>Junk check:</b> “Ask AI” on selected profiles; “AI second opinion”. <b>Roles:</b> “AI placement”. <b>LinkedIn profiles:</b> “AI look-up”.</li>
          </ul>
        </Card>
      </div>}
    </Page>
  );
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
