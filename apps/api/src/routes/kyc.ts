import type { FastifyInstance } from 'fastify';
import { roles } from '../lib/auth.js';
import { one } from '../db/index.js';
import { addKycDocument, listKyc, kycFile, revealNumber, updateKyc, deleteKyc, kycLog, MAX_KYC_BYTES } from '../lib/kyc.js';

/** Who may see and add contractor identity documents (not recruiters); deleting is for HR ops and admins. */
const canSee = roles('hr_ops', 'account_manager', 'finance');
const canDelete = roles('hr_ops');

export default async function kycRoutes(app: FastifyInstance) {
  const pid = (req: any) => Number(req.params.id);

  app.get('/persons/:id/kyc', { preHandler: canSee }, async (req, reply) => {
    if (!(await one('SELECT 1 FROM persons WHERE id = $1', [pid(req)]))) return reply.code(404).send({ error: 'Not found' });
    return listKyc(pid(req));
  });

  /** multipart: file, kind, title, number, valid_to, notes */
  app.post('/persons/:id/kyc', { preHandler: canSee }, async (req, reply) => {
    const f: Record<string, string> = {}; let filename = '', buf: Buffer | null = null;
    for await (const part of req.parts({ limits: { fileSize: MAX_KYC_BYTES + 1 } })) {
      if (part.type === 'file') { filename = part.filename; buf = await part.toBuffer(); } else f[part.fieldname] = String((part as any).value ?? '');
    }
    try { return await addKycDocument(pid(req), { kind: f.kind, title: f.title, number: f.number, valid_to: f.valid_to, notes: f.notes, filename, buf: buf ?? Buffer.alloc(0) }, req.user?.id); }
    catch (e: any) { return reply.code(400).send({ error: /too large|limit/i.test(e.message) ? 'The file is larger than 10 MB' : e.message }); }
  });

  app.get('/persons/:id/kyc/:doc/file', { preHandler: canSee }, async (req, reply) => {
    const download = !!(req.query as any).download;
    const f = await kycFile(Number((req.params as any).doc), pid(req), req.user?.id, download ? 'download' : 'view');
    if (!f) return reply.code(404).send({ error: 'Not found' });
    const name = f.filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    return reply.header('content-type', f.mime).header('cache-control', 'no-store')
      .header('content-disposition', `${download ? 'attachment' : 'inline'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`).send(f.buf);
  });

  /** The full document number (logged). */
  app.get('/persons/:id/kyc/:doc/number', { preHandler: roles('hr_ops', 'finance') }, async (req, reply) => {
    const n = await revealNumber(Number((req.params as any).doc), pid(req), req.user?.id);
    return n ? reply.header('cache-control', 'no-store').send({ number: n }) : reply.code(404).send({ error: 'No number recorded' });
  });

  app.patch('/persons/:id/kyc/:doc', { preHandler: canSee }, async (req, reply) => {
    try { return await updateKyc(Number((req.params as any).doc), pid(req), req.body ?? {}, req.user?.id); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
  });

  app.delete('/persons/:id/kyc/:doc', { preHandler: canDelete }, async (req, reply) =>
    (await deleteKyc(Number((req.params as any).doc), pid(req), req.user?.id)) ?? reply.code(404).send({ error: 'Not found' }));

  app.get('/persons/:id/kyc-log', { preHandler: roles('hr_ops') }, async (req) => kycLog(pid(req)));
}
