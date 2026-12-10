/** Long-running admin tasks (dedupe scan, AI review, reclassify) run in the background worker; status is kept in settings. */
import { q, one } from '../db/index.js';
import { enqueue, registerHandler, runDueJobs } from './jobs.js';
import { config } from '../config.js';
import { withAiContext } from './aiUsage.js';

type TaskFn = (args: any, progress: (p: any) => Promise<void>) => Promise<unknown>;
const tasks = new Map<string, TaskFn>();
export function defineTask(name: string, fn: TaskFn) { tasks.set(name, fn); }

const key = (name: string) => `task:${name}`;
async function setStatus(name: string, v: any) {
  await q(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2`, [key(name), JSON.stringify(v)]);
}
export async function taskStatus(name: string) {
  return (await one('SELECT value FROM settings WHERE key = $1', [key(name)]))?.value ?? { status: 'idle' };
}

/** Queue a task unless the same one is already queued or running. */
export async function startTask(name: string, args: any = {}) {
  const s = await taskStatus(name);
  if ((s.status === 'queued' || s.status === 'running') && Date.now() - new Date(s.at).getTime() < 6 * 3600e3) return s;
  const next = { status: 'queued', at: new Date().toISOString(), args };
  await setStatus(name, next);
  await enqueue('task', { name, args }, new Date(), `task:${name}:${Date.now()}`);
  // start now instead of waiting for the next worker tick
  if (config.workerEnabled) setTimeout(() => runDueJobs().catch(() => undefined), 50);
  return next;
}

/** Run inline (tests, small databases). */
export async function runTaskNow(name: string, args: any = {}) {
  const fn = tasks.get(name);
  if (!fn) throw new Error(`unknown task ${name}`);
  const started = new Date().toISOString();
  await setStatus(name, { status: 'running', at: started, args });
  try {
    const result = await withAiContext({ source: args?.importJobId ? 'import' : 'task', task: name, import_job_id: args?.importJobId, user_id: args?.userId },
      () => fn(args, (p) => setStatus(name, { status: 'running', at: started, args, progress: p })));
    await setStatus(name, { status: 'done', at: started, finished: new Date().toISOString(), result });
    // AI just judged a batch, or many records were merged: the built-in rules learn from it
    if (['dedupe_ai', 'quality_ai', 'roles_ai', 'dedupe_merge_safe', 'quality_archive_junk'].includes(name) && Date.now() - lastLearnKick > 3 * 60_000) {
      lastLearnKick = Date.now(); void startTask('learn_rules', {}).catch(() => undefined);
    }
    return result;
  } catch (e: any) {
    await setStatus(name, { status: 'failed', at: started, finished: new Date().toISOString(), error: e.message });
    throw e;
  }
}

let lastLearnKick = 0;
registerHandler('task', async ({ name, args }) => { await runTaskNow(name, args).catch(() => undefined); });
