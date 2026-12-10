import { q, one, insert, update, tx } from '../db/index.js';
import { getSettings } from './settings.js';
import { sendMessage, notifyPerson } from './messaging.js';
import { decrypt } from './crypto.js';
import { periodLabel } from './hr.js';
import { qrDataUrl } from './einvoice.js';

const r2 = (n: number) => Math.round(n * 100) / 100;
export const inr = (n: number) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Intra-state supply -> CGST + SGST; inter-state -> IGST. State code = first two digits of GSTIN.
 *  SEZ and exports are always inter-state (IGST), and nil when supplied under LUT (without payment of tax). */
export function gstSplit(subtotal: number, clientState: string | null, companyState: string, rate: number, supplyType = 'B2B') {
  if (supplyType === 'SEZWOP' || supplyType === 'EXPWOP') return { cgst: 0, sgst: 0, igst: 0 };
  const tax = r2(subtotal * rate / 100);
  if (supplyType !== 'B2B' && supplyType !== 'DEXP') return { cgst: 0, sgst: 0, igst: tax };
  if (clientState && clientState === companyState) return { cgst: r2(tax / 2), sgst: r2(tax - r2(tax / 2)), igst: 0 };
  return { cgst: 0, sgst: 0, igst: tax };
}

export function financialYear(d: Date) {
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const start = m >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Billing amount for one approved timesheet at a given rate. */
export function timesheetLines(ts: any, pl: any, rate: number, otMultiplier = 1.5) {
  if (pl.rate_unit === 'hour') {
    const lines = [{ description: `${pl.full_name} – ${pl.role_title} – ${periodLabel(ts.period_start)}`, qty: Number(ts.hours), unit: 'hours', rate, amount: r2(Number(ts.hours) * rate), kind: 'base' }];
    if (Number(ts.ot_hours) > 0) lines.push({ description: `${pl.full_name} – overtime – ${periodLabel(ts.period_start)}`, qty: Number(ts.ot_hours), unit: 'hours', rate: r2(rate * otMultiplier), amount: r2(Number(ts.ot_hours) * rate * otMultiplier), kind: 'overtime' });
    return lines;
  }
  const fraction = Number(ts.billable_days) > 0 ? Number(ts.days_worked) / Number(ts.billable_days) : 0;
  return [{ description: `${pl.full_name} – ${pl.role_title} – ${periodLabel(ts.period_start)} (${ts.days_worked}/${ts.billable_days} days)`, qty: r2(fraction), unit: 'month', rate, amount: r2(fraction * rate), kind: 'base' }];
}

/** Invoice number from the format in Settings, e.g. {prefix}/{fy_short}/{seq:3} -> SD/26-27/038. */
export function formatInvoiceNumber(format: string, prefix: string, fy: string, seq: number) {
  return format.replace(/\{(\w+)(?::(\d+))?\}/g, (m, k, w) => {
    if (k === 'prefix') return prefix;
    if (k === 'fy') return fy;
    if (k === 'fy_short') return fy.slice(2);
    if (k === 'seq') return String(seq).padStart(Number(w ?? 1), '0');
    return m;
  });
}

async function nextInvoiceNumber(c: any, s: any, fy: string) {
  const r = (await c.query(`SELECT coalesce(max(seq), 0) AS m, count(*) FILTER (WHERE seq IS NULL AND number LIKE $2) AS legacy FROM invoices WHERE fy = $1 OR (fy IS NULL AND number LIKE $2)`, [fy, `%${fy.slice(2)}%`])).rows[0];
  let seq = Math.max(Number(r.m), Number(r.legacy)) + 1;
  if (s.invoice_next_seq && Number(s.invoice_next_seq) > seq) seq = Number(s.invoice_next_seq);
  for (;;) {
    const number = formatInvoiceNumber(s.invoice_number_format || '{prefix}/{fy}/{seq:4}', s.invoice_prefix, fy, seq);
    if (!(await c.query('SELECT 1 FROM invoices WHERE number = $1', [number])).rowCount) return { number, seq };
    seq++;
  }
}

/** Draft invoices for every approved, un-invoiced timesheet in the period: one per contractor (default) or per client + PO. */
export async function runInvoices(periodStart: string, periodEnd: string, clientId?: number, issueDate = new Date()) {
  const s = await getSettings();
  const rows = await q(`SELECT ts.*, pl.client_id, pl.rate_unit, pl.bill_rate, pl.role_title, p.full_name, coalesce(ct.po_number, '') AS po,
      coalesce(ct.ot_multiplier, 1.5) AS ot_multiplier, c.state_code, c.gstin, c.payment_terms_days, c.invoice_grouping, c.gst_supply_type
    FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id
    JOIN clients c ON c.id = pl.client_id LEFT JOIN contracts ct ON ct.id = pl.contract_id
    WHERE ts.status = 'approved' AND ts.invoice_id IS NULL AND ts.period_start >= $1 AND ts.period_end <= $2 ${clientId ? 'AND pl.client_id = $3' : ''}
    ORDER BY pl.client_id, p.full_name`, clientId ? [periodStart, periodEnd, clientId] : [periodStart, periodEnd]);
  const groups = new Map<string, any[]>();
  for (const r of rows) { const k = `${r.client_id}|${r.po}|${(r.invoice_grouping ?? s.invoice_grouping) === 'per_po' ? '' : r.placement_id}`; groups.set(k, [...(groups.get(k) ?? []), r]); }

  const created = [];
  for (const items of groups.values()) {
    const first = items[0];
    const inv = await tx(async (c) => {
      const fy = financialYear(issueDate);
      const { number, seq } = await nextInvoiceNumber(c, s, fy);
      const lines = items.flatMap((ts) => timesheetLines(ts, ts, Number(ts.bill_rate), Number(ts.ot_multiplier)).map((l) => ({ ...l, timesheet_id: ts.id, placement_id: ts.placement_id })));
      const subtotal = r2(lines.reduce((a, l) => a + l.amount, 0));
      const clientState = first.state_code ?? (first.gstin ? String(first.gstin).slice(0, 2) : null);
      const g = gstSplit(subtotal, clientState, s.company_state_code, s.gst_rate, first.gst_supply_type ?? 'B2B');
      const total = r2(subtotal + g.cgst + g.sgst + g.igst);
      const due = new Date(issueDate.getTime() + Number(first.payment_terms_days) * 864e5);
      const inv = (await c.query(`INSERT INTO invoices (number, client_id, period_start, period_end, issue_date, due_date, po_number, subtotal, cgst, sgst, igst, total, fy, seq)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [number, first.client_id, periodStart, periodEnd, issueDate.toISOString().slice(0, 10), due.toISOString().slice(0, 10), first.po || null, subtotal, g.cgst, g.sgst, g.igst, total, fy, seq])).rows[0];
      for (const l of lines) {
        await c.query(`INSERT INTO invoice_lines (invoice_id, timesheet_id, placement_id, description, qty, unit, rate, amount, kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [inv.id, l.timesheet_id, l.placement_id, l.description, l.qty, l.unit, l.rate, l.amount, l.kind]);
      }
      await c.query(`UPDATE timesheets SET invoice_id = $1 WHERE id = ANY($2)`, [inv.id, items.map((i) => i.id)]);
      await c.query(`UPDATE payouts SET invoice_id = $1 WHERE timesheet_id = ANY($2)`, [inv.id, items.map((i) => i.id)]);
      return inv;
    });
    created.push(inv);
  }
  return created;
}

export async function recordPayment(invoiceId: number, amount: number, tdsAmount = 0, paidOn?: string, reference?: string) {
  const inv = await one('SELECT * FROM invoices WHERE id = $1', [invoiceId]);
  if (!inv) throw new Error('invoice not found');
  if (inv.status === 'cancelled') throw new Error('invoice is cancelled');
  await insert('payments', { invoice_id: invoiceId, amount, tds_amount: tdsAmount, paid_on: paidOn, reference });
  const received = r2(Number(inv.amount_received) + amount), tds = r2(Number(inv.tds_received) + tdsAmount);
  const paid = received + tds >= Number(inv.total) - 1;
  const updated = await update('invoices', invoiceId, { amount_received: received, tds_received: tds, status: paid ? 'paid' : 'part_paid' });
  // pay-when-paid: release contractor payouts for this invoice
  if (paid) await q(`UPDATE payouts SET status = 'pending' WHERE status = 'on_hold' AND (invoice_id = $1 OR timesheet_id IN (SELECT id FROM timesheets WHERE invoice_id = $1))`, [invoiceId]);
  return updated;
}

/** Contractor payouts for approved timesheets at the pay rate, TDS deducted. */
export async function runPayouts(periodStart: string, periodEnd: string) {
  const rows = await q(`SELECT ts.*, pl.person_id, pl.rate_unit, pl.pay_rate, pl.role_title, pl.payout_policy, pl.tds_pct, p.full_name,
      coalesce(ct.ot_multiplier, 1.5) AS ot_multiplier, inv.status AS invoice_status
    FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id
    LEFT JOIN contracts ct ON ct.id = pl.contract_id LEFT JOIN invoices inv ON inv.id = ts.invoice_id
    WHERE ts.status = 'approved' AND ts.payout_id IS NULL AND ts.period_start >= $1 AND ts.period_end <= $2`, [periodStart, periodEnd]);
  const created = [];
  for (const ts of rows) {
    const gross = r2(timesheetLines(ts, ts, Number(ts.pay_rate), Number(ts.ot_multiplier)).reduce((a, l) => a + l.amount, 0));
    const tds = r2(gross * Number(ts.tds_pct) / 100);
    const held = ts.payout_policy === 'pay_when_paid' && ts.invoice_status !== 'paid';
    const p = await insert('payouts', { person_id: ts.person_id, placement_id: ts.placement_id, timesheet_id: ts.id, invoice_id: ts.invoice_id, gross, tds_pct: ts.tds_pct, tds, net: r2(gross - tds), status: held ? 'on_hold' : 'pending' });
    await update('timesheets', ts.id, { payout_id: p.id });
    created.push(p);
  }
  return created;
}

export async function markPayoutPaid(id: number, reference: string, paidOn?: string) {
  const p = await one(`SELECT po.*, ts.period_start FROM payouts po LEFT JOIN timesheets ts ON ts.id = po.timesheet_id WHERE po.id = $1`, [id]);
  if (!p) throw new Error('payout not found');
  if (p.status === 'on_hold') throw new Error('Payout is on hold until the client pays (pay-when-paid)');
  const out = await update('payouts', id, { status: 'paid', reference, paid_on: paidOn ?? new Date().toISOString().slice(0, 10) });
  const person = await one('SELECT * FROM persons WHERE id = $1', [p.person_id]);
  if (person) await notifyPerson(person, 'payout_remittance', { name: person.full_name.split(' ')[0], amount: inr(p.net), gross: inr(p.gross), tds: inr(p.tds), period: p.period_start ? periodLabel(p.period_start) : '', reference }, { type: 'payout', id }, ['whatsapp', 'email']);
  return out;
}

/** Bank bulk-payment CSV for approved payouts (generic format: adapt columns to your bank). */
export async function payoutBankCsv(ids?: number[]) {
  const rows = await q(`SELECT po.*, p.full_name, b.account_name, b.account_number_enc, b.ifsc, b.bank_name FROM payouts po
    JOIN persons p ON p.id = po.person_id LEFT JOIN contractor_bank_accounts b ON b.person_id = po.person_id
    WHERE po.status = 'approved' ${ids?.length ? 'AND po.id = ANY($1)' : ''} ORDER BY po.id`, ids?.length ? [ids] : []);
  const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Payout ID', 'Beneficiary Name', 'Account Number', 'IFSC', 'Bank', 'Amount', 'Narration'].join(',')];
  for (const r of rows) lines.push([r.id, r.account_name ?? r.full_name, r.account_number_enc ? decrypt(r.account_number_enc) : 'MISSING', r.ifsc ?? 'MISSING', r.bank_name ?? '', Number(r.net).toFixed(2), `RAX payout ${r.id}`].map(esc).join(','));
  return { csv: lines.join('\n'), count: rows.length, missingBank: rows.filter((r) => !r.account_number_enc).map((r) => r.full_name) };
}

export async function ageing(today = new Date()) {
  const rows = await q(`SELECT i.*, c.name AS client FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.status IN ('issued','part_paid')`);
  const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 };
  const items = rows.map((r) => {
    const outstanding = r2(Number(r.total) - Number(r.amount_received) - Number(r.tds_received));
    const late = Math.floor((today.getTime() - new Date(r.due_date + 'T00:00:00Z').getTime()) / 864e5);
    const b = late <= 0 ? 'current' : late <= 30 ? 'd1_30' : late <= 60 ? 'd31_60' : late <= 90 ? 'd61_90' : 'd90_plus';
    (buckets as any)[b] = r2((buckets as any)[b] + outstanding);
    return { id: r.id, number: r.number, client: r.client, due_date: r.due_date, total: r.total, outstanding, days_late: Math.max(0, late), bucket: b };
  });
  return { buckets, items };
}

export async function sendInvoiceReminder(invoiceId: number) {
  const inv = await one(`SELECT i.*, c.name AS client FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [invoiceId]);
  if (!inv) throw new Error('invoice not found');
  const ap = await one(`SELECT * FROM contacts WHERE client_id = $1 AND role = 'finance' AND email IS NOT NULL ORDER BY id LIMIT 1`, [inv.client_id]);
  if (!ap) throw new Error('Add a finance (AP) contact with an email for this client first');
  return sendMessage({ channel: 'email', template: 'invoice_reminder', to: ap.email, refType: 'invoice', refId: invoiceId, vars: { name: ap.name, number: inv.number, amount: inr(Number(inv.total) - Number(inv.amount_received) - Number(inv.tds_received)), due: inv.due_date } });
}

export async function invoiceHtml(id: number) {
  const s = await getSettings();
  const inv = await one(`SELECT i.*, c.name AS client, c.legal_name, c.gstin, c.billing_address FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = $1`, [id]);
  if (!inv) throw new Error('invoice not found');
  const lines = await q('SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY id', [id]);
  const e = (v: any) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
  const row = (l: any) => `<tr><td>${e(l.description)}</td><td>${s.sac_code}</td><td class=n>${l.qty} ${e(l.unit)}</td><td class=n>${inr(l.rate)}</td><td class=n>${inr(l.amount)}</td></tr>`;
  const ei = inv.einv_status === 'registered' && inv.irn ? await one('SELECT signed_qr FROM invoice_einvoice WHERE invoice_id = $1', [id]) : null;
  const qr = ei?.signed_qr ? await qrDataUrl(ei.signed_qr) : null;
  const ackAt = inv.ack_date ? new Date(inv.ack_date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const einvBlock = ei ? `<div class=einv>${qr ? `<img src="${qr}" alt="e-Invoice QR code" width=150 height=150>` : ''}<div><b>e-Invoice</b><br><span class=muted>IRN</span> <span class=irn>${e(inv.irn)}</span><br><span class=muted>Ack No</span> ${e(inv.ack_no)} · <span class=muted>Ack Date</span> ${e(ackAt)}</div></div>` : '';
  const tax = inv.igst > 0 ? `<tr><td colspan=4>IGST @ ${s.gst_rate}%</td><td class=n>${inr(inv.igst)}</td></tr>`
    : `<tr><td colspan=4>CGST @ ${s.gst_rate / 2}%</td><td class=n>${inr(inv.cgst)}</td></tr><tr><td colspan=4>SGST @ ${s.gst_rate / 2}%</td><td class=n>${inr(inv.sgst)}</td></tr>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${e(inv.number)}</title><style>
  body{font:13px/1.5 system-ui,sans-serif;color:#222;max-width:820px;margin:32px auto;padding:0 24px}h1{font-size:22px;margin:0}
  table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}.n{text-align:right}
  .grid{display:flex;justify-content:space-between;gap:24px;margin-top:16px}.einv{display:flex;gap:14px;align-items:center;margin-top:14px;padding:10px;border:1px solid #ddd;border-radius:6px}.irn{font-family:monospace;font-size:11px;word-break:break-all}.muted{color:#666}.tot td{font-weight:600;border-top:2px solid #222}
  @media print{button{display:none}}</style></head><body>
  <button onclick="print()">Print / Save as PDF</button>
  <div class=grid><div><h1>Tax Invoice</h1><div class=muted>${e(inv.number)}</div></div>
  <div style="text-align:right"><b>${e(s.company_name)}</b><br>${e(s.company_address)}<br>GSTIN: ${e(s.company_gstin)}</div></div>
  ${einvBlock}
  <div class=grid><div><div class=muted>Bill to</div><b>${e(inv.legal_name ?? inv.client)}</b><br>${e(inv.billing_address)}<br>GSTIN: ${e(inv.gstin)}</div>
  <div style="text-align:right">Issue date: ${inv.issue_date}<br>Due date: ${inv.due_date}<br>Period: ${inv.period_start} to ${inv.period_end}<br>Reverse charge: No${inv.po_number ? `<br>PO: ${e(inv.po_number)}` : ''}</div></div>
  <table><thead><tr><th>Description</th><th>SAC</th><th class=n>Qty</th><th class=n>Rate</th><th class=n>Amount</th></tr></thead><tbody>
  ${lines.map(row).join('')}<tr><td colspan=4>Subtotal</td><td class=n>${inr(inv.subtotal)}</td></tr>${tax}
  <tr class=tot><td colspan=4>Total</td><td class=n>${inr(inv.total)}</td></tr></tbody></table>
  ${s.bank_account ? `<p class=muted>Bank: ${e(s.bank_name)} · A/c ${e(s.bank_account)} · IFSC ${e(s.bank_ifsc)}</p>` : ''}
  </body></html>`;
}
