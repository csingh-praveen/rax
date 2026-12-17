import offerRoutes from './routes/offers.js';
import kycRoutes from './routes/kyc.js';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { aiContext } from './lib/aiUsage.js';
import multipart from '@fastify/multipart';
import { authHook } from './lib/auth.js';
import { recordError } from './lib/errlog.js';
import coreRoutes from './routes/core.js';
import aiUsageRoutes from './routes/aiUsage.js';
import learningRoutes from './routes/learning.js';
import profileEditRoutes from './routes/profileEdit.js';
import timesheetFormRoutes from './routes/timesheetForms.js';
import crmRoutes from './routes/crm.js';
import recruitingRoutes from './routes/recruiting.js';
import deliveryRoutes from './routes/delivery.js';
import publicRoutes from './routes/public.js';
import talentRoutes from './routes/talent.js';
// side-effect imports register background job handlers and daily routines
import './lib/interviews.js';
import './lib/hr.js';

export async function buildApp() {
  const app = Fastify({ maxParamLength: 1000, logger: process.env.NODE_ENV === 'test' ? false : { level: 'info' }, bodyLimit: 5 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  await app.register(multipart, { limits: { fileSize: 60 * 1024 * 1024, files: 300, fieldSize: 5 * 1024 * 1024 } });
  app.addHook('onRequest', authHook);
  // AI calls made while serving a request are logged against the person who pressed the button
  app.addHook('preHandler', (req: any, _reply, done) => { aiContext.enterWith({ source: 'manual', user_id: req.user?.id }); done(); });
  app.setErrorHandler((err: any, _req, reply) => {
    const status = err.statusCode ?? (err.code === '23505' ? 409 : err.code?.startsWith?.('23') ? 400 : 500);
    if (status >= 500) { app.log.error(err); void recordError(`${_req.method} ${_req.url.split('?')[0]}`, err); }
    reply.code(status).send({ error: err.code === '23505' ? 'That record already exists' : err.message });
  });
  await app.register(coreRoutes);
  await app.register(crmRoutes);
  await app.register(recruitingRoutes);
  await app.register(deliveryRoutes);
  await app.register(publicRoutes);
  await app.register(talentRoutes);
  await app.register(aiUsageRoutes);
  await app.register(learningRoutes);
  await app.register(profileEditRoutes);
  await app.register(timesheetFormRoutes);
  await app.register(kycRoutes);
  await app.register(offerRoutes);
  return app;
}
