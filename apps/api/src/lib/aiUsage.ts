/**
 * Every Anthropic call the app makes is logged here: which feature asked, who or what started it (an import, a
 * background task, a person pressing a button), tokens, web searches and the estimated cost from an editable price
 * list. The AI usage page reads from this, and an optional monthly budget can stop further calls once reached.
 * Costs are estimates: the Claude Console's billing page has the exact amounts.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { q, one } from '../db/index.js';

export const FEATURES: Record<string, { label: string; what: string }> = {
  resume_parsing: { label: 'Reading resumes on import', what: 'AI reads each imported resume (only when "Use AI while importing" is on)' },
  dedupe_review: { label: 'Duplicate check', what: 'AI second opinion on look-alike pairs the rules left unsure' },
  dedupe_merge_jobs: { label: 'Merging job histories', what: 'AI groups the same job written differently when merging duplicates' },
  quality_review: { label: 'Junk check', what: 'AI second opinion on doubtful profiles: real candidate or junk' },
  roles_placement: { label: 'Role placement', what: 'AI places people the rules could not put under a technical role' },
  profile_writer: { label: 'Headline & About', what: 'AI writes a candidate\'s LinkedIn-style headline and About' },
  search_strings: { label: 'LinkedIn search strings', what: 'AI improves job titles, spellings and exclusions for a JD' },
  resume_polish: { label: 'Resume polish on export', what: 'AI rephrases an exported client resume (checked: no new skills)' },
  linkedin_lookup: { label: 'LinkedIn look-up', what: 'AI with web search finds a candidate\'s LinkedIn profile' },
  resume_reread: { label: 'Re-reading a resume', what: 'AI reads one candidate\'s stored resume again, on request' },
  jd_parsing: { label: 'Reading a JD', what: 'AI reads a job description for skills, experience, location and timings, on request' },
  other: { label: 'Other', what: 'Anything not tagged with a feature' },
};

export interface Prices { models: Record<string, { input: number; output: number; cache_read?: number; cache_write?: number; long_at?: number; long_input?: number; long_output?: number }>; web_search_per_1000: number; usd_to_inr: number; as_of: string }
/** USD per million tokens, from Anthropic's pricing page (Dec 2026); editable on the AI usage page. */
export const DEFAULT_PRICES: Prices = {
  models: {
    'claude-sonnet-5-5': { input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5, long_at: 100000, long_input: 0.5, long_output: 2.5, cache_read: 0.01, cache_write: 0.125 },
    'claude-opus-5-5': { input: 4, output: 20, cache_read: 0.4, cache_write: 5 },
    'claude-sonnet-5': { input: 2, output: 10, cache_read: 0.2, cache_write: 2.5 },
  },
  web_search_per_1000: 10,
  usd_to_inr: 88,
  as_of: '2026-12-10',
};
export async function getPrices(): Promise<Prices> {
  const v = (await q(`SELECT value FROM settings WHERE key = 'ai_prices'`))[0]?.value;
  return v ? { ...DEFAULT_PRICES, ...v, models: { ...DEFAULT_PRICES.models, ...(v.models ?? {}) } } : DEFAULT_PRICES;
}
export async function savePrices(p: Partial<Prices>) {
  const next = { ...(await getPrices()), ...p };
  await q(`INSERT INTO settings (key, value) VALUES ('ai_prices', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(next)]);
  return next;
}

export function costOf(model: string, u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }, searches: number, prices: Prices) {
  const m = prices.models[model] ?? Object.entries(prices.models).find(([k]) => model.startsWith(k.replace(/-\d+$/, '')))?.[1] ?? prices.models['claude-sonnet-5-5'];
  const inTok = u.input_tokens ?? 0, outTok = u.output_tokens ?? 0, cr = u.cache_read_input_tokens ?? 0, cw = u.cache_creation_input_tokens ?? 0;
  const long = m.long_at && inTok + cr + cw > m.long_at;
  const pin = long ? m.long_input ?? m.input : m.input, pout = long ? m.long_output ?? m.output : m.output;
  return (inTok * pin + outTok * pout + cr * (m.cache_read ?? pin * 0.1) + cw * (m.cache_write ?? pin * 1.25)) / 1e6 + searches * prices.web_search_per_1000 / 1000;
}

// ---------------------------------------------------------------- who started the call
export interface AiContext { source?: 'import' | 'task' | 'manual'; task?: string; user_id?: number; import_job_id?: number; person_id?: number; requirement_id?: number }
export const aiContext = new AsyncLocalStorage<AiContext>();
export const withAiContext = <T>(ctx: AiContext, fn: () => Promise<T>) => aiContext.run({ ...(aiContext.getStore() ?? {}), ...ctx }, fn);

export interface CallMeta { feature: string; person_id?: number; requirement_id?: number }

export async function recordUsage(meta: CallMeta, model: string, usage: any, ok: boolean, error: string | null, ms: number) {
  try {
    const ctx = aiContext.getStore() ?? {};
    const searches = Number(usage?.server_tool_use?.web_search_requests ?? 0);
    const prices = await getPrices();
    const cost = usage ? costOf(model, usage, searches, prices) : 0;
    await q(`INSERT INTO ai_usage (feature, model, source, task, user_id, import_job_id, person_id, requirement_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, cost_usd, ok, error, duration_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [FEATURES[meta.feature] ? meta.feature : 'other', model, ctx.source ?? 'manual', ctx.task ?? null, ctx.user_id ?? null, ctx.import_job_id ?? null,
      meta.person_id ?? ctx.person_id ?? null, meta.requirement_id ?? ctx.requirement_id ?? null,
      usage?.input_tokens ?? 0, usage?.output_tokens ?? 0, usage?.cache_read_input_tokens ?? 0, usage?.cache_creation_input_tokens ?? 0, searches, cost, ok, error?.slice(0, 300) ?? null, ms]);
  } catch { /* logging must never break the feature */ }
}

// ---------------------------------------------------------------- budget
export async function getBudget(): Promise<{ monthly_usd: number | null; hard_stop: boolean; alert_pct: number }> {
  const v = (await q(`SELECT value FROM settings WHERE key = 'ai_budget'`))[0]?.value ?? {};
  return { monthly_usd: v.monthly_usd ? Number(v.monthly_usd) : null, hard_stop: v.hard_stop === true, alert_pct: Number(v.alert_pct ?? 80) };
}
export async function saveBudget(b: any) {
  const v = { monthly_usd: b.monthly_usd ? Math.max(0, Number(b.monthly_usd)) : null, hard_stop: b.hard_stop === true, alert_pct: Math.min(100, Math.max(1, Number(b.alert_pct ?? 80))) };
  await q(`INSERT INTO settings (key, value) VALUES ('ai_budget', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(v)]);
  budgetCache = null;
  return v;
}
let budgetCache: { at: number; blocked: boolean } | null = null;
export class BudgetError extends Error {}
/** Throws when a monthly budget with "stop at the budget" is set and this month's spend has reached it. */
export async function checkBudget() {
  if (budgetCache && Date.now() - budgetCache.at < 15_000) { if (budgetCache.blocked) throw new BudgetError('The monthly AI budget is used up (AI usage page). Raise it or switch off "stop at the budget" to continue.'); return; }
  const b = await getBudget();
  let blocked = false;
  if (b.monthly_usd && b.hard_stop) blocked = (await monthSpend()) >= b.monthly_usd;
  budgetCache = { at: Date.now(), blocked };
  if (blocked) throw new BudgetError('The monthly AI budget is used up (AI usage page). Raise it or switch off "stop at the budget" to continue.');
}
export async function monthSpend() {
  return Number((await one(`SELECT coalesce(sum(cost_usd), 0) AS s FROM ai_usage WHERE created_at >= date_trunc('month', now())`))!.s);
}

// ---------------------------------------------------------------- analytics
export async function usageReport(opts: { from?: string; to?: string } = {}) {
  const to = opts.to ? new Date(opts.to + 'T23:59:59') : new Date();
  const from = opts.from ? new Date(opts.from + 'T00:00:00') : new Date(to.getTime() - 29 * 864e5);
  const range = [from, to];
  const W = 'u.created_at BETWEEN $1 AND $2';
  const [totals, byFeature, byDay, bySource, byModel, byTask, recent, months, topPeople] = await Promise.all([
    one(`SELECT count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failed, coalesce(sum(cost_usd),0)::float AS cost, coalesce(sum(input_tokens),0)::bigint AS input,
        coalesce(sum(output_tokens),0)::bigint AS output, coalesce(sum(web_searches),0)::int AS searches FROM ai_usage u WHERE ${W}`, range),
    q(`SELECT feature, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failed, sum(cost_usd)::float AS cost, sum(input_tokens)::bigint AS input, sum(output_tokens)::bigint AS output,
        sum(web_searches)::int AS searches, count(DISTINCT person_id)::int AS people, max(created_at) AS last FROM ai_usage u WHERE ${W} GROUP BY feature ORDER BY cost DESC`, range),
    q(`SELECT to_char(date_trunc('day', u.created_at), 'YYYY-MM-DD') AS day, feature, sum(cost_usd)::float AS cost, count(*)::int AS calls FROM ai_usage u WHERE ${W} GROUP BY 1, 2 ORDER BY 1`, range),
    q(`SELECT source, count(*)::int AS calls, sum(cost_usd)::float AS cost FROM ai_usage u WHERE ${W} GROUP BY source ORDER BY cost DESC`, range),
    q(`SELECT model, count(*)::int AS calls, sum(cost_usd)::float AS cost, sum(input_tokens)::bigint AS input, sum(output_tokens)::bigint AS output FROM ai_usage u WHERE ${W} GROUP BY model ORDER BY cost DESC`, range),
    q(`SELECT coalesce(u.task, CASE WHEN u.import_job_id IS NOT NULL THEN 'import #' || u.import_job_id END, 'button / page') AS started_by, count(*)::int AS calls, sum(cost_usd)::float AS cost
        FROM ai_usage u WHERE ${W} GROUP BY 1 ORDER BY cost DESC LIMIT 12`, range),
    q(`SELECT u.id, u.created_at, u.feature, u.model, u.source, u.task, u.input_tokens, u.output_tokens, u.web_searches, u.cost_usd::float AS cost, u.ok, u.error, u.duration_ms,
        u.person_id, p.full_name AS person, u.requirement_id, r.title AS requirement, us.name AS user_name, u.import_job_id
        FROM ai_usage u LEFT JOIN persons p ON p.id = u.person_id LEFT JOIN requirements r ON r.id = u.requirement_id LEFT JOIN users us ON us.id = u.user_id
        WHERE ${W} ORDER BY u.created_at DESC LIMIT 100`, range),
    q(`SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month, sum(cost_usd)::float AS cost, count(*)::int AS calls FROM ai_usage
        WHERE created_at >= date_trunc('month', now()) - interval '11 months' GROUP BY 1 ORDER BY 1`),
    q(`SELECT u.person_id, p.full_name, count(*)::int AS calls, sum(cost_usd)::float AS cost FROM ai_usage u JOIN persons p ON p.id = u.person_id WHERE ${W} GROUP BY 1, 2 ORDER BY cost DESC LIMIT 10`, range),
  ]);
  const mtd = await monthSpend();
  const lastMonth = Number((await one(`SELECT coalesce(sum(cost_usd),0) AS s FROM ai_usage WHERE created_at >= date_trunc('month', now()) - interval '1 month' AND created_at < date_trunc('month', now())`))!.s);
  const now = new Date();
  const daysIn = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const projection = now.getDate() ? (mtd / now.getDate()) * daysIn : mtd;
  return {
    from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10),
    totals: { ...totals, input: Number(totals!.input), output: Number(totals!.output) },
    month: { to_date: mtd, last_month: lastMonth, projection },
    by_feature: byFeature.map((f) => ({ ...f, input: Number(f.input), output: Number(f.output), label: FEATURES[f.feature]?.label ?? f.feature, what: FEATURES[f.feature]?.what ?? '' })),
    by_day: byDay, by_source: bySource, by_model: byModel.map((m) => ({ ...m, input: Number(m.input), output: Number(m.output) })), by_trigger: byTask, months, top_people: topPeople,
    recent: recent.map((r) => ({ ...r, label: FEATURES[r.feature]?.label ?? r.feature })),
    features: FEATURES, prices: await getPrices(), budget: await getBudget(),
  };
}

export async function usageCsv(opts: { from?: string; to?: string }) {
  const to = opts.to ? new Date(opts.to + 'T23:59:59') : new Date();
  const from = opts.from ? new Date(opts.from + 'T00:00:00') : new Date(to.getTime() - 29 * 864e5);
  const rows = await q(`SELECT u.created_at, u.feature, u.model, u.source, u.task, u.input_tokens, u.output_tokens, u.web_searches, u.cost_usd, u.ok, u.error, p.full_name AS person, r.title AS requirement, us.name AS user_name
    FROM ai_usage u LEFT JOIN persons p ON p.id = u.person_id LEFT JOIN requirements r ON r.id = u.requirement_id LEFT JOIN users us ON us.id = u.user_id
    WHERE u.created_at BETWEEN $1 AND $2 ORDER BY u.id`, [from, to]);
  const esc = (v: any) => { const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['time', 'feature', 'model', 'started_by', 'task', 'input_tokens', 'output_tokens', 'web_searches', 'cost_usd', 'ok', 'error', 'candidate', 'requirement', 'user'];
  return [head.join(','), ...rows.map((r) => [r.created_at, FEATURES[r.feature]?.label ?? r.feature, r.model, r.source, r.task, r.input_tokens, r.output_tokens, r.web_searches, Number(r.cost_usd).toFixed(6), r.ok, r.error, r.person, r.requirement, r.user_name].map(esc).join(','))].join('\n');
}
