import { buildApp } from './app.js';
import { config } from './config.js';
import { seed } from './db/seed.js';
import { startWorker } from './lib/jobs.js';
import { resumeImports } from './lib/bulk.js';

if (process.env.NODE_ENV === 'production' && (config.jwtSecret === 'dev-secret-change-me' || !process.env.DATA_KEY)) {
  console.error('Refusing to start: set JWT_SECRET and DATA_KEY in production (see .env.example)');
  process.exit(1);
}
const app = await buildApp();
// migrations + first admin user (from ADMIN_EMAIL / ADMIN_PASSWORD); LOAD_DEMO_DATA=true also loads sample data once
await seed(process.env.LOAD_DEMO_DATA === 'true');
if (config.workerEnabled) {
  startWorker(config.workerIntervalMs);
  // finish bulk imports interrupted by a restart
  setInterval(() => resumeImports().catch((e) => console.error(e)), 30000);
  setTimeout(() => resumeImports().catch(() => undefined), 3000);
}
await app.listen({ port: config.port, host: '0.0.0.0' });
