import { q, pool } from '../db/index.js';

type Handler = (payload: any) => Promise<void>;
const handlers = new Map<string, Handler>();
const daily: { name: string; fn: (today: Date) => Promise<unknown> }[] = [];

export function registerHandler(type: string, fn: Handler) { handlers.set(type, fn); }
export function registerDaily(name: string, fn: (today: Date) => Promise<unknown>) { daily.push({ name, fn }); }

/** Queue a job. A dedupe key makes the call idempotent (e.g. one reminder per interview per slot). */
export async function enqueue(type: string, payload: unknown, runAt: Date = new Date(), dedupeKey?: string) {
  const rows = await q(
    `INSERT INTO jobs (type, payload, run_at, dedupe_key) VALUES ($1,$2,$3,$4)
     ON CONFLICT (dedupe_key) DO UPDATE SET run_at = EXCLUDED.run_at, payload = EXCLUDED.payload,
       status = CASE WHEN jobs.status = 'cancelled' THEN 'pending' ELSE jobs.status END
     RETURNING *`,
    [type, JSON.stringify(payload), runAt, dedupeKey ?? null],
  );
  return rows[0];
}

export async function cancelJobs(prefix: string) {
  await q(`UPDATE jobs SET status = 'cancelled' WHERE status = 'pending' AND dedupe_key LIKE $1`, [`${prefix}%`]);
}

/** Run every due job once. Returns the number processed. */
export async function runDueJobs(now = new Date(), limit = 50): Promise<number> {
  const client = await pool.connect();
  let jobs: any[] = [];
  try {
    await client.query('BEGIN');
    jobs = (await client.query(
      `SELECT * FROM jobs WHERE status = 'pending' AND run_at <= $1 ORDER BY run_at LIMIT $2 FOR UPDATE SKIP LOCKED`, [now, limit],
    )).rows;
    if (jobs.length) await client.query(`UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ANY($1)`, [jobs.map((j) => j.id)]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }

  for (const job of jobs) {
    const h = handlers.get(job.type);
    try {
      if (!h) throw new Error(`no handler for ${job.type}`);
      await h(job.payload);
      await q(`UPDATE jobs SET status = 'done' WHERE id = $1`, [job.id]);
    } catch (e: any) {
      const retry = job.attempts + 1 < 3;
      await q(`UPDATE jobs SET status = $2, last_error = $3, run_at = now() + interval '5 minutes' WHERE id = $1`,
        [job.id, retry ? 'pending' : 'failed', String(e?.message ?? e).slice(0, 500)]);
    }
  }
  return jobs.length;
}

/** Run the daily routines once per calendar day (IST). */
export async function runDailyIfDue(now = new Date(), force = false) {
  const today = new Date(now.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const last = (await q(`SELECT value FROM settings WHERE key = 'last_daily_run'`))[0]?.value;
  if (!force && last === today) return false;
  await q(`INSERT INTO settings (key, value) VALUES ('last_daily_run', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify(today)]);
  for (const d of daily) {
    try { await d.fn(new Date(today + 'T00:00:00Z')); } catch (e) { console.error(`daily ${d.name} failed`, e); }
  }
  return true;
}

let timer: NodeJS.Timeout | undefined;
export function startWorker(intervalMs: number) {
  const tick = async () => {
    try { await runDueJobs(); await runDailyIfDue(); } catch (e) { console.error('worker tick failed', e); }
  };
  timer = setInterval(tick, intervalMs);
  setTimeout(tick, 2000);
}
export function stopWorker() { if (timer) clearInterval(timer); }
