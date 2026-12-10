import { protectBeforeMasterUpdate } from '../lib/invoiceEdit.js';
import { financialYear } from '../lib/accounting.js';
import type { FastifyInstance } from 'fastify';
import { createPlacement, checkDirectPlacement } from '../lib/hr.js';
import { getSettings } from '../lib/settings.js';
import { marginPct } from './recruiting.js';
import { q, one, insert, update, tx } from '../db/index.js';
import { roles } from '../lib/auth.js';

const CLIENT_FIELDS = ['code', 'invoice_start_seq', 'name', 'legal_name', 'gstin', 'pan', 'state_code', 'billing_address', 'payment_terms_days', 'currency', 'stage', 'account_manager_id', 'notes', 'invoice_template_id', 'invoice_grouping', 'gst_supply_type', 'billing_city', 'billing_pincode'];
const CONTACT_FIELDS = ['client_id', 'name', 'email', 'phone', 'role'];
const CONTRACT_FIELDS = ['client_id', 'name', 'billing_model', 'po_number', 'ot_multiplier', 'start_date', 'end_date', 'msa_expiry', 'payout_policy'];
const RATE_FIELDS = ['contract_id', 'role', 'exp_band', 'bill_rate', 'unit', 'effective_from'];

const pick = (b: any, keys: string[]) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k] === '' ? null : b[k]]));
/** GSTIN in capitals, state code from the GSTIN (it is authoritative), PIN as 6 digits, supply type defaulting to B2B. */
const withState = (b: any) => {
  const out: any = { ...b };
  if ('gstin' in b) out.gstin = b.gstin ? String(b.gstin).trim().toUpperCase().replace(/\s+/g, '') || null : null;
  out.state_code = out.gstin && /^\d{2}/.test(out.gstin) ? out.gstin.slice(0, 2) : (b.state_code ?? undefined);
  if ('billing_pincode' in b) out.billing_pincode = String(b.billing_pincode ?? '').replace(/\D/g, '').slice(0, 6) || null;
  if ('billing_city' in b) out.billing_city = String(b.billing_city ?? '').trim() || null;
  if ('gst_supply_type' in b && !b.gst_supply_type) out.gst_supply_type = 'B2B';
  if ('code' in b) out.code = b.code ? String(b.code).trim().toUpperCase() : null;
  if ('invoice_start_seq' in b) out.invoice_start_seq = b.invoice_start_seq === null || b.invoice_start_seq === '' || b.invoice_start_seq === undefined ? null : Number(b.invoice_start_seq);
  return out;
};
const canEdit = roles('account_manager');

/** Candidates the client has selected (selected / offered) in its requirements who are not assigned yet. */
async function selectedPool(clientId: number, requirementId?: number) {
  return q(`SELECT s.id AS submission_id, s.person_id, s.stage, s.offered_pay, s.pay_unit, s.margin_pct, s.margin_approved_by IS NOT NULL AS margin_approved,
      s.available_from, s.notice_days, r.id AS requirement_id, r.title AS requirement, r.bill_rate, r.rate_unit, r.contract_id, r.start_date AS requirement_start, r.duration_months, r.contact_id,
      p.full_name, p.email, p.phone, p.current_designation, p.current_org
    FROM submissions s JOIN requirements r ON r.id = s.requirement_id JOIN persons p ON p.id = s.person_id
    WHERE r.client_id = $1 AND s.stage IN ('selected','offered') AND NOT EXISTS (SELECT 1 FROM placements pl WHERE pl.submission_id = s.id)
      ${requirementId ? 'AND r.id = $2' : ''}
    ORDER BY s.stage DESC, r.title, p.full_name`, requirementId ? [clientId, requirementId] : [clientId]);
}

export default async function crmRoutes(app: FastifyInstance) {
  app.get('/clients', async () => q(`SELECT c.*, u.name AS account_manager,
      (SELECT count(*) FROM requirements r WHERE r.client_id = c.id AND r.status NOT IN ('filled','cancelled')) AS open_requirements,
      (SELECT count(*) FROM placements pl WHERE pl.client_id = c.id AND pl.status = 'active') AS active_contractors,
      (SELECT coalesce(sum(total - amount_received - tds_received),0) FROM invoices i WHERE i.client_id = c.id AND i.status IN ('issued','part_paid')) AS outstanding
    FROM clients c LEFT JOIN users u ON u.id = c.account_manager_id ORDER BY c.name`));

  app.get('/clients/:id/selected', async (req) => selectedPool(Number((req.params as any).id), (req.query as any).requirement_id ? Number((req.query as any).requirement_id) : undefined));
  app.get('/clients/:id', async (req, reply) => {
    const id = Number((req.params as any).id);
    const client = await one('SELECT * FROM clients WHERE id = $1', [id]);
    if (!client) return reply.code(404).send({ error: 'Client not found' });
    const [contacts, contracts, requirements, placements, invoices, selected] = await Promise.all([
      q('SELECT * FROM contacts WHERE client_id = $1 ORDER BY name', [id]),
      q(`SELECT ct.*, coalesce((SELECT json_agg(rc ORDER BY rc.role) FROM rate_cards rc WHERE rc.contract_id = ct.id), '[]') AS rate_cards FROM contracts ct WHERE client_id = $1 ORDER BY ct.sort_order NULLS LAST, ct.id`, [id]),
      q('SELECT * FROM requirements WHERE client_id = $1 ORDER BY id DESC', [id]),
      q('SELECT pl.*, p.full_name, k.name AS contract_name FROM placements pl JOIN persons p ON p.id = pl.person_id LEFT JOIN contracts k ON k.id = pl.contract_id WHERE pl.client_id = $1 ORDER BY pl.start_date DESC', [id]),
      q('SELECT * FROM invoices WHERE client_id = $1 ORDER BY issue_date DESC', [id]),
      selectedPool(id),
    ]);
    return { client, contacts, contracts, requirements, placements, invoices, selected };
  });

  app.post('/clients', { preHandler: canEdit }, async (req, reply) => {
    const body = withState(pick(req.body, CLIENT_FIELDS));
    const bad = await clientCodeProblem(body); if (bad) return reply.code(400).send({ error: bad });
    if (body.invoice_start_seq) body.invoice_start_fy = financialYear(new Date());
    return insert('clients', body);
  });
  app.patch('/clients/:id', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const patch = withState(pick(req.body, CLIENT_FIELDS));
    const bad = await clientCodeProblem(patch, id); if (bad) return reply.code(400).send({ error: bad });
    if (patch.invoice_start_seq !== undefined) {
      const cur = await one('SELECT invoice_start_seq FROM clients WHERE id = $1', [id]);
      if (Number(cur?.invoice_start_seq ?? 0) !== Number(patch.invoice_start_seq ?? 0)) patch.invoice_start_fy = patch.invoice_start_seq ? financialYear(new Date()) : null;
    }
    await protectBeforeMasterUpdate('client', id, patch); // issued invoices keep the name, GSTIN and address they were sent with
    return update('clients', id, patch);
  });

  /** New order of a client's contracts (ids, first to last): invoices are created and numbered in this order. */
  app.put('/clients/:id/contract-order', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const ids: number[] = ((req.body as any)?.ids ?? []).map(Number);
    const mine = (await q('SELECT id FROM contracts WHERE client_id = $1', [id])).map((r: any) => r.id);
    if (ids.length !== mine.length || !ids.every((x) => mine.includes(x))) return reply.code(400).send({ error: "Send every one of this client's contracts, in the new order" });
    await tx(async (c) => { for (const [i, cid] of ids.entries()) await c.query('UPDATE contracts SET sort_order = $2 WHERE id = $1', [cid, i + 1]); });
    return q('SELECT id, name, sort_order FROM contracts WHERE client_id = $1 ORDER BY sort_order, id', [id]);
  });
  app.post('/contacts', { preHandler: roles('account_manager', 'recruiter') }, async (req) => insert('contacts', pick(req.body, CONTACT_FIELDS)));
  app.patch('/contacts/:id', { preHandler: roles('account_manager', 'recruiter') }, async (req) => update('contacts', Number((req.params as any).id), pick(req.body, CONTACT_FIELDS)));
  app.delete('/contacts/:id', { preHandler: canEdit }, async (req) => { await q('DELETE FROM contacts WHERE id = $1', [Number((req.params as any).id)]); return { ok: true }; });

  /**
   * Create or edit a contract together with its contractors:
   *   contractors.add    new assignments on this contract (person, role, dates, rates, approver)
   *   contractors.link   existing placements at this client moved onto this contract
   *   contractors.unlink placements taken off this contract (the assignment itself stays)
   * Everything is checked first, so a mistake saves nothing.
   */
  const saveContract = async (req: any, reply: any, id?: number) => {
    const b = (req.body ?? {}) as any;
    const fields = pick(b, CONTRACT_FIELDS);
    const current = id ? await one('SELECT * FROM contracts WHERE id = $1', [id]) : null;
    if (id && !current) return reply.code(404).send({ error: 'Not found' });
    const clientId = Number(current?.client_id ?? fields.client_id);
    if (!clientId || !(await one('SELECT 1 FROM clients WHERE id = $1', [clientId]))) return reply.code(400).send({ error: 'Choose the client' });
    if (!id && !String(fields.name ?? '').trim()) return reply.code(400).send({ error: 'Give the contract a name' });
    if (fields.start_date && fields.end_date && fields.end_date < fields.start_date) return reply.code(400).send({ error: 'The contract ends before it starts' });
    const ops = b.contractors ?? {};
    const add: any[] = Array.isArray(ops.add) ? ops.add : [], link: number[] = (ops.link ?? []).map(Number), unlink: number[] = (ops.unlink ?? []).map(Number);
    const billing = fields.billing_model ?? current?.billing_model ?? 'monthly';
    const settings = await getSettings();
    const canApprove = ['admin', 'account_manager'].includes(req.user?.role);
    try {
      const seen = new Set<number>();
      for (const a of add) {
        // from the requirement pipeline: the person the client selected, on that client's requirement, not yet placed
        if (a.submission_id) {
          const sub = await one(`SELECT s.*, r.client_id, r.title, p.full_name FROM submissions s JOIN requirements r ON r.id = s.requirement_id JOIN persons p ON p.id = s.person_id WHERE s.id = $1`, [Number(a.submission_id)]);
          if (!sub) throw new Error('One of the selected candidates no longer exists: reload the page');
          if (sub.client_id !== clientId) throw new Error(`${sub.full_name} was selected by another client`);
          if (!['selected', 'offered'].includes(sub.stage)) throw new Error(`${sub.full_name} is at "${String(sub.stage).replace('_', ' ')}" for ${sub.title}: only selected candidates can be assigned`);
          if (await one('SELECT 1 FROM placements WHERE submission_id = $1', [sub.id])) throw new Error(`${sub.full_name} is already assigned for ${sub.title}`);
          a.person_id = sub.person_id;
          a.margin_approved = !!sub.margin_approved_by;
        }
        const person = await checkDirectPlacement({ rate_unit: billing === 'hourly' ? 'hour' : 'month', ...a }, clientId, id ?? null);
        if (seen.has(person.id)) throw new Error(`${person.full_name} is in the list twice`);
        seen.add(person.id);
        const unitOf = a.rate_unit || (billing === 'hourly' ? 'hour' : 'month');
        const m = marginPct(Number(a.bill_rate), unitOf, Number(a.pay_rate), unitOf);
        if (m !== null && m < settings.min_margin_pct && !a.margin_approved && !canApprove) throw new Error(`${person.full_name}: margin ${m}% is below the ${settings.min_margin_pct}% minimum. An account manager has to approve it (or assign them).`);
      }
      for (const pid of [...link, ...unlink]) {
        const pl = await one('SELECT pl.client_id, p.full_name FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.id = $1', [pid]);
        if (!pl) throw new Error('One of the assignments no longer exists: reload the page');
        if (pl.client_id !== clientId) throw new Error(`${pl.full_name} works for another client`);
      }
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
    if (id) delete (fields as any).client_id; // a contract stays with its client
    const contract = (id ? (Object.keys(fields).length ? await update('contracts', id, fields) : current) : await insert('contracts', { ...fields, client_id: clientId, sort_order: Number((await one('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM contracts WHERE client_id = $1', [clientId]))!.n) }))!;
    for (const pid of unlink) await q('UPDATE placements SET contract_id = NULL WHERE id = $1 AND contract_id = $2', [pid, contract.id]);
    for (const pid of link) await q('UPDATE placements SET contract_id = $2 WHERE id = $1', [pid, contract.id]);
    const created = [];
    for (const a of add) {
      created.push(await createPlacement({
        submission_id: a.submission_id ? Number(a.submission_id) : undefined,
        person_id: Number(a.person_id), client_id: clientId, contract_id: contract.id, role_title: String(a.role_title).trim(),
        start_date: a.start_date, end_date: a.end_date || null, bill_rate: Number(a.bill_rate), pay_rate: Number(a.pay_rate),
        rate_unit: a.rate_unit || (billing === 'hourly' ? 'hour' : 'month'), approver_contact_id: a.approver_contact_id ? Number(a.approver_contact_id) : null,
        tds_pct: a.tds_pct != null && a.tds_pct !== '' ? Number(a.tds_pct) : undefined,
      }));
    }
    const reqIds = [...new Set(created.map((p: any) => p.requirement_id).filter(Boolean))];
    if (reqIds.length) await q('UPDATE requirements SET contract_id = $1 WHERE id = ANY($2) AND contract_id IS NULL', [contract.id, reqIds]);
    return { ...contract, contractors: { added: created.length, linked: link.length, unlinked: unlink.length } };
  };
  app.post('/contracts', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => saveContract(req, reply));
  app.patch('/contracts/:id', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => saveContract(req, reply, Number((req.params as any).id)));

  app.post('/rate-cards', { preHandler: roles('account_manager', 'finance') }, async (req) => insert('rate_cards', pick(req.body, RATE_FIELDS)));
  app.delete('/rate-cards/:id', { preHandler: roles('account_manager', 'finance') }, async (req) => { await q('DELETE FROM rate_cards WHERE id = $1', [Number((req.params as any).id)]); return { ok: true }; });
}

/** Client code: 2 to 10 letters, unique. Starting invoice number: a positive whole number. */
async function clientCodeProblem(b: any, id?: number): Promise<string | null> {
  if (b.code !== undefined && b.code !== null) {
    if (!/^[A-Z]{2,10}$/.test(b.code)) return 'Client code must be letters only, 2 or more (up to 10), e.g. IB or IBS';
    const other = await one('SELECT name FROM clients WHERE upper(code) = $1 AND id <> $2', [b.code, id ?? 0]);
    if (other) return `Client code ${b.code} is already used by ${other.name}`;
  }
  if (b.invoice_start_seq !== undefined && b.invoice_start_seq !== null && (!Number.isInteger(b.invoice_start_seq) || b.invoice_start_seq < 1)) return 'Invoice starting number must be a whole number, 1 or more';
  return null;
}
