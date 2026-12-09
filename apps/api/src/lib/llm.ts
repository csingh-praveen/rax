import { config } from '../config.js';
import { recordUsage, checkBudget, type CallMeta } from './aiUsage.js';

export const llmEnabled = () => !!config.llm.anthropicKey;

/** Call the Anthropic Messages API and parse a JSON object from the reply. Every call is logged with its feature and cost. */
export async function llmJson(prompt: string, maxTokens = 4000, meta: CallMeta = { feature: 'other' }): Promise<unknown> {
  await checkBudget();
  const model = config.llm.model;
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': config.llm.anthropicKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model, max_tokens: maxTokens,
        system: 'You are a precise data-extraction service. Reply with a single JSON object and nothing else. Never invent facts that are not in the input.',
        messages: [{ role: 'user', content: prompt }],
      }),
    });
  } catch (e: any) { await recordUsage(meta, model, null, false, e.message, Date.now() - t0); throw e; }
  if (!res.ok) { const t = (await res.text()).slice(0, 200); await recordUsage(meta, model, null, false, `${res.status}: ${t}`, Date.now() - t0); throw new Error(`LLM ${res.status}: ${t}`); }
  const data: any = await res.json();
  const text: string = data.content?.map((c: any) => c.text ?? '').join('') ?? '';
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  const ok = start >= 0 && end > start;
  await recordUsage(meta, data.model ?? model, data.usage, ok, ok ? null : 'no JSON in the reply', Date.now() - t0);
  if (!ok) throw new Error('LLM returned no JSON');
  return JSON.parse(text.slice(start, end + 1));
}

/**
 * AI while importing (reading each resume, checking duplicates and junk afterwards) costs credits on every file.
 * It is off unless switched on in Settings; the built-in rules do this work for free.
 */
let importCache: { at: number; on: boolean } | null = null;
export async function aiOnImport(): Promise<boolean> {
  if (!llmEnabled()) return false;
  if (importCache && Date.now() - importCache.at < 30_000) return importCache.on;
  const { q } = await import('../db/index.js');
  const row = (await q(`SELECT value FROM settings WHERE key = 'ai'`))[0]?.value ?? {};
  importCache = { at: Date.now(), on: row.on_import === true };
  return importCache.on;
}
export function clearAiCache() { importCache = null; }
