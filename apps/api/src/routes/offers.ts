import type { FastifyInstance } from 'fastify';
import { roles } from '../lib/auth.js';
import { one, q } from '../db/index.js';
import { patchSubmission } from './recruiting.js';
import { offerDefaults, previewOffer, issueOffer, reviseOffer, setOfferStatus, offerFile, listOffers, docxToPdf, cleanFields } from '../lib/offerLetter.js';

/** Recruiters, account managers and HR ops issue offer letters (admins always can). */
const canIssue = roles('recruiter', 'account_manager', 'hr_ops');
/** Finance can see and download offer letters too (they already see pay rates), but not issue them. */
const canView = roles('recruiter', 'account_manager', 'hr_ops', 'finance');

const send = (reply: any, f: { buf: Buffer; mime: string; filename: string }, inline = false) => reply
  .header('content-type', f.mime).header('cache-control', 'no-store')
  .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${f.filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`)
  .send(f.buf);

/** Move the candidate to Offered with the fee as their pay; the usual margin check applies. Returns an error text or null. */
async function markOffered(submissionId: number, fee: number, user: any) {
  const s = await one('SELECT stage, offered_pay, pay_unit FROM submissions WHERE id = $1', [submissionId]);
  if (!s) return 'Candidate not found';
  const patch: any = { offered_pay: fee, pay_unit: 'month' };
  if (!['offered', 'joined'].includes(s.stage)) patch.stage = 'offered';
  const r: any = await patchSubmission(submissionId, patch, user);
  return r?.error ?? null;
}

const sourceOf = (b: any) => (b.placement_id ? { placement_id: Number(b.placement_id) } : { submission_id: Number(b.submission_id) });

export default async function offerRoutes(app: FastifyInstance) {
  app.get('/submissions/:id/offer-defaults', { preHandler: canIssue }, async (req, reply) => {
    try { return await offerDefaults(Number((req.params as any).id)); } catch (e: any) { return reply.code(404).send({ error: e.message }); }
  });
  /** For a contractor already on a contract. */
  app.get('/placements/:id/offer-defaults', { preHandler: canIssue }, async (req, reply) => {
    try { return await offerDefaults({ placement_id: Number((req.params as any).id) }); } catch (e: any) { return reply.code(404).send({ error: e.message }); }
  });

  /** A draft to look at before issuing: { submission_id, fields, format: 'pdf' | 'docx' } */
  app.post('/offers/preview', { preHandler: canIssue }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    try {
      const doc = await previewOffer(sourceOf(b), b.fields ?? {});
      const name = `Offer letter draft ${String(b.fields?.full_name ?? '').trim()}`.trim();
      if (b.format === 'docx') return send(reply, { buf: doc.buf, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: `${name}.docx` });
      return send(reply, { buf: await docxToPdf(doc.buf), mime: 'application/pdf', filename: `${name}.pdf` }, true);
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  /** Issue one: { submission_id, fields } */
  app.post('/offers', { preHandler: canIssue }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    const sid = Number(b.submission_id);
    if (b.placement_id) { // a contractor on a contract: no pipeline move, their pay rate is already agreed
      try { return await issueOffer({ placement_id: Number(b.placement_id) }, b.fields ?? {}, req.user?.id); } catch (e: any) { return reply.code(400).send({ error: e.message }); }
    }
    try {
      const f = cleanFields(b.fields ?? {});
      if (f.renewal) return await issueOffer(await renewalSource(sid), f, req.user?.id); // already working: no pipeline move
      const prev = await one('SELECT stage, offered_pay, pay_unit FROM submissions WHERE id = $1', [sid]);
      const err = await markOffered(sid, f.monthly_fee, req.user);
      if (err) return reply.code(400).send({ error: err });
      try { return await issueOffer(sid, f, req.user?.id); }
      catch (e) { if (prev) await q('UPDATE submissions SET stage = $2, offered_pay = $3, pay_unit = $4 WHERE id = $1', [sid, prev.stage, prev.offered_pay, prev.pay_unit]); throw e; }
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  /** Issue several: { items: [{ submission_id, fields }] }; each result reported on its own. */
  app.post('/offers/bulk', { preHandler: canIssue }, async (req) => {
    const items = (((req.body ?? {}) as any).items ?? []) as any[];
    const done: any[] = [], failed: any[] = [];
    for (const it of items) {
      const sid = Number(it.submission_id);
      const name = String(it.fields?.full_name ?? `#${sid || it.placement_id}`);
      if (it.placement_id) {
        try { done.push(await issueOffer({ placement_id: Number(it.placement_id) }, it.fields ?? {}, req.user?.id)); }
        catch (e: any) { failed.push({ placement_id: Number(it.placement_id), name, error: e.message }); }
        continue;
      }
      try {
        const f = cleanFields(it.fields ?? {});
        if (f.renewal) { done.push(await issueOffer(await renewalSource(sid), f, req.user?.id)); continue; }
        const prev = await one('SELECT stage, offered_pay, pay_unit FROM submissions WHERE id = $1', [sid]);
        const err = await markOffered(sid, f.monthly_fee, req.user);
        if (err) { failed.push({ submission_id: sid, name, error: err }); continue; }
        try { done.push(await issueOffer(sid, f, req.user?.id)); }
        catch (e: any) { if (prev) await q('UPDATE submissions SET stage = $2, offered_pay = $3, pay_unit = $4 WHERE id = $1', [sid, prev.stage, prev.offered_pay, prev.pay_unit]); throw e; }
      } catch (e: any) { failed.push({ submission_id: sid, name, error: e.message }); }
    }
    return { done, failed };
  });

  app.get('/offers', { preHandler: canView }, async (req) => {
    const qy = req.query as any;
    return listOffers({ requirement_id: Number(qy.requirement_id) || undefined, client_id: Number(qy.client_id) || undefined, person_id: Number(qy.person_id) || undefined, placement_id: Number(qy.placement_id) || undefined });
  });
  app.get('/offers/:id', { preHandler: canView }, async (req, reply) =>
    (await one(`SELECT o.*, c.name AS client, c.code AS client_code, r.title AS requirement FROM offer_letters o JOIN clients c ON c.id = o.client_id LEFT JOIN requirements r ON r.id = o.requirement_id WHERE o.id = $1`, [Number((req.params as any).id)])) ?? reply.code(404).send({ error: 'Not found' }));

  app.put('/offers/:id', { preHandler: canIssue }, async (req, reply) => {
    try { return await reviseOffer(Number((req.params as any).id), ((req.body ?? {}) as any).fields ?? {}, req.user?.id); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });
  app.post('/offers/:id/status', { preHandler: canIssue }, async (req, reply) => {
    const b = (req.body ?? {}) as any;
    try { return await setOfferStatus(Number((req.params as any).id), String(b.status ?? ''), b.note, req.user?.id); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  app.get('/offers/:id/docx', { preHandler: canView }, async (req, reply) => {
    const f = await offerFile(Number((req.params as any).id), 'docx');
    return f ? send(reply, f) : reply.code(404).send({ error: 'Not found' });
  });
  app.get('/offers/:id/pdf', { preHandler: canView }, async (req, reply) => {
    try {
      const f = await offerFile(Number((req.params as any).id), 'pdf');
      return f ? send(reply, f, !(req.query as any).download) : reply.code(404).send({ error: 'Not found' });
    } catch (e: any) { return reply.code(503).send({ error: e.message }); }
  });
}

/** A renewal belongs to the contractor's assignment when the candidate has one. */
async function renewalSource(sid: number) {
  const pl = await one('SELECT id FROM placements WHERE submission_id = $1 ORDER BY start_date DESC LIMIT 1', [sid]);
  return pl ? { placement_id: Number(pl.id) } : { submission_id: sid };
}
