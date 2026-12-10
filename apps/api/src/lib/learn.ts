/**
 * Teach the built-in rules from decisions already made: AI verdicts (from earlier credit-using runs) and people's own
 * decisions (merges, "not the same person", restoring or archiving profiles, roles set by hand). Each area trains
 * only when it has enough examples, keeps a held-out slice to measure itself, and reports how often the hand-written
 * rules already agree with AI. No AI is called here.
 */
import { q } from '../db/index.js';
import { loadProfiles, pairFacts, pairVector, ruleVerdict, normOrg, sameCompany, PAIR_FEATURES } from './dedupe.js';
import { refreshLearned, learnTokens, titleKey, empKey, type Learned } from './learned.js';
import { ruleCheck } from './quality.js';

const shuffle = <T,>(a: T[], seed = 7) => { const r = [...a]; let s = seed; for (let i = r.length - 1; i > 0; i--) { s = (s * 9301 + 49297) % 233280; const j = Math.floor((s / 233280) * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

// ---------------------------------------------------------------- duplicates: a small logistic model on the pair evidence
function fitLogistic(rows: { x: number[]; y: number; w: number }[], epochs = 600, lr = 0.6, l2 = 1e-3) {
  const d = rows[0].x.length;
  const w = new Array(d).fill(0); let b = 0;
  const W = rows.reduce((s, r) => s + r.w, 0);
  for (let e = 0; e < epochs; e++) {
    const gw = new Array(d).fill(0); let gb = 0;
    for (const r of rows) {
      const p = sigmoid(b + r.x.reduce((s, v, i) => s + v * w[i], 0));
      const g = (p - r.y) * r.w;
      for (let i = 0; i < d; i++) gw[i] += g * r.x[i];
      gb += g;
    }
    for (let i = 0; i < d; i++) w[i] -= lr * (gw[i] / W + l2 * w[i]);
    b -= lr * (gb / W);
  }
  return { w, b };
}
const predict = (m: { w: number[]; b: number }, x: number[]) => sigmoid(m.b + x.reduce((s, v, i) => s + v * m.w[i], 0));

async function trainDedupe() {
  const ex = await q(`SELECT label, source, data FROM training_examples WHERE kind = 'dedupe_pair' AND label IN ('same','different') ORDER BY id`);
  const byPair = new Map<string, { x: number[]; y: number; w: number; source: string }>();
  for (const e of ex) {
    const k = `${Math.min(e.data.a, e.data.b)}-${Math.max(e.data.a, e.data.b)}`;
    const prev = byPair.get(k);
    if (prev && prev.source === 'human' && e.source !== 'human') continue;   // a person's decision outranks AI
    if (!Array.isArray(e.data.x) || e.data.x.length !== PAIR_FEATURES.length) continue;
    byPair.set(k, { x: e.data.x, y: e.label === 'same' ? 1 : 0, w: e.source === 'human' ? 2 : Math.max(0.5, Number(e.data.confidence ?? 0.8)), source: e.source });
  }
  // open pairs AI judged before this learning existed: their evidence can still be read
  const aiOpen = await q(`SELECT a, b, ai_verdict, ai_confidence FROM dedupe_pairs WHERE verdict_by = 'ai' AND ai_verdict IN ('same','different')`);
  const need = aiOpen.filter((p) => !byPair.has(`${Math.min(p.a, p.b)}-${Math.max(p.a, p.b)}`));
  let agree = 0, compared = 0;
  for (let i = 0; i < need.length; i += 400) {
    const chunk = need.slice(i, i + 400);
    const P = await loadProfiles([...new Set(chunk.flatMap((p) => [p.a, p.b]))]);
    for (const p of chunk) {
      const A = P.get(p.a), B = P.get(p.b); if (!A || !B) continue;
      byPair.set(`${Math.min(p.a, p.b)}-${Math.max(p.a, p.b)}`, { x: pairVector(pairFacts(A, B)), y: p.ai_verdict === 'same' ? 1 : 0, w: Math.max(0.5, Number(p.ai_confidence ?? 0.8)), source: 'ai' });
    }
  }
  // how often the hand-written rules already agree with AI, where AI gave a verdict and the records still exist
  const sample = aiOpen.slice(0, 1500);
  if (sample.length) {
    const P = await loadProfiles([...new Set(sample.flatMap((p) => [p.a, p.b]))]);
    for (const p of sample) {
      const A = P.get(p.a), B = P.get(p.b); if (!A || !B) continue;
      const v = ruleVerdict(A, B, false);
      if (v.verdict === 'unsure') continue;
      compared++; if (v.verdict === p.ai_verdict) agree++;
    }
  }
  const rows = [...byPair.values()];
  const pos = rows.filter((r) => r.y === 1).length, neg = rows.length - pos;
  const stats = { examples: rows.length, same: pos, different: neg, from_people: rows.filter((r) => r.source === 'human').length, rules_agree_with_ai: compared ? agree / compared : null, rules_compared: compared };
  if (rows.length < 30 || pos < 8 || neg < 8) return { model: null, stats: { ...stats, status: `needs at least 30 decisions with 8 of each kind (has ${pos} same, ${neg} different)` } };
  const mixed = shuffle(rows);
  const cut = Math.max(5, Math.round(mixed.length * 0.2));
  const test = mixed.slice(0, cut), train = mixed.slice(cut);
  const m1 = fitLogistic(train);
  const accuracy = test.filter((r) => (predict(m1, r.x) >= 0.5 ? 1 : 0) === r.y).length / test.length;
  const m = fitLogistic(rows);
  // the model only decides where it was right at least 95% of the time on these decisions
  const scored = rows.map((r) => ({ p: predict(m, r.x), y: r.y }));
  let hi = 0.97, lo = 0.03;
  for (let t = 0.8; t <= 0.99; t += 0.01) { const s = scored.filter((r) => r.p >= t); if (s.length >= 5 && s.filter((r) => r.y === 1).length / s.length >= 0.95) { hi = +t.toFixed(2); break; } }
  for (let t = 0.2; t >= 0.01; t -= 0.01) { const s = scored.filter((r) => r.p <= t); if (s.length >= 5 && s.filter((r) => r.y === 0).length / s.length >= 0.95) { lo = +t.toFixed(2); break; } }
  const weights = PAIR_FEATURES.map((n, i) => ({ feature: n, weight: +m.w[i].toFixed(2) })).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  return { model: { weights: m.w, bias: m.b, hi, lo, examples: rows.length, accuracy }, stats: { ...stats, accuracy, held_out: test.length, hi, lo, top_evidence: weights.slice(0, 6), status: 'trained' } };
}

// ---------------------------------------------------------------- company names that are the same company
async function trainAliases() {
  const ex = await q(`SELECT source, data FROM training_examples WHERE kind = 'company_alias'`);
  const count = new Map<string, { a: string; b: string; ai: number; human: number }>();
  for (const e of ex) {
    const a = String(e.data.a ?? ''), b = String(e.data.b ?? '');
    if (!a || !b || a === b) continue;
    const [x, y] = a < b ? [a, b] : [b, a];
    const k = `${x}|${y}`;
    const c = count.get(k) ?? { a: x, b: y, ai: 0, human: 0 };
    if (e.source === 'ai') c.ai++; else c.human++;
    count.set(k, c);
  }
  // AI said so once, or the same pair turned up in two merges people made
  const aliases = [...count.values()].filter((c) => c.ai >= 1 || c.human >= 2).sort((p, r) => r.ai + r.human - (p.ai + p.human)).slice(0, 3000)
    .map((c) => [c.a, c.b, c.ai + c.human] as [string, string, number]);
  return { aliases, stats: { candidates: count.size, learned: aliases.length, examples: aliases.slice(0, 12).map(([a, b, n]) => ({ a, b, seen: n })) } };
}

// ---------------------------------------------------------------- junk: words of documents judged junk vs real
async function trainJunk() {
  const junk = await q(`SELECT p.id, p.resume_text, p.full_name, p.quality_source, p.quality_type, (SELECT string_agg(filename, ' ') FROM documents d WHERE d.person_id = p.id) AS files
    FROM persons p WHERE p.resume_text IS NOT NULL AND p.quality = 'junk' AND p.quality_source IN ('ai','manual') LIMIT 5000`);
  const real = await q(`SELECT p.id, p.resume_text, p.full_name, p.status, p.quality_source, (SELECT string_agg(filename, ' ') FROM documents d WHERE d.person_id = p.id) AS files
    FROM persons p WHERE p.resume_text IS NOT NULL AND ((p.quality IN ('real','verified') AND p.quality_source IN ('ai','manual')) OR p.status <> 'candidate') ORDER BY random() LIMIT 6000`);
  const stats: any = { junk_examples: junk.length, real_examples: real.length };
  // agreement: hand-written rules vs AI on the profiles AI judged
  const aiJudged = [...junk.filter((x) => x.quality_source === 'ai').map((x) => ({ ...x, y: 'junk' })), ...real.filter((x) => x.quality_source === 'ai').map((x) => ({ ...x, y: 'real' }))].slice(0, 1500);
  if (aiJudged.length) {
    let agree = 0, n = 0;
    for (const p of aiJudged as any[]) {
      const r = ruleCheck({ full_name: p.full_name, resume_text: p.resume_text }, { jobs: 0, skills: 0, docClasses: [], filenames: [p.files ?? ''] });
      if (r.verdict === 'suspect') continue;
      n++; if ((r.verdict === 'junk') === (p.y === 'junk')) agree++;
    }
    stats.rules_agree_with_ai = n ? agree / n : null; stats.rules_compared = n;
  }
  if (junk.length < 15 || real.length < 30) return { model: null, stats: { ...stats, status: `needs at least 15 junk and 30 real decisions (has ${junk.length} and ${real.length})` } };
  const docs = [...junk.map((p) => ({ t: new Set(learnTokens(`${p.files ?? ''}\n${p.resume_text}`)), y: 0 })), ...real.map((p) => ({ t: new Set(learnTokens(`${p.files ?? ''}\n${p.resume_text}`)), y: 1 }))];
  const fit = (rows: typeof docs) => {
    const df = new Map<string, [number, number]>();
    for (const d of rows) for (const t of d.t) { const c = df.get(t) ?? [0, 0]; c[d.y]++; df.set(t, c); }
    const keep = [...df].filter(([, c]) => c[0] + c[1] >= 3).sort((a, b) => b[1][0] + b[1][1] - (a[1][0] + a[1][1])).slice(0, 20000);
    const tokens = Object.fromEntries(keep);
    const nj = rows.filter((d) => d.y === 0).length, nr = rows.length - nj;
    // binary model: token presence per document; totals are the document counts per class
    return { prior: Math.min(0.5, Math.max(0.02, nj / rows.length)), tokens, totals: [nj, nr] as [number, number], vocab: 2 };
  };
  const probOf = (m: ReturnType<typeof fit>, t: Set<string>) => {
    let lj = Math.log(m.prior), lr = Math.log(1 - m.prior);
    for (const tok of t) { const c = m.tokens[tok]; if (!c) continue; lj += Math.log((c[0] + 1) / (m.totals[0] + m.vocab)); lr += Math.log((c[1] + 1) / (m.totals[1] + m.vocab)); }
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, lj - lr))));
  };
  const mixed = shuffle(docs);
  const cut = Math.max(5, Math.round(mixed.length * 0.2));
  const m1 = fit(mixed.slice(cut));
  const test = mixed.slice(0, cut);
  const sure = test.map((d) => ({ p: probOf(m1, d.t), y: d.y })).filter((r) => r.p >= 0.97 || r.p <= 0.03);
  const accuracy = sure.length ? sure.filter((r) => (r.p >= 0.97 ? 0 : 1) === r.y).length / sure.length : null;
  const m = fit(docs);
  const telling = Object.entries(m.tokens).filter(([, c]) => c[0] >= 5).map(([t, c]) => ({ word: t, ratio: ((c[0] + 1) / (m.totals[0] + 2)) / ((c[1] + 1) / (m.totals[1] + 2)) }))
    .sort((a, b) => b.ratio - a.ratio).slice(0, 15).map((x) => x.word);
  return { model: { ...m, examples: [junk.length, real.length] as [number, number], accuracy }, stats: { ...stats, accuracy_when_sure: accuracy, sure_share: test.length ? sure.length / test.length : null, junk_words: telling, status: 'trained' } };
}

// ---------------------------------------------------------------- roles: what people under each role have in common
async function trainRoles() {
  const labelled = await q(`SELECT p.id, p.tech_roles, p.roles_source, coalesce(p.current_designation, '') || ' ' || coalesce((SELECT string_agg(title, ' ') FROM employment_entries e WHERE e.person_id = p.id), '') AS titles,
      (SELECT array_agg(lower(skill)) FROM person_skills s WHERE s.person_id = p.id AND coalesce(s.months, 0) > 0) AS skills
    FROM persons p WHERE p.roles_source IN ('ai','manual') AND p.tech_roles <> '{}' LIMIT 20000`);
  const background = await q(`SELECT (SELECT array_agg(lower(skill)) FROM person_skills s WHERE s.person_id = p.id AND coalesce(s.months, 0) > 0) AS skills,
      coalesce(p.current_designation, '') AS titles FROM persons p WHERE p.archived_at IS NULL ORDER BY random() LIMIT 8000`);
  const stats: any = { people: labelled.length, by_hand: labelled.filter((p) => p.roles_source === 'manual').length, by_ai: labelled.filter((p) => p.roles_source === 'ai').length };
  if (labelled.length < 10) return { roles: null, stats: { ...stats, status: `needs at least 10 people placed under roles by AI or by hand (has ${labelled.length})` } };
  const words = (t: string) => [...new Set(String(t ?? '').toLowerCase().match(/[a-z+#.]{2,}/g) ?? [])].filter((w) => !/^(and|the|of|in|for|at|to|with|senior|sr|junior|jr|lead|ii|iii|team)$/.test(w));
  const bgSkill = new Map<string, number>(), bgWord = new Map<string, number>();
  for (const b of background) { for (const s of new Set(b.skills ?? [])) bgSkill.set(s as string, (bgSkill.get(s as string) ?? 0) + 1); for (const w of words(b.titles)) bgWord.set(w, (bgWord.get(w) ?? 0) + 1); }
  const nBg = Math.max(1, background.length);
  const byRole = new Map<string, any[]>();
  for (const p of labelled) for (const r of p.tech_roles) byRole.set(r, [...(byRole.get(r) ?? []), p]);
  const roles: NonNullable<Learned['roles']> = {};
  for (const [role, people] of byRole) {
    if (people.length < 3) continue;
    const n = people.length;
    const sc = new Map<string, number>(), wc = new Map<string, number>();
    for (const p of people) { for (const s of new Set<string>(p.skills ?? [])) sc.set(s, (sc.get(s) ?? 0) + 1); for (const w of words(p.titles)) wc.set(w, (wc.get(w) ?? 0) + 1); }
    const lift = (c: number, bg: number) => ((c + 1) / (n + 2)) / (((bg ?? 0) + 1) / (nBg + 2));
    const skills = Object.fromEntries([...sc].filter(([s, c]) => c >= 2 && c / n >= 0.25).map(([s, c]) => [s, Math.min(3, Math.log(lift(c, bgSkill.get(s) ?? 0)))] as [string, number]).filter(([, w]) => w >= 1).sort((a, b) => b[1] - a[1]).slice(0, 25));
    const titles = Object.fromEntries([...wc].filter(([w, c]) => c >= 2 && c / n >= 0.25).map(([w, c]) => [w, Math.min(2, Math.log(lift(c, bgWord.get(w) ?? 0)))] as [string, number]).filter(([, x]) => x >= 1).sort((a, b) => b[1] - a[1]).slice(0, 10));
    if (Object.keys(skills).length >= 2) roles[role] = { skills, titles, people: n };
  }
  // pick the bar where the learned roles are right at least 80% of the time on these people
  const scoreFor = (p: any, r: { skills: Record<string, number>; titles: Record<string, number> }) => {
    let s = 0, hits = 0;
    for (const k of p.skills ?? []) if (r.skills[k]) { s += r.skills[k] * 0.8; hits++; }
    let tw = 0; for (const w of words(p.titles)) if (r.titles[w]) tw += r.titles[w];
    return hits >= 2 ? s + Math.min(tw, 3) : 0;
  };
  let threshold = 4, best: any = null;
  for (const t of [2, 3, 4, 5, 6, 8]) {
    let right = 0, made = 0;
    for (const p of labelled) {
      const top = Object.entries(roles).map(([role, r]) => ({ role, s: scoreFor(p, r) })).filter((x) => x.s >= t).sort((a, b) => b.s - a.s)[0];
      if (!top) continue; made++; if (p.tech_roles.includes(top.role)) right++;
    }
    const precision = made ? right / made : 0;
    if (precision >= 0.8 && (!best || made > best.made)) { best = { t, made, precision }; threshold = t; }
  }
  return { roles, threshold, stats: { ...stats, roles_learned: Object.keys(roles).length, precision: best?.precision ?? null, coverage: best ? best.made / labelled.length : null, threshold,
    sample: Object.entries(roles).slice(0, 8).map(([role, r]) => ({ role, people: r.people, skills: Object.keys(r.skills).slice(0, 6) })), status: Object.keys(roles).length ? 'trained' : 'not enough people per role (3+ needed)' } };
}

// ---------------------------------------------------------------- employers and titles known from the whole database (and AI reads)
const LOOKS_LIKE_TITLE = /\b(engineer|developer|consultant|manager|analyst|architect|lead|specialist|administrator|designer|intern|scientist|director|tester|programmer|associate|executive|trainee|officer)\b/i;
const LOOKS_LIKE_ORG = /\b(ltd|limited|pvt|private|inc|llp|llc|corp|technologies|solutions|services|systems|consulting|software|labs|infotech|bank)\b/i;
async function trainVocabulary() {
  const emps = await q(`SELECT employer, count(DISTINCT person_id)::int AS n FROM employment_entries WHERE employer IS NOT NULL AND length(employer) BETWEEN 2 AND 80 GROUP BY employer HAVING count(DISTINCT person_id) >= 3 ORDER BY n DESC LIMIT 8000`);
  const titles = await q(`SELECT lower(title) AS title, count(DISTINCT person_id)::int AS n FROM employment_entries WHERE title IS NOT NULL AND length(title) BETWEEN 3 AND 70 GROUP BY 1 HAVING count(DISTINCT person_id) >= 3 ORDER BY n DESC LIMIT 8000`);
  const parses = await q(`SELECT data FROM training_examples WHERE kind = 'resume_parse' ORDER BY id DESC LIMIT 5000`);
  const E = new Set<string>(), T = new Set<string>();
  for (const e of emps) if (!LOOKS_LIKE_TITLE.test(e.employer) || LOOKS_LIKE_ORG.test(e.employer)) E.add(empKey(e.employer));
  for (const t of titles) if (!LOOKS_LIKE_ORG.test(t.title)) T.add(t.title.trim());
  // what AI read from resumes, and how often the rules read the same employers
  let same = 0, total = 0;
  for (const p of parses) {
    for (const j of p.data.ai ?? []) { if (j.employer && !LOOKS_LIKE_TITLE.test(j.employer)) E.add(empKey(j.employer)); if (j.title && !LOOKS_LIKE_ORG.test(j.title)) T.add(String(j.title).toLowerCase().trim()); }
    const ruleKeys = new Set((p.data.rules ?? []).map((j: any) => empKey(j.employer ?? '')).filter(Boolean));
    for (const j of p.data.ai ?? []) { if (!j.employer) continue; total++; if (ruleKeys.has(empKey(j.employer)) || [...ruleKeys].some((k: any) => sameCompany(normOrg(k), normOrg(j.employer)))) same++; }
  }
  E.delete(''); T.delete('');
  return { employers: [...E], titles: [...T], stats: { employers: E.size, titles: T.size, ai_reads: parses.length, rules_found_ai_employers: total ? same / total : null } };
}

// ---------------------------------------------------------------- search titles AI suggested
async function trainSearch() {
  const ex = await q(`SELECT data FROM training_examples WHERE kind = 'search_titles' ORDER BY id`);
  const out: Record<string, string[]> = {};
  for (const e of ex) { const k = titleKey(e.data.title ?? ''); if (k) out[k] = (e.data.titles ?? []).slice(0, 5); }
  return { search_titles: out, stats: { titles: Object.keys(out).length } };
}

/** Train everything and store it. Fast enough to run after every AI review and once a day. */
export async function learnAll() {
  const started = Date.now();
  const prev = (await q(`SELECT value FROM settings WHERE key = 'learned'`))[0]?.value ?? {};
  const [d, a, j, r, v, s] = [await trainDedupe(), await trainAliases(), await trainJunk(), await trainRoles(), await trainVocabulary(), await trainSearch()];
  const learned: Learned & { report: any } = {
    trained_at: new Date().toISOString(), enabled: prev.enabled !== false,
    dedupe: d.model, aliases: a.aliases, junk: j.model, roles: r.roles ?? undefined, roles_threshold: r.threshold, employers: v.employers, titles: v.titles, search_titles: s.search_titles,
    report: { dedupe: d.stats, aliases: a.stats, junk: j.stats, roles: r.stats, vocabulary: v.stats, search: s.stats, took_ms: Date.now() - started },
  };
  await q(`INSERT INTO settings (key, value) VALUES ('learned', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(learned)]);
  await refreshLearned(true);
  return learned.report;
}

export async function learningReport() {
  const v = (await q(`SELECT value FROM settings WHERE key = 'learned'`))[0]?.value ?? null;
  const counts = await q(`SELECT kind, source, count(*)::int AS n FROM training_examples GROUP BY 1, 2 ORDER BY 1, 2`);
  const pending = await q(`SELECT
      (SELECT count(*)::int FROM dedupe_pairs WHERE verdict_by = 'ai') AS ai_pairs,
      (SELECT count(*)::int FROM persons WHERE quality_source = 'ai') AS ai_quality, (SELECT count(*)::int FROM persons WHERE quality_source = 'manual') AS manual_quality,
      (SELECT count(*)::int FROM persons WHERE roles_source = 'ai') AS ai_roles, (SELECT count(*)::int FROM persons WHERE roles_source = 'manual') AS manual_roles,
      (SELECT count(*)::int FROM persons WHERE parse_source = 'ai') AS ai_parsed`);
  return { trained_at: v?.trained_at ?? null, enabled: v ? v.enabled !== false : true, report: v?.report ?? null, examples: counts, decisions: pending[0] };
}
export async function setLearningEnabled(on: boolean) {
  const v = (await q(`SELECT value FROM settings WHERE key = 'learned'`))[0]?.value ?? {};
  await q(`INSERT INTO settings (key, value) VALUES ('learned', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify({ ...v, enabled: on })]);
  await refreshLearned(true);
  return { enabled: on };
}
