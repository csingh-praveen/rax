import { nextInvoiceNumber } from '../lib/accounting.js';
import { GST_STATES } from '../lib/invoiceData.js';
import { peekOfferRef } from '../lib/offerLetter.js';
import { irpConfigured, gstinDetails, IrpError as IrpApiError } from '../lib/irp.js';
import { gstinProblem } from '../lib/einvoice.js';
import { protectBeforeMasterUpdate } from '../lib/invoiceEdit.js';
import { financialYear } from '../lib/accounting.js';
import { refreshLaterMonths } from '../lib/timesheetForm.js';
import { saveFile, readFile, deleteFile, mimeFromName } from '../lib/storage.js';
import type { FastifyInstance } from 'fastify';
import { createPlacement, checkDirectPlacement } from '../lib/hr.js';
import { getSettings } from '../lib/settings.js';
import { marginPct } from './recruiting.js';
import { q, one, insert, update, tx } from '../db/index.js';
import { roles } from '../lib/auth.js';

const CLIENT_FIELDS = ['code', 'invoice_start_seq', 'offer_start_seq', 'name', 'legal_name', 'gstin', 'pan', 'state_code', 'billing_address', 'payment_terms_days', 'currency', 'stage', 'account_manager_id', 'notes', 'invoice_template_id', 'invoice_grouping', 'gst_supply_type', 'billing_city', 'billing_pincode'];
const CONTACT_FIELDS = ['client_id', 'name', 'email', 'phone', 'role'];
const CONTRACT_FIELDS = ['client_id', 'name', 'billing_model', 'po_number', 'ot_multiplier', 'start_date', 'end_date', 'msa_expiry', 'payout_policy', 'paid_leave_per_month', 'leave_carry_forward', 'leave_carry_max'];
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
  if ('offer_start_seq' in b) out.offer_start_seq = b.offer_start_seq === null || b.offer_start_seq === '' || b.offer_start_seq === undefined ? null : Number(b.offer_start_seq);
  if ('invoice_start_seq' in b) out.invoice_start_seq = b.invoice_start_seq === null || b.invoice_start_seq === '' || b.invoice_start_seq === undefined ? null : Number(b.invoice_start_seq);
  return out;
};
const canEdit = roles('account_manager');

/** Candidates the client has selected (selected / offered) in its requirements who are not assigned yet. */
async function selectedPool(clientId: number, requirementId?: number) {
  return q(`SELECT s.id AS submission_id, s.person_id, s.stage, s.offered_pay, s.pay_unit, s.margin_pct, s.margin_approved_by IS NOT NULL AS margin_approved,
      s.available_from, s.notice_days, r.id AS requirement_id, r.title AS requirement, coalesce(s.bill_rate, r.bill_rate) AS bill_rate, r.bill_rate AS requirement_bill_rate, r.rate_unit, r.contract_id, r.start_date AS requirement_start, r.duration_months, r.contact_id,
      p.full_name, p.email, p.phone, p.current_designation, p.current_org
    FROM submissions s JOIN requirements r ON r.id = s.requirement_id JOIN persons p ON p.id = s.person_id
    WHERE r.client_id = $1 AND s.stage IN ('selected','offered') AND NOT EXISTS (SELECT 1 FROM placements pl WHERE pl.submission_id = s.id)
      ${requirementId ? 'AND r.id = $2' : ''}
    ORDER BY s.stage DESC, r.title, p.full_name`, requirementId ? [clientId, requirementId] : [clientId]);
}

/**
 * Change a contractor's rates from a month onwards; the old rates stay in force for earlier months.
 * Returns a note when draft invoices or payouts already made for those months need re-running.
 */
async function applyRateChange(placementId: number, e: any, userId?: number): Promise<string | null> {
  if (e.bill_rate === undefined && e.pay_rate === undefined && e.rate_unit === undefined) return null;
  const pl = await one('SELECT pl.*, p.full_name FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.id = $1', [placementId]);
  if (!pl) return null;
  const bill = Number(e.bill_rate ?? pl.bill_rate), pay = Number(e.pay_rate ?? pl.pay_rate), unit = String(e.rate_unit ?? pl.rate_unit);
  if (bill === Number(pl.bill_rate) && pay === Number(pl.pay_rate) && unit === pl.rate_unit) return null;
  const from = `${String(e.rates_from ?? new Date().toISOString().slice(0, 7)).slice(0, 7)}-01`;
  const same = await one('SELECT id FROM placement_rate_changes WHERE placement_id = $1 AND effective_from = $2', [placementId, from]);
  if (same) await q('UPDATE placement_rate_changes SET new_bill_rate = $2, new_pay_rate = $3, new_rate_unit = $4, changed_by = $5, changed_at = now() WHERE id = $1', [same.id, bill, pay, unit, userId ?? null]);
  else await q(`INSERT INTO placement_rate_changes (placement_id, effective_from, old_bill_rate, old_pay_rate, old_rate_unit, new_bill_rate, new_pay_rate, new_rate_unit, note, changed_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [placementId, from, pl.bill_rate, pl.pay_rate, pl.rate_unit, bill, pay, unit, e.rate_note ?? null, userId ?? null]);
  await q('UPDATE placements SET bill_rate = $2, pay_rate = $3, rate_unit = $4 WHERE id = $1', [placementId, bill, pay, unit]);
  const drafts: any = await one(`SELECT count(DISTINCT ts.invoice_id) FILTER (WHERE i.status = 'draft') AS inv, count(DISTINCT ts.payout_id) FILTER (WHERE po.status IN ('on_hold', 'pending', 'approved')) AS pay
    FROM timesheets ts LEFT JOIN invoices i ON i.id = ts.invoice_id LEFT JOIN payouts po ON po.id = ts.payout_id WHERE ts.placement_id = $1 AND ts.period_start >= $2`, [placementId, from]);
  const parts = [Number(drafts?.inv) && `${drafts.inv} draft invoice${Number(drafts.inv) > 1 ? 's' : ''}`, Number(drafts?.pay) && `${drafts.pay} pending payout${Number(drafts.pay) > 1 ? 's' : ''}`].filter(Boolean);
  return parts.length ? `${pl.full_name}: new rates apply from ${from.slice(0, 7)}. ${parts.join(' and ')} for those months still use the old rates: delete and run them again.` : null;
}

/** What the client page shows besides the stored fields: names, numbering previews and a few totals. */
async function clientDetails(c: any, requirements: any[], placements: any[], invoices: any[]) {
  const plain = { query: async (t: string, p: any[]) => { const rows = await q(t, p); return { rows, rowCount: rows.length }; } };
  const fy = financialYear(new Date());
  const [am, tpl, inv, offer] = await Promise.all([
    c.account_manager_id ? one('SELECT name, email FROM users WHERE id = $1', [c.account_manager_id]) : null,
    one(`SELECT name, is_master FROM invoice_templates WHERE id = coalesce($1, (SELECT id FROM invoice_templates WHERE is_master LIMIT 1))`, [c.invoice_template_id ?? null]),
    nextInvoiceNumber(plain, await getSettings(), fy, c).catch(() => null),
    peekOfferRef(c).catch(() => null),
  ]);
  const thisFy = invoices.filter((i) => i.fy === fy && i.status !== 'cancelled' && i.status !== 'draft');
  return {
    account_manager: am, invoice_template: tpl ? { name: tpl.name, master: !c.invoice_template_id } : null,
    state: c.state_code ? GST_STATES[String(c.state_code).padStart(2, '0')] ?? null : null,
    next_invoice_number: inv?.number ?? null, next_offer_ref: offer, fy,
    stats: {
      open_requirements: requirements.filter((r) => ['open', 'on_hold'].includes(r.status)).length,
      active_contractors: placements.filter((p) => p.status === 'active').length,
      upcoming_contractors: placements.filter((p) => p.status === 'upcoming').length,
      billed_this_fy: thisFy.reduce((t, i) => t + Number(i.total ?? 0), 0),
      outstanding: invoices.filter((i) => !['draft', 'cancelled', 'paid'].includes(i.status)).reduce((t, i) => t + Math.max(0, Number(i.total ?? 0) - Number(i.amount_received ?? 0) - Number(i.tds_received ?? 0)), 0),
      last_invoice: invoices.find((i) => i.status !== 'draft') ? { number: invoices.find((i) => i.status !== 'draft').number, date: invoices.find((i) => i.status !== 'draft').issue_date } : null,
    },
  };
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
      q(`SELECT ct.*, coalesce((SELECT json_agg(rc ORDER BY rc.role) FROM rate_cards rc WHERE rc.contract_id = ct.id), '[]') AS rate_cards,
          coalesce((SELECT json_agg(x ORDER BY x.created_at DESC) FROM (SELECT e.*, u.name AS by_name FROM contract_extensions e LEFT JOIN users u ON u.id = e.created_by WHERE e.contract_id = ct.id) x), '[]') AS extensions,
          coalesce((SELECT json_agg(json_build_object('id', d.id, 'kind', d.kind, 'title', d.title, 'filename', d.filename, 'size_bytes', d.size_bytes, 'valid_from', d.valid_from, 'valid_to', d.valid_to, 'extension_id', d.extension_id, 'created_at', d.created_at) ORDER BY d.created_at DESC) FROM contract_documents d WHERE d.contract_id = ct.id), '[]') AS documents
        FROM contracts ct WHERE client_id = $1 ORDER BY ct.sort_order NULLS LAST, ct.id`, [id]),
      q('SELECT * FROM requirements WHERE client_id = $1 ORDER BY id DESC', [id]),
      q(`SELECT pl.*, p.full_name, k.name AS contract_name,
          (SELECT json_build_object('id', o.id, 'ref_no', o.ref_no, 'status', o.status) FROM offer_letters o
            WHERE o.placement_id = pl.id OR (pl.submission_id IS NOT NULL AND o.submission_id = pl.submission_id) ORDER BY o.issued_at DESC LIMIT 1) AS offer,
          (SELECT count(*)::int FROM placement_rate_changes rc WHERE rc.placement_id = pl.id) AS rate_changes,
          (SELECT to_char(max(rc.effective_from), 'YYYY-MM') FROM placement_rate_changes rc WHERE rc.placement_id = pl.id) AS last_rate_change
        FROM placements pl JOIN persons p ON p.id = pl.person_id LEFT JOIN contracts k ON k.id = pl.contract_id WHERE pl.client_id = $1 ORDER BY pl.start_date DESC`, [id]),
      q('SELECT * FROM invoices WHERE client_id = $1 ORDER BY issue_date DESC', [id]),
      selectedPool(id),
    ]);
    return { client, contacts, contracts, requirements, placements, invoices, selected, details: await clientDetails(client, requirements, placements, invoices) };
  });

  /** Name, address, state and status of a GSTIN from the GST system (needs the e-invoice API connection). */
  app.get('/gstin/:gstin', { preHandler: canEdit }, async (req, reply) => {
    const g = String((req.params as any).gstin ?? '').trim().toUpperCase();
    const bad = gstinProblem(g);
    if (bad) return reply.code(400).send({ error: bad });
    if (!irpConfigured()) return reply.code(400).send({ error: 'GSTIN lookup needs the e-invoice API connection (Settings → e-Invoicing)' });
    try { const { raw, ...d } = await gstinDetails(g); return d; }
    catch (e: any) { return reply.code(e instanceof IrpApiError && e.kind === 'network' ? 503 : 400).send({ error: e.message }); }
  });
  app.post('/clients', { preHandler: canEdit }, async (req, reply) => {
    const body = withState(pick(req.body, CLIENT_FIELDS));
    const bad = await clientCodeProblem(body); if (bad) return reply.code(400).send({ error: bad });
    if (body.invoice_start_seq) body.invoice_start_fy = financialYear(new Date());
    if (body.offer_start_seq) body.offer_start_fy = financialYear(new Date());
    return insert('clients', body);
  });
  app.patch('/clients/:id', { preHandler: canEdit }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const patch = withState(pick(req.body, CLIENT_FIELDS));
    const bad = await clientCodeProblem(patch, id); if (bad) return reply.code(400).send({ error: bad });
    if (patch.offer_start_seq !== undefined) {
      const cur = await one('SELECT offer_start_seq FROM clients WHERE id = $1', [id]);
      if (Number(cur?.offer_start_seq ?? 0) !== Number(patch.offer_start_seq ?? 0)) patch.offer_start_fy = patch.offer_start_seq ? financialYear(new Date()) : null;
    }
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
    for (const k of ['paid_leave_per_month', 'leave_carry_max'] as const) if (fields[k] != null) {
      const v = Number(fields[k]);
      if (!Number.isFinite(v) || v < 0 || v > 31 * (k === 'leave_carry_max' ? 12 : 1)) return reply.code(400).send({ error: k === 'paid_leave_per_month' ? 'Paid leave per month must be between 0 and 31 days' : 'The accumulation cap must be 0 or more days' });
      fields[k] = v;
    }
    if ('leave_carry_forward' in fields) fields.leave_carry_forward = fields.leave_carry_forward !== false && fields.leave_carry_forward !== 'false';
    // DOJ, client employee ID and the leave balance carried in, for contractors already on the contract
    const edits: any[] = Array.isArray(b.contractors?.update) ? b.contractors.update : [];
    for (const e of edits) {
      if (e.start_date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(e.start_date))) return reply.code(400).send({ error: 'Date of joining must be a date' });
      if (e.leave_opening_balance != null && e.leave_opening_balance !== '' && (!Number.isFinite(Number(e.leave_opening_balance)) || Number(e.leave_opening_balance) < 0)) return reply.code(400).send({ error: 'Accumulated paid leave must be 0 or more days' });
      for (const k of ['bill_rate', 'pay_rate']) if (e[k] !== undefined && !(Number(e[k]) > 0)) return reply.code(400).send({ error: `${k === 'bill_rate' ? 'Bill' : 'Pay'} rate must be more than 0` });
      if (e.rate_unit !== undefined && !['month', 'hour'].includes(e.rate_unit)) return reply.code(400).send({ error: 'Rate unit is month or hour' });
      if (e.end_date !== undefined && e.end_date !== null && e.end_date !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(String(e.end_date))) return reply.code(400).send({ error: 'End date must be a date' });
      if (e.role_title !== undefined && !String(e.role_title).trim()) return reply.code(400).send({ error: 'Role can’t be empty' });
      if (e.rates_from !== undefined && e.rates_from !== null && !/^\d{4}-\d{2}$/.test(String(e.rates_from))) return reply.code(400).send({ error: 'Choose the month the new rates apply from' });
    }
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
          const sub = await one(`SELECT s.*, coalesce(s.bill_rate, r.bill_rate) AS bid_rate, r.client_id, r.title, p.full_name FROM submissions s JOIN requirements r ON r.id = s.requirement_id JOIN persons p ON p.id = s.person_id WHERE s.id = $1`, [Number(a.submission_id)]);
          if (!sub) throw new Error('One of the selected candidates no longer exists: reload the page');
          if (sub.client_id !== clientId) throw new Error(`${sub.full_name} was selected by another client`);
          if (!['selected', 'offered'].includes(sub.stage)) throw new Error(`${sub.full_name} is at "${String(sub.stage).replace('_', ' ')}" for ${sub.title}: only selected candidates can be assigned`);
          if (await one('SELECT 1 FROM placements WHERE submission_id = $1', [sub.id])) throw new Error(`${sub.full_name} is already assigned for ${sub.title}`);
          a.person_id = sub.person_id;
          a.margin_approved = !!sub.margin_approved_by;
          if (a.bill_rate == null || a.bill_rate === '' || Number.isNaN(Number(a.bill_rate))) a.bill_rate = sub.bid_rate; // the rate bid for this candidate
        }
        const person = await checkDirectPlacement({ rate_unit: billing === 'hourly' ? 'hour' : 'month', ...a }, clientId, id ?? null);
        if (seen.has(person.id)) throw new Error(`${person.full_name} is in the list twice`);
        seen.add(person.id);
        const unitOf = a.rate_unit || (billing === 'hourly' ? 'hour' : 'month');
        const m = marginPct(Number(a.bill_rate), unitOf, Number(a.pay_rate), unitOf);
        if (m !== null && m < settings.min_margin_pct && !a.margin_approved && !canApprove) throw new Error(`${person.full_name}: margin ${m}% is below the ${settings.min_margin_pct}% minimum. An account manager has to approve it (or assign them).`);
      }
      // rate changes for contractors already on the contract: same margin rule as adding them
      for (const e of edits) {
        if (e.bill_rate === undefined && e.pay_rate === undefined && e.rate_unit === undefined) continue;
        const pl = await one('SELECT pl.*, p.full_name FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.id = $1', [Number(e.id)]);
        if (!pl || pl.client_id !== clientId) continue;
        const bill = Number(e.bill_rate ?? pl.bill_rate), pay = Number(e.pay_rate ?? pl.pay_rate), unit = e.rate_unit ?? pl.rate_unit;
        if (bill === Number(pl.bill_rate) && pay === Number(pl.pay_rate) && unit === pl.rate_unit) continue;
        const m = marginPct(bill, unit, pay, unit);
        if (m !== null && m < settings.min_margin_pct && !canApprove) throw new Error(`${pl.full_name}: margin ${m}% is below the ${settings.min_margin_pct}% minimum. An account manager has to approve this rate change.`);
        const from = String(e.rates_from ?? new Date().toISOString().slice(0, 7));
        const last = await one('SELECT max(effective_from) AS d FROM placement_rate_changes WHERE placement_id = $1', [pl.id]);
        if (last?.d && `${from}-01` < new Date(last.d).toISOString().slice(0, 10)) throw new Error(`${pl.full_name}: a rate change from ${new Date(last.d).toISOString().slice(0, 7)} is already recorded; the new one must start in that month or later`);
      }
      for (const pid of [...link, ...unlink]) {
        const pl = await one('SELECT pl.client_id, p.full_name FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.id = $1', [pid]);
        if (!pl) throw new Error('One of the assignments no longer exists: reload the page');
        if (pl.client_id !== clientId) throw new Error(`${pl.full_name} works for another client`);
      }
    } catch (e: any) { return reply.code(400).send({ error: e.message }); }
    if (id) delete (fields as any).client_id; // a contract stays with its client
    const contract = (id ? (Object.keys(fields).length ? await update('contracts', id, fields) : current) : await insert('contracts', { ...fields, client_id: clientId, sort_order: Number((await one('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM contracts WHERE client_id = $1', [clientId]))!.n) }))!;
    const rateNotes: string[] = [];
    for (const e of edits) {
      const pl = await one('SELECT id, client_id FROM placements WHERE id = $1', [Number(e.id)]);
      if (!pl || pl.client_id !== clientId) continue;
      const patch: any = {};
      if (e.start_date !== undefined) patch.start_date = e.start_date;
      if (e.client_employee_ref !== undefined) patch.client_employee_ref = String(e.client_employee_ref ?? '').trim().slice(0, 60) || null;
      if (e.leave_opening_balance !== undefined) patch.leave_opening_balance = e.leave_opening_balance === '' || e.leave_opening_balance == null ? null : Number(e.leave_opening_balance);
      if (e.leave_opening_month !== undefined) patch.leave_opening_month = e.leave_opening_month ? `${String(e.leave_opening_month).slice(0, 7)}-01` : null;
      if (e.role_title !== undefined) patch.role_title = String(e.role_title).trim().slice(0, 200);
      if (e.end_date !== undefined) patch.end_date = e.end_date || null;
      const note = await applyRateChange(pl.id, e, req.user?.id);
      if (note) rateNotes.push(note);
      if (Object.keys(patch).length) { await protectBeforeMasterUpdate('placement', pl.id, patch); await update('placements', pl.id, patch); }
    }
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
        client_employee_ref: a.client_employee_ref, leave_opening_balance: a.leave_opening_balance, leave_opening_month: a.leave_opening_month,
      }));
    }
    // the leave accounts follow a new policy, a new opening balance or a new joining date
    const policyChanged = id && ['paid_leave_per_month', 'leave_carry_forward', 'leave_carry_max'].some((k) => k in fields && String(fields[k] ?? '') !== String(current?.[k] ?? ''));
    const refresh = new Set<number>(edits.filter((e) => e.leave_opening_balance !== undefined || e.leave_opening_month !== undefined || e.start_date !== undefined).map((e) => Number(e.id)));
    if (policyChanged) for (const r of await q('SELECT id FROM placements WHERE contract_id = $1', [contract.id])) refresh.add(r.id);
    for (const pid of refresh) await refreshLaterMonths(pid, '0000-00');
    const reqIds = [...new Set(created.map((p: any) => p.requirement_id).filter(Boolean))];
    if (reqIds.length) await q('UPDATE requirements SET contract_id = $1 WHERE id = ANY($2) AND contract_id IS NULL', [contract.id, reqIds]);
    return { ...contract, contractors: { added: created.length, linked: link.length, unlinked: unlink.length, updated: edits.length, added_ids: created.map((p: any) => p.id) }, rate_notes: rateNotes };
  };
  app.post('/contracts', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => saveContract(req, reply));

  /**
   * Extend a contract: new end date (and PO, if the client issued a new one). Contractors whose assignment ended with
   * the contract can be extended with it. The previous end date and PO are kept in the contract's history.
   */
  app.post('/contracts/:id/extend', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body ?? {}) as any;
    const k = await one('SELECT * FROM contracts WHERE id = $1', [id]);
    if (!k) return reply.code(404).send({ error: 'Not found' });
    const newEnd = String(b.new_end ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newEnd)) return reply.code(400).send({ error: 'Choose the new end date' });
    if (k.end_date && newEnd <= String(k.end_date).slice(0, 10)) return reply.code(400).send({ error: `The new end date must be after the current one (${String(k.end_date).slice(0, 10)})` });
    if (k.start_date && newEnd < String(k.start_date).slice(0, 10)) return reply.code(400).send({ error: 'The new end date is before the contract starts' });
    const po = b.po_number != null && String(b.po_number).trim() ? String(b.po_number).trim().slice(0, 80) : null;
    const ext = await tx(async (c) => {
      let extended = 0;
      if (b.extend_contractors !== false) {
        // assignments that ended when the contract did (or had no end) move to the new end date
        const r = k.end_date ? await c.query(`UPDATE placements SET end_date = $2::date, status = CASE WHEN status = 'ended' THEN 'active' ELSE status END
          WHERE contract_id = $1 AND end_date = $3::date`, [id, newEnd, k.end_date]) : { rowCount: 0 };
        extended = r.rowCount ?? 0;
      }
      await c.query('UPDATE contracts SET end_date = $2, po_number = coalesce($3, po_number) WHERE id = $1', [id, newEnd, po]);
      return (await c.query(`INSERT INTO contract_extensions (contract_id, previous_end, new_end, previous_po, po_number, note, placements_extended, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [id, k.end_date, newEnd, k.po_number, po, b.note ? String(b.note).slice(0, 1000) : null, extended, req.user?.id ?? null])).rows[0];
    });
    return ext;
  });

  /** SoW and other contract documents: upload (multipart: file, kind, title, valid_from, valid_to, extension_id), list, download, delete. */
  app.post('/contracts/:id/documents', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => {
    const id = Number((req.params as any).id);
    if (!(await one('SELECT 1 FROM contracts WHERE id = $1', [id]))) return reply.code(404).send({ error: 'Not found' });
    const f: Record<string, string> = {}; let filename = '', buf: Buffer | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'file') { filename = part.filename; buf = await part.toBuffer(); } else f[part.fieldname] = String((part as any).value ?? '');
    }
    if (!buf || !filename) return reply.code(400).send({ error: 'Choose a file' });
    if (buf.length > 25 * 1024 * 1024) return reply.code(400).send({ error: 'The file is larger than 25 MB' });
    const kind = ['sow', 'msa', 'po', 'amendment', 'other'].includes(f.kind) ? f.kind : 'sow';
    const date = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const ext = f.extension_id ? await one('SELECT id FROM contract_extensions WHERE id = $1 AND contract_id = $2', [Number(f.extension_id), id]) : null;
    const path = await saveFile(`contracts/${id}`, filename, buf);
    return insert('contract_documents', { contract_id: id, extension_id: ext?.id ?? null, kind, title: f.title?.trim().slice(0, 200) || null, filename, storage_path: path, size_bytes: buf.length,
      valid_from: date(f.valid_from), valid_to: date(f.valid_to), uploaded_by: req.user?.id ?? null });
  });
  app.get('/contracts/:id/documents/:doc/file', async (req, reply) => {
    const p = req.params as any;
    const d = await one('SELECT * FROM contract_documents WHERE id = $1 AND contract_id = $2', [Number(p.doc), Number(p.id)]);
    if (!d) return reply.code(404).send({ error: 'Not found' });
    const name = d.filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    return reply.header('content-type', mimeFromName(d.filename)).header('content-disposition', `${(req.query as any).download ? 'attachment' : 'inline'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(d.filename)}`).send(await readFile(d.storage_path));
  });
  app.delete('/contracts/:id/documents/:doc', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => {
    const p = req.params as any;
    const d = await one('DELETE FROM contract_documents WHERE id = $1 AND contract_id = $2 RETURNING storage_path', [Number(p.doc), Number(p.id)]);
    if (!d) return reply.code(404).send({ error: 'Not found' });
    await deleteFile(d.storage_path).catch(() => {});
    return { ok: true };
  });
  app.patch('/contracts/:id', { preHandler: roles('account_manager', 'finance', 'hr_ops') }, async (req, reply) => saveContract(req, reply, Number((req.params as any).id)));

  app.post('/rate-cards', { preHandler: roles('account_manager', 'finance') }, async (req) => insert('rate_cards', pick(req.body, RATE_FIELDS)));
  app.patch('/rate-cards/:id', { preHandler: roles('account_manager', 'finance') }, async (req, reply) => {
    const b = pick(req.body, RATE_FIELDS.filter((k: string) => k !== 'contract_id'));
    if (b.bill_rate !== undefined && !(Number(b.bill_rate) > 0)) return reply.code(400).send({ error: 'Bill rate must be more than 0' });
    if (b.role !== undefined && !String(b.role).trim()) return reply.code(400).send({ error: 'Role can’t be empty' });
    return (await update('rate_cards', Number((req.params as any).id), b)) ?? reply.code(404).send({ error: 'Not found' });
  });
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
  if (b.offer_start_seq !== undefined && b.offer_start_seq !== null && (!Number.isInteger(b.offer_start_seq) || b.offer_start_seq < 1)) return 'Offer letter starting number must be a whole number, 1 or more';
  return null;
}
