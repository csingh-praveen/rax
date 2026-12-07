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
  startWorker(config.workerIntervalMs);
  // finish bulk imports interrupted by a restart
  setInterval(() => resumeImports().catch((e) => console.error(e)), 30000);
  setTimeout(() => resumeImports().catch(() => undefined), 3000);
  // first start after an upgrade: place existing profiles under roles, build their profiles, look for duplicates
  setTimeout(async () => {
    const { q } = await import('./db/index.js');
    const { startTask, taskStatus } = await import('./lib/tasks.js');
    const [r] = await q(`SELECT count(*) FILTER (WHERE roles_source IS NULL)::int AS roles, count(*) FILTER (WHERE profile_source IS NULL)::int AS profiles, count(*)::int AS n FROM persons`);
    if (r.roles) await startTask('roles_reclassify', {});
    if (r.profiles) await startTask('profiles_refresh', {});
    if (r.n > 1 && (await taskStatus('dedupe_scan')).status === 'idle') await startTask('dedupe_scan', { ai: false });
    if (r.n && (await taskStatus('quality_scan')).status === 'idle') await startTask('quality_scan', {});
  }, 5000);
}
await app.listen({ port: config.port, host: '0.0.0.0' });
