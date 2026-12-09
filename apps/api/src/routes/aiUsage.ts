import type { FastifyInstance } from 'fastify';
import { roles } from '../lib/auth.js';
import { usageReport, usageCsv, savePrices, saveBudget, getPrices, DEFAULT_PRICES } from '../lib/aiUsage.js';
import { llmEnabled, aiOnImport } from '../lib/llm.js';
import { config } from '../config.js';

const canSee = roles('admin', 'account_manager', 'finance');

export default async function aiUsageRoutes(app: FastifyInstance) {
  app.get('/ai-usage', { preHandler: canSee }, async (req) => {
    const { from, to } = req.query as any;
    return { ...(await usageReport({ from, to })), key_configured: llmEnabled(), on_import: await aiOnImport(), models_in_use: { main: config.llm.model, fast: config.llm.fastModel } };
  });
  app.get('/ai-usage.csv', { preHandler: canSee }, async (req, reply) => {
    const { from, to } = req.query as any;
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="ai-usage-${from ?? 'last-30-days'}${to ? `-to-${to}` : ''}.csv"`);
    return usageCsv({ from, to });
  });
  app.put('/ai-usage/prices', { preHandler: roles('admin') }, async (req) => {
    const b = (req.body ?? {}) as any;
    if (b.reset) return savePrices(DEFAULT_PRICES);
    const cur = await getPrices();
    const num = (v: any, d: number) => (v === '' || v == null || !Number.isFinite(Number(v)) ? d : Math.max(0, Number(v)));
    const models: any = { ...cur.models };
    for (const [k, v] of Object.entries<any>(b.models ?? {})) models[k] = { ...(models[k] ?? {}), input: num(v.input, models[k]?.input ?? 0), output: num(v.output, models[k]?.output ?? 0) };
    return savePrices({ models, web_search_per_1000: num(b.web_search_per_1000, cur.web_search_per_1000), usd_to_inr: num(b.usd_to_inr, cur.usd_to_inr), as_of: new Date().toISOString().slice(0, 10) });
  });
  app.put('/ai-usage/budget', { preHandler: roles('admin') }, async (req) => saveBudget(req.body ?? {}));
}
