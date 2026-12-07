import { buildApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { startWorker } from './lib/jobs.js';

if (process.env.NODE_ENV === 'production' && (config.jwtSecret === 'dev-secret-change-me' || !process.env.DATA_KEY)) {
  console.error('Refusing to start: set JWT_SECRET and DATA_KEY in production (see .env.example)');
  process.exit(1);
}
const app = await buildApp();
await migrate();
if (config.workerEnabled) startWorker(config.workerIntervalMs);
await app.listen({ port: config.port, host: '0.0.0.0' });
