import { config } from '../config.js';

export const llmEnabled = () => !!config.llm.anthropicKey;

/** Call the Anthropic Messages API and parse a JSON object from the reply. */
export async function llmJson(prompt: string, maxTokens = 4000): Promise<unknown> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': config.llm.anthropicKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: config.llm.model,
      max_tokens: maxTokens,
      system: 'You are a precise data-extraction service. Reply with a single JSON object and nothing else. Never invent facts that are not in the input.',
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data: any = await res.json();
  const text: string = data.content?.map((c: any) => c.text ?? '').join('') ?? '';
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('LLM returned no JSON');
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
