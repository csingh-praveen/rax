'use client';
import { useMemo, useState } from 'react';
import { api, fileUrl, getUser } from '@/lib/api';
import { Alert, Button, Card, Loading, Page, useAction, useApi } from '@/lib/ui';
import { useTable } from '@/lib/table';

// a fixed colour per feature (validated categorical palette, assigned in order, never cycled)
const COLOR: Record<string, string> = {
  resume_parsing: '#257de0', dedupe_review: '#f47230', quality_review: '#00b894', linkedin_lookup: '#f2a600',
  resume_polish: '#ee7fac', profile_writer: '#008a17', roles_placement: '#6a4ce2', search_strings: '#ec4647',
  dedupe_merge_jobs: '#9aa1ad', other: '#9aa1ad',
};
const ORDER = Object.keys(COLOR);
const SOURCE: Record<string, string> = { import: 'Automatic, during an import', task: 'Background task you started', manual: 'A button pressed on a page' };

const usd = (v: number) => (v >= 100 ? `$${v.toFixed(0)}` : v >= 1 ? `$${v.toFixed(2)}` : v > 0 ? `$${v.toFixed(v >= 0.01 ? 3 : 4)}` : '$0');
const num = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(v));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

const RANGES = [
  { id: '7', label: 'Last 7 days' }, { id: '30', label: 'Last 30 days' }, { id: '90', label: 'Last 90 days' },
  { id: 'month', label: 'This month' }, { id: 'last', label: 'Last month' }, { id: 'year', label: 'Last 12 months' },
];
function rangeOf(id: string) {
  const now = new Date();
  if (id === 'month') return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(now) };
  if (id === 'last') return { from: ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: ymd(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (id === 'year') return { from: ymd(new Date(now.getFullYear(), now.getMonth() - 11, 1)), to: ymd(now) };
  return { from: ymd(new Date(now.getTime() - (Number(id) - 1) * 864e5)), to: ymd(now) };
}

export default function AiUsagePage() {
  const [range, setRange] = useState('30');
  const r = rangeOf(range);
  const { data, error, reload } = useApi<any>(`/ai-usage?from=${r.from}&to=${r.to}`);
  const t = useTable<any>(data?.recent, { text: (c) => [c.label, c.feature, c.person, c.requirement, c.user_name, c.task, c.source, c.model, c.ok ? '' : 'failed'],
    sorts: { when: (c) => c.created_at, feature: (c) => c.label, for: (c) => c.person ?? c.requirement, by: (c) => c.user_name ?? c.task ?? c.source, tokens: (c) => Number(c.input_tokens) + Number(c.output_tokens), cost: (c) => Number(c.cost) }, initial: ['when', 'desc'] });
  const isAdmin = getUser()?.role === 'admin';
  const inr = data?.prices?.usd_to_inr ?? 88;
  const both = (v: number) => `${usd(v)} · ₹${(v * inr).toLocaleString('en-IN', { maximumFractionDigits: v * inr >= 100 ? 0 : 2 })}`;
  return (
    <Page title="AI usage & spend" subtitle="Every Anthropic call the app makes: which feature, what started it, tokens, web searches and the estimated cost. The Claude Console's billing page has the exact charges."
      actions={<>
        <div className="seg nowrap">{RANGES.map((x) => <button key={x.id} className={range === x.id ? 'on' : ''} onClick={() => setRange(x.id)}>{x.label}</button>)}</div>
        <a className="btn" href={fileUrl(`/ai-usage.csv?from=${r.from}&to=${r.to}`)}>Export CSV</a>
      </>}>
      <Alert>{error}</Alert>
      {!data ? <Loading /> : <>
        {!data.key_configured && <Alert tone="info">No Anthropic key is set in the .env file, so the app makes no AI calls at all. Everything runs on the built-in rules.</Alert>}
        {data.key_configured && <Alert tone="info">AI runs only when someone presses a button marked <b>(credits)</b>{data.on_import ? <>, and <b>during imports</b> (switched on in Settings → AI)</> : ' (AI during imports is off in Settings → AI)'}.
          Models: {data.models_in_use.main} for most features, {data.models_in_use.fast} for LinkedIn look-ups.</Alert>}

        <div className="grid g4" style={{ marginBottom: 14 }}>
          <Tile label={`Spend, ${RANGES.find((x) => x.id === range)!.label.toLowerCase()}`} value={usd(data.totals.cost)} sub={`₹${(data.totals.cost * inr).toLocaleString('en-IN', { maximumFractionDigits: 0 })} at ₹${inr}/$`} />
          <Tile label="This month so far" value={usd(data.month.to_date)} sub={`On pace for ${usd(data.month.projection)} · last month ${usd(data.month.last_month)}`} />
          <Tile label="AI calls" value={num(data.totals.calls)} sub={`${data.totals.failed ? `${data.totals.failed} failed · ` : ''}${data.totals.calls ? `${usd(data.totals.cost / data.totals.calls)} per call on average` : 'none in this period'}`} />
          <Tile label="Tokens" value={num(data.totals.input + data.totals.output)} sub={`${num(data.totals.input)} read · ${num(data.totals.output)} written${data.totals.searches ? ` · ${data.totals.searches} web searches` : ''}`} />
        </div>

        <div className="stack" style={{ gap: 14 }}>
        <Budget data={data} isAdmin={isAdmin} onSaved={reload} />

        <Card title="Spend per day, by feature">
          {data.by_day.length ? <DailyChart rows={data.by_day} from={data.from} to={data.to} features={data.features} /> : <Empty />}
        </Card>

        <Card title="Spend by feature" pad={false}>
          {data.by_feature.length ? <FeatureTable rows={data.by_feature} total={data.totals.cost} both={both} /> : <div style={{ padding: 16 }}><Empty /></div>}
        </Card>

        <div className="grid g2" style={{ alignItems: 'start' }}>
          <Card title="What started the calls">
            {data.by_source.length ? <Bars rows={data.by_source.map((s: any) => ({ label: SOURCE[s.source] ?? s.source, value: s.cost, note: `${s.calls} calls` }))} color="#257de0" fmt={usd} /> : <Empty />}
            {data.by_trigger.length > 0 && <table className="t small" style={{ marginTop: 10 }}><thead><tr><th>Started by</th><th className="r">Calls</th><th className="r">Spend</th></tr></thead>
              <tbody>{data.by_trigger.map((t: any) => <tr key={t.started_by}><td>{taskLabel(t.started_by)}</td><td className="r">{t.calls}</td><td className="r">{usd(t.cost)}</td></tr>)}</tbody></table>}
          </Card>
          <Card title="Spend by month (last 12 months)">
            {data.months.length ? <Bars rows={data.months.map((m: any) => ({ label: new Date(m.month + '-01').toLocaleString('en-GB', { month: 'short', year: 'numeric' }), value: m.cost, note: `${m.calls} calls` }))} color="#257de0" fmt={usd} /> : <Empty />}
          </Card>
        </div>

        <div className="grid g2" style={{ alignItems: 'start' }}>
          <Card title="By model" pad={false}>
            <table className="t"><thead><tr><th>Model</th><th className="r">Calls</th><th className="r">Tokens read</th><th className="r">Tokens written</th><th className="r">Spend</th></tr></thead>
              <tbody>{data.by_model.length ? data.by_model.map((m: any) => <tr key={m.model}><td className="mono small">{m.model}</td><td className="r">{m.calls}</td><td className="r">{num(m.input)}</td><td className="r">{num(m.output)}</td><td className="r">{usd(m.cost)}</td></tr>)
                : <tr><td colSpan={5} className="muted">No calls in this period.</td></tr>}</tbody></table>
          </Card>
          <Card title="Candidates with the most AI spend" pad={false}>
            <table className="t"><thead><tr><th>Candidate</th><th className="r">Calls</th><th className="r">Spend</th></tr></thead>
              <tbody>{data.top_people.length ? data.top_people.map((p: any) => <tr key={p.person_id}><td><a href={`/talent/${p.person_id}`}>{p.full_name}</a></td><td className="r">{p.calls}</td><td className="r">{usd(p.cost)}</td></tr>)
                : <tr><td colSpan={3} className="muted">No candidate-level calls in this period.</td></tr>}</tbody></table>
          </Card>
        </div>

        <Card title="Recent AI calls" pad={false} actions={<input type="search" value={t.q} onChange={(e) => t.setQ(e.target.value)} placeholder="Search feature, candidate, user…" style={{ width: 260 }} aria-label="Search AI calls" />}>
          <div style={{ maxHeight: 460, overflow: 'auto' }}>
            <table className="t"><thead><tr><t.Th k="when">When</t.Th><t.Th k="feature">Feature</t.Th><t.Th k="for">For</t.Th><t.Th k="by">Started by</t.Th><t.Th k="tokens" className="r">Tokens</t.Th><t.Th k="cost" className="r">Cost</t.Th></tr></thead>
              <tbody>{t.rows.length ? t.rows.map((c: any) => <tr key={c.id}>
                <td className="small" style={{ whiteSpace: 'nowrap' }}>{new Date(c.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
                <td><span className="dot" style={{ background: COLOR[c.feature] ?? COLOR.other }} />{c.label}{!c.ok && <span className="pill red" style={{ marginLeft: 6 }} title={c.error}>failed</span>}</td>
                <td className="small">{c.person ? <a href={`/talent/${c.person_id}`}>{c.person}</a> : c.requirement ? <a href={`/requirements/${c.requirement_id}`}>{c.requirement}</a> : <span className="muted">—</span>}</td>
                <td className="small">{c.user_name ?? (c.import_job_id ? `import #${c.import_job_id}` : c.task ? taskLabel(c.task) : SOURCE[c.source] ?? c.source)}</td>
                <td className="r small">{num(c.input_tokens)} / {num(c.output_tokens)}{c.web_searches ? ` · ${c.web_searches} search${c.web_searches > 1 ? 'es' : ''}` : ''}</td>
                <td className="r">{usd(c.cost)}</td></tr>) : <tr><td colSpan={6} className="muted">No AI calls in this period.</td></tr>}</tbody></table>
          </div>
        </Card>

        <Prices data={data} isAdmin={isAdmin} onSaved={reload} />
        </div>
      </>}
    </Page>
  );
}

const TASK: Record<string, string> = { dedupe_scan: 'Duplicate scan', dedupe_ai: 'Duplicates: AI second opinion', quality_ai: 'Junk clean-up: AI second opinion', quality_scan: 'Junk check', roles_ai: 'Roles: AI placement', profiles_ai: 'AI profile writing', linkedin_find: 'LinkedIn look-up' };
const taskLabel = (t: string) => TASK[t] ?? (t === 'button / page' ? 'Buttons on pages' : t.startsWith('import #') ? `Import ${t.slice(7)}` : t);

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="stat"><div className="small muted">{label}</div><div style={{ fontSize: 24, fontWeight: 650, margin: '2px 0' }}>{value}</div>{sub && <div className="small muted">{sub}</div>}</div>;
}
const Empty = () => <div className="muted small">No AI calls in this period.</div>;

function Budget({ data, isAdmin, onSaved }: { data: any; isAdmin: boolean; onSaved: () => void }) {
  const b = data.budget;
  const [v, setV] = useState<any>(null);
  const a = useAction();
  const f = v ?? { monthly_usd: b.monthly_usd ?? '', alert_pct: b.alert_pct, hard_stop: b.hard_stop };
  const pct = b.monthly_usd ? Math.min(100, (data.month.to_date / b.monthly_usd) * 100) : 0;
  const pace = b.monthly_usd ? (data.month.projection / b.monthly_usd) * 100 : 0;
  const tone = pct >= 100 ? '#b42318' : pct >= b.alert_pct ? '#b45309' : '#257de0';
  return (
    <Card title="Monthly budget" actions={isAdmin && (v ? <><Button small onClick={() => setV(null)}>Cancel</Button><Button small kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api('/ai-usage/budget', { method: 'PUT', body: f }); setV(null); onSaved(); })}>Save</Button></>
      : <Button small onClick={() => setV(f)}>{b.monthly_usd ? 'Change' : 'Set a budget'}</Button>)}>
      <Alert>{a.error}</Alert>
      {v ? <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'end' }}>
        <label className="small"><b>Budget per month (USD)</b><input type="number" min={0} step={1} style={{ width: 120 }} value={f.monthly_usd} onChange={(e) => setV({ ...f, monthly_usd: e.target.value })} placeholder="no budget" /></label>
        <label className="small"><b>Warn at (%)</b><input type="number" min={1} max={100} style={{ width: 80 }} value={f.alert_pct} onChange={(e) => setV({ ...f, alert_pct: e.target.value })} /></label>
        <label className="row small"><input type="checkbox" style={{ width: 'auto' }} checked={!!f.hard_stop} onChange={(e) => setV({ ...f, hard_stop: e.target.checked })} /> Stop all AI calls once the budget is reached (the built-in rules keep working)</label>
      </div> : !b.monthly_usd ? <div className="small muted">No budget set. Set one to see how this month is tracking{isAdmin ? ', and optionally stop AI once it is reached' : ''}.</div> : <>
        <div className="spread small"><span><b>{usd(data.month.to_date)}</b> of {usd(b.monthly_usd)} used this month ({pct.toFixed(0)}%)</span>
          <span className="muted">On pace for {usd(data.month.projection)} ({pace.toFixed(0)}% of budget){b.hard_stop ? ' · AI stops at the budget' : ''}</span></div>
        <div className="meter" role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget used this month">
          <div style={{ width: `${pct}%`, background: tone }} />
          <i style={{ left: `${b.alert_pct}%` }} title={`warning at ${b.alert_pct}%`} />
        </div>
        {pct >= 100 ? <div className="small" style={{ color: '#b42318', marginTop: 6 }}>⚠ Budget reached{b.hard_stop ? ': AI calls are stopped until next month or until the budget is raised.' : '.'}</div>
          : pct >= b.alert_pct ? <div className="small" style={{ color: '#b45309', marginTop: 6 }}>⚠ Over {b.alert_pct}% of this month&apos;s budget.</div> : null}
      </>}
    </Card>
  );
}

/** Stacked bars per day, one colour per feature, with hover tooltips. */
function DailyChart({ rows, from, to, features }: { rows: any[]; from: string; to: string; features: any }) {
  const [hover, setHover] = useState<number | null>(null);
  const { days, max, present } = useMemo(() => {
    const byDay = new Map<string, Record<string, number>>();
    for (const r of rows) { const d = byDay.get(r.day) ?? {}; d[r.feature] = (d[r.feature] ?? 0) + r.cost; byDay.set(r.day, d); }
    const list: { day: string; parts: Record<string, number>; total: number }[] = [];
    for (let t = new Date(from + 'T00:00:00Z'); ymd(t) <= to; t = new Date(t.getTime() + 864e5)) {
      const parts = byDay.get(ymd(t)) ?? {};
      list.push({ day: ymd(t), parts, total: Object.values(parts).reduce((s, x) => s + x, 0) });
    }
    const present = ORDER.filter((f) => rows.some((r) => r.feature === f));
    return { days: list, max: Math.max(...list.map((d) => d.total), 0.0001), present };
  }, [rows, from, to]);
  const W = 960, H = 220, L = 52, B = 26, T = 8;
  const bw = (W - L) / days.length;
  const tick = niceMax(max);
  const y = (v: number) => H - B - (v / tick) * (H - B - T);
  const every = Math.ceil(days.length / 10);
  const h = hover != null ? days[hover] : null;
  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Daily AI spend by feature" onMouseLeave={() => setHover(null)}>
        {[0, 0.5, 1].map((f) => <g key={f}><line x1={L} x2={W} y1={y(tick * f)} y2={y(tick * f)} stroke="#eef0f3" />
          <text x={L - 6} y={y(tick * f) + 4} textAnchor="end" fontSize="11" fill="#7a8191">{usd(tick * f)}</text></g>)}
        {days.map((d, i) => {
          let acc = 0;
          const x = L + i * bw + Math.max(1, bw * 0.15), w = Math.max(2, bw * 0.7);
          const segs = present.filter((f) => d.parts[f]).map((f) => { const y0 = y(acc); acc += d.parts[f]; return { f, y1: y(acc), y0 }; });
          return <g key={d.day} onMouseEnter={() => setHover(i)}>
            <rect x={L + i * bw} y={T} width={bw} height={H - B - T} fill={hover === i ? '#f3f5f8' : 'transparent'} />
            {segs.map((s, k) => <rect key={s.f} x={x} y={s.y1} width={w} height={Math.max(0, s.y0 - s.y1 - (k < segs.length - 1 ? 2 : 0))} fill={COLOR[s.f] ?? COLOR.other} rx={k === segs.length - 1 ? Math.min(3, w / 2) : 0} />)}
            {i % every === 0 && <text x={L + i * bw + bw / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="#7a8191">{new Date(d.day + 'T00:00:00Z').toLocaleString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</text>}
          </g>;
        })}
        <line x1={L} x2={W} y1={H - B} y2={H - B} stroke="#d5d9e0" />
      </svg>
      {h && <div className="viz-tip" style={{ left: `${Math.min(80, ((L + (hover! + 0.5) * bw) / W) * 100)}%` }}>
        <b>{new Date(h.day + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}: {usd(h.total)}</b>
        {present.filter((f) => h.parts[f]).map((f) => <div key={f}><span className="dot" style={{ background: COLOR[f] }} />{features[f]?.label ?? f}: {usd(h.parts[f])}</div>)}
        {!h.total && <div className="muted">No AI calls</div>}
      </div>}
      <div className="legend">{present.map((f) => <span key={f}><span className="dot" style={{ background: COLOR[f] ?? COLOR.other }} />{features[f]?.label ?? f}</span>)}</div>
    </div>
  );
}
function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function FeatureTable({ rows, total, both }: { rows: any[]; total: number; both: (v: number) => string }) {
  return (
    <table className="t">
      <thead><tr><th>Feature</th><th className="r">Calls</th><th className="r">Tokens read / written</th><th className="r">Per call</th><th style={{ width: '24%' }}>Share of spend</th><th className="r">Spend</th></tr></thead>
      <tbody>{rows.map((f) => {
        const share = total ? (f.cost / total) * 100 : 0;
        return <tr key={f.feature}>
          <td><span className="dot" style={{ background: COLOR[f.feature] ?? COLOR.other }} /><b>{f.label}</b><div className="small muted">{f.what}{f.people ? ` · ${f.people} candidates` : ''}{f.failed ? ` · ${f.failed} failed` : ''}</div></td>
          <td className="r">{f.calls}</td>
          <td className="r small">{num(f.input)} / {num(f.output)}{f.searches ? <div className="muted">{f.searches} web searches</div> : null}</td>
          <td className="r small">{f.calls ? `$${(f.cost / f.calls).toFixed(4)}` : '—'}</td>
          <td><div className="sharebar"><div style={{ width: `${share}%`, background: COLOR[f.feature] ?? COLOR.other }} /></div><span className="small muted">{share.toFixed(share < 10 ? 1 : 0)}%</span></td>
          <td className="r" style={{ whiteSpace: 'nowrap' }}>{both(f.cost)}</td>
        </tr>;
      })}</tbody>
    </table>
  );
}

/** Horizontal bars with the value written at the end of each bar. */
function Bars({ rows, color, fmt }: { rows: { label: string; value: number; note?: string }[]; color: string; fmt: (v: number) => string }) {
  const max = Math.max(...rows.map((r) => r.value), 0.0001);
  return <div className="hbars">{rows.map((r) => <div key={r.label} className="hbar" title={r.note}>
    <div className="small">{r.label}</div>
    <div className="hbar-track"><div style={{ width: `${Math.max(1, (r.value / max) * 100)}%`, background: color }} /><span className="small">{fmt(r.value)}{r.note ? <span className="muted"> · {r.note}</span> : null}</span></div>
  </div>)}</div>;
}

function Prices({ data, isAdmin, onSaved }: { data: any; isAdmin: boolean; onSaved: () => void }) {
  const p = data.prices;
  const [v, setV] = useState<any>(null);
  const a = useAction();
  const f = v ?? { models: Object.fromEntries(Object.entries<any>(p.models).map(([k, m]) => [k, { input: m.input, output: m.output }])), web_search_per_1000: p.web_search_per_1000, usd_to_inr: p.usd_to_inr };
  return (
    <Card title="Prices used for the estimates" actions={isAdmin && (v ? <>
      <Button small onClick={() => setV(null)}>Cancel</Button>
      <Button small kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api('/ai-usage/prices', { method: 'PUT', body: f }); setV(null); onSaved(); })}>Save</Button></>
      : <><Button small onClick={() => setV(f)}>Edit prices</Button><Button small kind="ghost" onClick={() => a.run(async () => { await api('/ai-usage/prices', { method: 'PUT', body: { reset: true } }); onSaved(); })}>Reset to Anthropic list prices</Button></>)}>
      <Alert>{a.error}</Alert>
      <p className="small muted" style={{ marginTop: 0 }}>US dollars per million tokens, from Anthropic&apos;s published API prices (checked {p.as_of}). Haiku 5.5 charges more for prompts over 100,000 tokens; RAX&apos;s prompts stay well under that.
        New prices apply to calls from now on; past calls keep the cost worked out when they were made.</p>
      <table className="t"><thead><tr><th>Model</th><th className="r">Input $/M tokens</th><th className="r">Output $/M tokens</th></tr></thead>
        <tbody>{Object.keys(f.models).map((k) => <tr key={k}><td className="mono small">{k}</td>
          {(['input', 'output'] as const).map((side) => <td key={side} className="r">{v ? <input type="number" min={0} step="0.01" style={{ width: 90, textAlign: 'right' }} value={f.models[k][side]} onChange={(e) => setV({ ...f, models: { ...f.models, [k]: { ...f.models[k], [side]: e.target.value } } })} /> : `$${f.models[k][side]}`}</td>)}
        </tr>)}
          <tr><td>Web search (LinkedIn look-up)</td><td className="r" colSpan={2}>{v ? <input type="number" min={0} step="0.5" style={{ width: 90, textAlign: 'right' }} value={f.web_search_per_1000} onChange={(e) => setV({ ...f, web_search_per_1000: e.target.value })} /> : `$${f.web_search_per_1000}`} per 1,000 searches</td></tr>
          <tr><td>Rupees per dollar (for the ₹ figures)</td><td className="r" colSpan={2}>{v ? <input type="number" min={1} step="0.5" style={{ width: 90, textAlign: 'right' }} value={f.usd_to_inr} onChange={(e) => setV({ ...f, usd_to_inr: e.target.value })} /> : `₹${f.usd_to_inr}`}</td></tr>
        </tbody></table>
    </Card>
  );
}
