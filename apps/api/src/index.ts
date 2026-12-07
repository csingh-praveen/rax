import { buildApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { startWorker } from './lib/jobs.js';

const app = await buildApp();
await migrate();
if (config.workerEnabled) startWorker(config.workerIntervalMs);
await app.listen({ port: config.port, host: '0.0.0.0' });
