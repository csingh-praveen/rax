import type { FastifyInstance } from 'fastify';
import { q, one, insert, update } from '../db/index.js';
import { roles } from '../lib/auth.js';

const CLIENT_FIELDS = ['name', 'legal_name', 'gstin', 'pan', 'state_code', 'billing_address', 'payment_terms_days', 'currency', 'stage', 'account_manager_id', 'notes', 'invoice_template_id', 'invoice_grouping', 'gst_supply_type', 'billing_city', 'billing_pincode'];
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
  return out;
};
const canEdit = roles('account_manager');

export default async function crmRoutes(app: FastifyInstance) {
  app.get('/clients', async () => q(`SELECT c.*, u.name AS account_manager,
      (SELECT count(*) FROM requirements r WHERE r.client_id = c.id AND r.status NOT IN ('filled','cancelled')) AS open_requirements,
      (SELECT count(*) FROM placements pl WHERE pl.client_id = c.id AND pl.status = 'active') AS active_contractors,
      (SELECT coalesce(sum(total - amount_received - tds_received),0) FROM invoices i WHERE i.client_id = c.id AND i.status IN ('issued','part_paid')) AS outstanding
    FROM clients c LEFT JOIN users u ON u.id = c.account_manager_id ORDER BY c.name`));

  app.get('/clients/:id', async (req, reply) => {
    const id = Number((req.params as any).id);
    const client = await one('SELECT * FROM clients WHERE id = $1', [id]);
    if (!client) return reply.code(404).send({ error: 'Client not found' });
    const [contacts, contracts, requirements, placements, invoices] = await Promise.all([
      q('SELECT * FROM contacts WHERE client_id = $1 ORDER BY name', [id]),
      q(`SELECT ct.*, coalesce((SELECT json_agg(rc ORDER BY rc.role) FROM rate_cards rc WHERE rc.contract_id = ct.id), '[]') AS rate_cards FROM contracts ct WHERE client_id = $1 ORDER BY id DESC`, [id]),
      q('SELECT * FROM requirements WHERE client_id = $1 ORDER BY id DESC', [id]),
      q('SELECT pl.*, p.full_name FROM placements pl JOIN persons p ON p.id = pl.person_id WHERE pl.client_id = $1 ORDER BY pl.start_date DESC', [id]),
      q('SELECT * FROM invoices WHERE client_id = $1 ORDER BY issue_date DESC', [id]),
    ]);
    return { client, contacts, contracts, requirements, placements, invoices };
  });

  app.post('/clients', { preHandler: canEdit }, async (req) => insert('clients', withState(pick(req.body, CLIENT_FIELDS))));
  app.patch('/clients/:id', { preHandler: canEdit }, async (req) => update('clients', Number((req.params as any).id), withState(pick(req.body, CLIENT_FIELDS))));

  app.post('/contacts', { preHandler: roles('account_manager', 'recruiter') }, async (req) => insert('contacts', pick(req.body, CONTACT_FIELDS)));
  app.patch('/contacts/:id', { preHandler: roles('account_manager', 'recruiter') }, async (req) => update('contacts', Number((req.params as any).id), pick(req.body, CONTACT_FIELDS)));
  app.delete('/contacts/:id', { preHandler: canEdit }, async (req) => { await q('DELETE FROM contacts WHERE id = $1', [Number((req.params as any).id)]); return { ok: true }; });

  app.post('/contracts', { preHandler: roles('account_manager', 'finance') }, async (req) => insert('contracts', pick(req.body, CONTRACT_FIELDS)));
  app.patch('/contracts/:id', { preHandler: roles('account_manager', 'finance') }, async (req) => update('contracts', Number((req.params as any).id), pick(req.body, CONTRACT_FIELDS)));

  app.post('/rate-cards', { preHandler: roles('account_manager', 'finance') }, async (req) => insert('rate_cards', pick(req.body, RATE_FIELDS)));
  app.delete('/rate-cards/:id', { preHandler: roles('account_manager', 'finance') }, async (req) => { await q('DELETE FROM rate_cards WHERE id = $1', [Number((req.params as any).id)]); return { ok: true }; });
}
