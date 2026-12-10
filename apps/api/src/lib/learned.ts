/**
 * What the built-in rules have learned from earlier AI and human decisions (trained by learn.ts, stored in settings
 * under 'learned'). Lookups here are synchronous and cheap so the rules can use them on every import and scan.
 * Nothing here calls AI.
 */
import { q } from '../db/index.js';

export interface Learned {
  trained_at?: string;
  enabled?: boolean;
  dedupe?: { weights: number[]; bias: number; hi: number; lo: number; examples: number; accuracy: number | null } | null;
  aliases?: [string, string, number][];
  junk?: { prior: number; tokens: Record<string, [number, number]>; totals: [number, number]; vocab: number; examples: [number, number]; accuracy: number | null } | null;
  roles?: Record<string, { skills: Record<string, number>; titles: Record<string, number>; people: number }>;
  roles_threshold?: number;
  employers?: string[];        // employer names (empKey) seen across many people's histories or read by AI
  titles?: string[];           // job titles seen across the database (lower case)
  search_titles?: Record<string, string[]>;  // a job-title key → titles AI suggested for it
}

let cache: Learned = {};
let loadedAt = 0;
export async function refreshLearned(force = false): Promise<Learned> {
  if (!force && Date.now() - loadedAt < 60_000) return cache;
  try {
    const v = (await q(`SELECT value FROM settings WHERE key = 'learned'`))[0]?.value;
    cache = v ?? {};
  } catch { cache = {}; }
  loadedAt = Date.now();
  employerSet = new Set(cache.employers ?? []);
  titleSet = new Set(cache.titles ?? []);
  aliasMap = new Map();
  for (const [a, b] of cache.aliases ?? []) { aliasMap.set(`${a}|${b}`, true); aliasMap.set(`${b}|${a}`, true); }
  return cache;
}
export const learnedNow = () => cache;
const on = () => cache.enabled !== false;

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));
/** Probability that two records are the same person, from the learned model (null when there is no model). */
export function pairProbability(x: number[]): number | null {
  const m = cache.dedupe;
  if (!on() || !m || m.weights.length !== x.length) return null;
  return sigmoid(m.bias + m.weights.reduce((s, w, i) => s + w * x[i], 0));
}
export function learnedPairVerdict(x: number[]) {
  const p = pairProbability(x);
  const m = cache.dedupe;
  if (p == null || !m) return null;
  if (p >= m.hi) return { verdict: 'same' as const, confidence: Math.min(0.9, p), reason: `Looks like ${m.examples} earlier decisions that were the same person (learned, ${Math.round(p * 100)}%).`, learned: true };
  if (p <= m.lo) return { verdict: 'different' as const, confidence: Math.min(0.9, 1 - p), reason: `Looks like earlier decisions that were different people (learned, ${Math.round((1 - p) * 100)}%).`, learned: true };
  return null;
}

let aliasMap = new Map<string, boolean>();
/** Two normalised employer names that earlier decisions showed are the same company. */
export const learnedAlias = (a: string, b: string) => on() && aliasMap.has(`${a}|${b}`);

const tokenize = (t: string) => (String(t ?? '').toLowerCase().slice(0, 5000).match(/[a-z][a-z+#.]{2,19}/g) ?? []);
export { tokenize as learnTokens };
/** Probability that a document is junk, from words in documents earlier judged junk or real (null when untrained). */
export function junkProbability(text: string): number | null {
  const m = cache.junk;
  if (!on() || !m) return null;
  const toks = [...new Set(tokenize(text))];
  if (toks.length < 5) return null;
  let lj = Math.log(m.prior), lr = Math.log(1 - m.prior);
  for (const t of toks) {
    const c = m.tokens[t];
    if (!c) continue;
    lj += Math.log((c[0] + 1) / (m.totals[0] + m.vocab));
    lr += Math.log((c[1] + 1) / (m.totals[1] + m.vocab));
  }
  const d = Math.max(-30, Math.min(30, lj - lr));
  return 1 / (1 + Math.exp(-d));
}

/** Roles suggested by what people placed by AI or by hand have in common (skills held, title words). */
export function learnedRoles(input: { titles: string[]; skills: { skill: string; months: number }[] }) {
  const roles = cache.roles;
  if (!on() || !roles) return [];
  const words = new Set(input.titles.join(' ').toLowerCase().match(/[a-z+#.]{2,}/g) ?? []);
  const out: { role: string; score: number; why: string[] }[] = [];
  for (const [role, r] of Object.entries(roles)) {
    let s = 0; const why: string[] = [];
    for (const k of input.skills) {
      const w = r.skills[k.skill.toLowerCase()];
      if (w) { s += w * Math.min(1, 0.4 + (k.months ?? 0) / 36); if (why.length < 4) why.push(k.skill); }
    }
    let tw = 0;
    for (const w of words) if (r.titles[w]) tw += r.titles[w];
    s += Math.min(tw, 3);
    if (why.length >= 2 && s >= (cache.roles_threshold ?? 4)) out.push({ role, score: s, why: [`learned from ${r.people} people placed under this role`, ...why] });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 2);
}

/** Employer name as a lookup key: lower case, no punctuation or legal suffixes. */
export const empKey = (s: string) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/\b(pvt|private|ltd|limited|inc|llp|llc|corp|corporation|co|plc|gmbh)\b\.?/g, ' ')
  .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
let employerSet = new Set<string>();
let titleSet = new Set<string>();
/** An employer name (normalised) that appears in many people's histories. */
export const knownEmployer = (name: string) => on() && !!name && employerSet.has(empKey(name));
export const knownTitle = (t: string) => on() && titleSet.has(String(t).toLowerCase().trim());

/** Job titles AI suggested earlier for a similar job title. */
export function learnedSearchTitles(title: string): string[] {
  if (!on() || !cache.search_titles) return [];
  const key = titleKey(title);
  return cache.search_titles[key] ?? [];
}
export const titleKey = (t: string) => String(t).toLowerCase().replace(/\b(senior|sr|junior|jr|lead|principal|staff|associate|i{1,3}|\d+)\b/g, '').replace(/[^a-z+#. ]/g, ' ').replace(/\s+/g, ' ').trim();

/** Keep a decision and its evidence for training. Never throws. */
export async function recordExample(kind: string, label: string | null, source: 'ai' | 'human', data: any) {
  try { await q(`INSERT INTO training_examples (kind, label, source, data) VALUES ($1, $2, $3, $4)`, [kind, label, source, JSON.stringify(data)]); } catch { /* best effort */ }
}
