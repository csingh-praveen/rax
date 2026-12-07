/** Last server errors, kept in the database so they can be shown in the app (Docker logs are hard to reach). */
import { q } from '../db/index.js';

export async function recordError(source: string, err: unknown) {
  const e = err as any;
  const entry = { at: new Date().toISOString(), source, message: String(e?.message ?? e).slice(0, 500), code: e?.code ?? null, stack: String(e?.stack ?? '').split('\n').slice(1, 4).join(' | ').slice(0, 400) };
  try {
    await q(`INSERT INTO settings (key, value) VALUES ('recent_errors', $1::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = (SELECT coalesce(jsonb_agg(x), '[]') FROM (SELECT x FROM jsonb_array_elements($1::jsonb || settings.value) x LIMIT 50) t)`, [JSON.stringify([entry])]);
  } catch { /* the database itself may be the problem */ }
  console.error(`[${source}]`, e?.stack ?? e);
}

export async function recentErrors() {
  return ((await q(`SELECT value FROM settings WHERE key = 'recent_errors'`))[0]?.value ?? []) as any[];
}
