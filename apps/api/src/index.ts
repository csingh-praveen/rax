import { buildApp } from './app.js';
import { config } from './config.js';
import { seed } from './db/seed.js';
import { startWorker } from './lib/jobs.js';
import { resumeImports } from './lib/bulk.js';

if (process.env.NODE_ENV === 'production' && (config.jwtSecret === 'dev-secret-change-me' || !process.env.DATA_KEY)) {
  console.error('Refusing to start: set JWT_SECRET and DATA_KEY in production (see .env.example)');
  process.exit(1);
}
// never let one bad file or a lost connection take the whole server down
const { recordError } = await import('./lib/errlog.js');
process.on('unhandledRejection', (e) => { void recordError('background task', e); });
process.on('uncaughtException', (e) => { void recordError('uncaught', e); });
const app = await buildApp();
// migrations + first admin user (from ADMIN_EMAIL / ADMIN_PASSWORD); LOAD_DEMO_DATA=true also loads sample data once
await seed(process.env.LOAD_DEMO_DATA === 'true');
if (config.workerEnabled) {
  // jobs cut off by a restart (e.g. a long LinkedIn pass) carry on from where they stopped
  const { q } = await import('./db/index.js');
  await q(`UPDATE jobs SET status = 'pending', run_at = now() WHERE status = 'running'`);
  startWorker(config.workerIntervalMs);
  // finish bulk imports interrupted by a restart
  setInterval(() => resumeImports().catch((e) => console.error(e)), 30000);
  setTimeout(() => resumeImports().catch(() => undefined), 3000);
  // first start after an upgrade: place existing profiles under roles, build their profiles, look for duplicates
  setTimeout(async () => {
    const { q } = await import('./db/index.js');
    const { startTask, taskStatus } = await import('./lib/tasks.js');
    const [r] = await q(`SELECT count(*) FILTER (WHERE roles_source IS NULL)::int AS roles, count(*) FILTER (WHERE profile_source IS NULL)::int AS profiles, count(*)::int AS n FROM persons`);
    // role-folder archives imported before: mark originals / repurposed copies and attach copies to their originals
    if (r.n && (await taskStatus('folders_relink')).status === 'idle') await startTask('folders_relink', {});
    // candidate names repaired once after this upgrade (headings and file names that became names)
    if (r.n && (await taskStatus('names_fix')).status === 'idle') await startTask('names_fix', {});
    // the rules learn from earlier AI and human decisions first, so the passes below already use what they learned
    if (r.n) await startTask('learn_rules', {});
    if (r.roles) await startTask('roles_reclassify', {});
    if (r.profiles) await startTask('profiles_refresh', {});
    if (r.n > 1 && (await taskStatus('dedupe_scan')).status === 'idle') await startTask('dedupe_scan', { ai: false });
    if (r.n && (await taskStatus('quality_scan')).status === 'idle') await startTask('quality_scan', {});
    // the whole resume of every existing candidate organised as a profile (rules only, rebuilt when the format improves)
    if (r.n) await startTask('resume_profiles', {});
    // one free pass: LinkedIn links already inside existing resumes (text and clickable links in the files). No web search.
    if (r.n && (await taskStatus('linkedin_scan_files')).status === 'idle') await startTask('linkedin_scan_files', {});
  }, 5000);
  // and again once a day
  setInterval(() => { void import('./lib/tasks.js').then((t) => t.startTask('learn_rules', {})).catch(() => undefined); }, 24 * 3600_000).unref();
}
await app.listen({ port: config.port, host: '0.0.0.0' });
