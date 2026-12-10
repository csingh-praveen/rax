import type { FastifyInstance } from 'fastify';
import { roles } from '../lib/auth.js';
import { defineTask, startTask } from '../lib/tasks.js';
import { learnAll, learningReport, setLearningEnabled } from '../lib/learn.js';
import { llmEnabled } from '../lib/llm.js';
import { aiReviewPairs } from '../lib/dedupe.js';
import { aiQuality } from '../lib/quality.js';
import { aiClassify } from '../lib/roles.js';
import { reparseWithAi } from '../lib/ingest.js';
import { aiParseJD } from '../lib/jdAi.js';
import { q } from '../db/index.js';

defineTask('learn_rules', async () => learnAll());
// learn, then run the built-in passes again over existing records so they use what was learned (no AI)
defineTask('learn_and_apply', async (_a, progress) => {
  const learned = await learnAll();
  await progress?.({ step: 'duplicates' });
  const { ruleReviewPairs } = await import('../lib/dedupe.js');
  const dup = await ruleReviewPairs(true);
  await progress?.({ step: 'roles' });
  const { placeUnplaced } = await import('../lib/roles.js');
  const rolesR = await placeUnplaced();
  await progress?.({ step: 'junk check' });
  const { checkQuality } = await import('../lib/quality.js');
  const qual = await checkQuality();
  return { learned, duplicates: dup, roles: rolesR, quality: qual };
});

const canRecruit = roles('admin', 'recruiter', 'account_manager');
const needAi = (reply: any) => { if (!llmEnabled()) { reply.code(400).send({ error: 'AI is not set up: add ANTHROPIC_API_KEY to the .env file and restart RAX.' }); return true; } return false; };
// after AI or people decide something, the rules relearn (in the background, at most every few minutes)
let lastLearn = 0;
export function relearnSoon() { if (Date.now() - lastLearn < 3 * 60_000) return; lastLearn = Date.now(); void startTask('learn_rules', {}).catch(() => undefined); }

export default async function learningRoutes(app: FastifyInstance) {
  // ---------------- what the rules learned
  app.get('/learning', async () => ({ ...(await learningReport()), ai_enabled: llmEnabled() }));
  app.put('/learning', { preHandler: roles('admin') }, async (req) => setLearningEnabled((req.body as any)?.enabled !== false));

  // ---------------- use AI on exactly the items someone picked (credits)
  app.post('/ai/duplicates', { preHandler: canRecruit }, async (req, reply) => {
    if (needAi(reply)) return;
    const ids = ((req.body as any)?.ids ?? []).map(Number).filter(Boolean);
    if (ids.length < 2) return reply.code(400).send({ error: 'Pick at least two records' });
    const r = await aiReviewPairs(30, 0, 100, ids);
    relearnSoon();
    return { ...r, verdicts: await q(`SELECT a, b, ai_verdict AS verdict, ai_confidence AS confidence, ai_reason AS reason, verdict_by AS by FROM dedupe_pairs WHERE a = ANY($1) AND b = ANY($1)`, [ids]) };
  });
  app.post('/ai/quality', { preHandler: canRecruit }, async (req, reply) => {
    if (needAi(reply)) return;
    const ids = ((req.body as any)?.ids ?? []).map(Number).filter(Boolean).slice(0, 200);
    if (!ids.length) return reply.code(400).send({ error: 'Pick at least one profile' });
    const r = await aiQuality({ ids });
    relearnSoon();
    return { ...r, results: await q(`SELECT id, full_name, quality, quality_type, quality_reasons FROM persons WHERE id = ANY($1)`, [ids]) };
  });
  app.post('/ai/roles', { preHandler: canRecruit }, async (req, reply) => {
    if (needAi(reply)) return;
    const ids = ((req.body as any)?.ids ?? []).map(Number).filter(Boolean).slice(0, 200);
    if (!ids.length) return reply.code(400).send({ error: 'Pick at least one person' });
    const r = await aiClassify(ids);
    relearnSoon();
    return { ...r, results: await q(`SELECT id, tech_roles, roles_source FROM persons WHERE id = ANY($1)`, [ids]) };
  });
  app.post('/ai/reread/:id', { preHandler: canRecruit }, async (req, reply) => {
    if (needAi(reply)) return;
    try { const r = await reparseWithAi(Number((req.params as any).id)); relearnSoon(); return r; }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/ai/parse-jd', { preHandler: canRecruit }, async (req, reply) => {
    if (needAi(reply)) return;
    const b = (req.body ?? {}) as any;
    if (!String(b.jd_text ?? '').trim()) return reply.code(400).send({ error: 'Paste the job description first' });
    return aiParseJD(String(b.jd_text), b.requirement_id ? Number(b.requirement_id) : undefined);
  });
}
