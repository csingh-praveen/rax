/**
 * Editing an invoice on a page laid out like the invoice itself.
 *
 * A changed value that came from a master record (client, company settings, contractor, assignment, contract)
 * is either kept on this invoice only (invoices.overrides / invoice_lines.overrides) or written back to the master,
 * as the person editing chooses field by field. Before a master changes, e-invoices registered on the IRP keep
 * the value they were registered with, so updating a master never rewrites a registered invoice.
 */
import type pg from 'pg';
import { pool, tx } from '../db/index.js';
import { getSettings } from './settings.js';
import { fillTemplate } from './xlsxTemplate.js';
import { sheetLayout } from './sheetLayout.js';
import { listPlaceholders, particularsColumn, type TraceCell } from './xlsxTemplate.js';
import {
  FIELD_DEFS, LINE_DEFS, ADDRESS_KEYS, GST_STATES, loadInvoiceState, gstSplit, lineAmount, isoDay, monYear, r2,
  type InvoiceState, type MasterKind,
} from './invoiceData.js';
import { templateValues, templateFor, templateBytes } from './invoiceTemplate.js';
import { qrPng } from './einvoice.js';

const LOCKED: Record<string, string> = {
  paid: 'This invoice is paid. Raise a credit or debit note for any change.',
  part_paid: 'A payment is recorded against this invoice. Raise a credit or debit note for any change.',
  cancelled: 'This invoice is cancelled.',
};
export function editLock(inv: any): string | null {
  if (LOCKED[inv.status]) return LOCKED[inv.status];
  if (Number(inv.amount_received) > 0 || Number(inv.tds_received) > 0) return LOCKED.part_paid;
  if (inv.einv_status === 'registered') return 'This invoice has an e-invoice IRN, so it cannot be changed. Cancel the IRN on the IRP (within 24 hours of registration) or raise a credit note.';
  return null;
}

const MASTER_NAMES: Record<MasterKind, string> = { client: 'client', settings: 'company settings', contract: 'contract', person: 'contractor profile', placement: 'assignment' };

// ---------------------------------------------------------------- editor payload
export async function editorLayout(id: number, lineCount?: number) {
  const st = await loadInvoiceState(id);
  const t = await templateFor(st.inv.client_id);
  const bytes = await templateBytes(t);
  const { fields, lines } = templateValues(st);
  let ls = lines as Record<string, any>[];
  if (lineCount !== undefined && lineCount !== ls.length) ls = Array.from({ length: Math.max(0, lineCount) }, (_, i) => ls[i] ?? { no: i + 1 });
  const e = st.inv.einv_status === 'registered' && st.inv.irn ? (await pool.query('SELECT signed_qr FROM invoice_einvoice WHERE invoice_id = $1', [id])).rows[0] : null;
  const ack = st.inv.ack_date ? new Date(st.inv.ack_date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  Object.assign(fields, { irn: e ? st.inv.irn : '', ack_no: e ? st.inv.ack_no ?? '' : '', ack_date: e ? ack : '' });
  const einv = e?.signed_qr ? {
    images: { einvoice_qr: { png: await qrPng(e.signed_qr), inches: 1.8, name: 'e-Invoice QR' } },
    imageFallbackTopRight: ['einvoice_qr'],
    appendText: { lines: [`e-Invoice IRN: ${fields.irn}`, `Ack No: ${fields.ack_no}    Ack Date: ${fields.ack_date}`], unlessKeys: ['irn'] },
  } : {};
  const trace = new Map<string, TraceCell>();
  const filled = await fillTemplate(bytes, { fields, lines: ls, trace, ...einv });
  const layout = await sheetLayout(filled, trace);
  const first = layout.cells.filter((c) => c.line === 0 && c.tpl);
  const col = particularsColumn(first.map((c) => ({ col: c.c, text: c.tpl ?? null })));
  return { layout, particulars: first.find((c) => c.c === col)?.tpl ?? null, template: { id: t?.id ?? null, name: t?.name ?? 'Standard invoice (built-in)', placeholders: await listPlaceholders(bytes) } };
}

function fieldInfo(st: InvoiceState) {
  const out: Record<string, any> = {};
  for (const [k, def] of Object.entries(FIELD_DEFS)) {
    const info: any = { label: def.label, type: def.type, value: st.fields[k] ?? '', original: st.original[k] ?? st.fields[k] ?? '', editable: !def.derived || k === 'period_label', derived: def.derived ?? null };
    if (def.master === 'client') info.master = { kind: 'client', id: st.client.id, name: st.client.name, label: MASTER_NAMES.client };
    else if (def.master === 'settings') info.master = { kind: 'settings', id: 0, name: st.s.company_name, label: MASTER_NAMES.settings };
    else if (def.master === 'contract' && st.contract) info.master = { kind: 'contract', id: st.contract.id, name: st.contract.name, label: MASTER_NAMES.contract };
    if (def.column) info.own = true;
    info.changed = (k in st.overrides && String(st.overrides[k] ?? '') !== String(info.original ?? '')) || (def.column === 'po_number' && st.contract && (st.inv.po_number ?? '') !== (st.contract.po_number ?? ''));
    out[k] = info;
  }
  return out;
}

export async function invoiceEditor(id: number) {
  const st = await loadInvoiceState(id);
  const { layout, template, particulars } = await editorLayout(id);
  const lock = editLock(st.inv);
  const history = (await pool.query(`SELECT e.id, e.changes, e.totals_before, e.totals_after, e.created_at, u.name AS user_name FROM invoice_edits e LEFT JOIN users u ON u.id = e.user_id WHERE e.invoice_id = $1 ORDER BY e.id DESC LIMIT 20`, [id])).rows;
  return {
    invoice: { id: st.inv.id, number: st.inv.number, status: st.inv.status, einv_status: st.inv.einv_status, client_id: st.inv.client_id, client: st.client.name, subtotal: Number(st.inv.subtotal), cgst: Number(st.inv.cgst), sgst: Number(st.inv.sgst), igst: Number(st.inv.igst), total: Number(st.inv.total), edited_at: st.inv.edited_at },
    editable: !lock, lock,
    warning: !lock && st.inv.status !== 'draft' ? 'This invoice has been issued. If the client already has it, send them the corrected invoice (or raise a credit/debit note instead of changing it).' : null,
    fields: fieldInfo(st),
    lineDefs: Object.fromEntries(Object.entries(LINE_DEFS).map(([k, d]) => [k, { label: d.label, type: d.type, derived: d.derived ?? null }])),
    lines: st.lines.map((l) => ({ id: l.id, kind: l.kind, timesheet_id: l.timesheet_id, values: l.values, original: l.original, masters: Object.fromEntries(Object.entries(l.masters).map(([k, m]) => [k, m && { ...m, label: MASTER_NAMES[m.kind] }])), changed: Object.keys(l.overrides).filter((k) => k === 'description' ? false : String(l.overrides[k] ?? '') !== String(l.original[k] ?? '')).concat(l.masters.rate && Number(l.values.rate) !== Number(l.original.rate) ? ['rate'] : []) })),
    tax: { rate: Number(st.s.gst_rate), supplyType: st.supplyType, companyState: String(st.s.company_state_code), companyGstin: st.s.company_gstin ?? '', clientState: st.client.state_code ?? (st.client.gstin ? String(st.client.gstin).slice(0, 2) : null), clientGstin: st.client.gstin ?? '', intraNow: Number(st.inv.igst) === 0 && Number(st.inv.cgst) + Number(st.inv.sgst) > 0 },
    states: GST_STATES,
    layout, template, history, particulars,
  };
}

// ---------------------------------------------------------------- keeping issued invoices as sent
const CLIENT_COL_KEYS: Record<string, string[]> = { legal_name: ['client_name'], name: ['client_name'], gstin: ['client_gstin', 'client_pan'], pan: ['client_pan'], billing_address: ['client_address', ...ADDRESS_KEYS] };
const SETTINGS_KEYS = Object.entries(FIELD_DEFS).filter(([, d]) => d.master === 'settings').map(([k, d]) => ({ key: k, col: d.masterColumn! }));
const LINE_COL_KEYS: Record<string, string[]> = { full_name: ['contractor'], role_title: ['role'], start_date: ['doj'], client_employee_ref: ['emp_id'] };

/**
 * Before a master record changes, store the values it gave every e-invoice registered on the IRP, so those
 * invoices still print exactly what was registered. Other invoices follow the master, so fixing a missing
 * address or PIN in a master record also fixes the invoices waiting for e-invoicing.
 */
export async function protectIssuedInvoices(kind: MasterKind, id: number | null, columns: string[], db?: pg.PoolClient, exceptInvoice?: number) {
  const run = (sql: string, p: unknown[]) => (db ? db.query(sql, p) : pool.query(sql, p));
  // invoices registered on the IRP (IRN issued, or issued and then cancelled) are final: their print must match what was registered
  const sent = `i.einv_status IN ('registered', 'cancelled')`;
  let headerKeys: string[] = [], lineKeys: string[] = [], ids: number[] = [];
  if (kind === 'client') {
    headerKeys = [...new Set(columns.flatMap((c) => CLIENT_COL_KEYS[c] ?? []))];
    if (headerKeys.length) ids = (await run(`SELECT i.id FROM invoices i WHERE i.client_id = $1 AND ${sent}`, [id])).rows.map((r: any) => r.id);
  } else if (kind === 'settings') {
    headerKeys = SETTINGS_KEYS.filter((s) => columns.includes(s.col) || (s.key === 'company_pan' && columns.includes('company_gstin'))).map((s) => s.key);
    if (headerKeys.length) ids = (await run(`SELECT i.id FROM invoices i WHERE ${sent}`, [])).rows.map((r: any) => r.id);
  } else if (kind === 'person' || kind === 'placement') {
    lineKeys = [...new Set(columns.flatMap((c) => LINE_COL_KEYS[c] ?? []))].filter((k) => (kind === 'person' ? k === 'contractor' : k !== 'contractor'));
    if (lineKeys.length) ids = (await run(`SELECT DISTINCT i.id FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id JOIN placements pl ON pl.id = l.placement_id
      WHERE ${kind === 'person' ? 'pl.person_id' : 'pl.id'} = $1 AND ${sent}`, [id])).rows.map((r: any) => r.id);
  }
  ids = ids.filter((x) => x !== exceptInvoice);
  for (const invId of ids) {
    const st = await loadInvoiceState(invId, db);
    if (headerKeys.length) {
      const ov = { ...st.overrides };
      let changed = false;
      for (const k of headerKeys) if (!(k in ov)) { ov[k] = st.fields[k] ?? ''; changed = true; }
      if (changed) await run('UPDATE invoices SET overrides = $2 WHERE id = $1', [invId, JSON.stringify(ov)]);
    }
    if (lineKeys.length) for (const l of st.lines) {
      if (kind === 'person' ? l.person_id !== id : l.placement_id !== id) continue;
      const ov = { ...l.overrides };
      let changed = false;
      for (const k of lineKeys) if (!(k in ov)) { ov[k] = l.values[k] ?? ''; changed = true; }
      if (changed) await run('UPDATE invoice_lines SET overrides = $2 WHERE id = $1', [l.id, JSON.stringify(ov)]);
    }
  }
  return ids.length;
}

// ---------------------------------------------------------------- saving
export interface EditInput {
  fields?: Record<string, any>;
  lines?: { id?: number; values: Record<string, any> }[];
  /** what to write back to the master records: 'field:client_name', 'field:client_address' (all address lines), 'line:12:rate' */
  master?: string[];
}
interface Change { field: string; label: string; line?: number | null; lineNo?: number; from: any; to: any; scope: 'invoice' | 'master'; master?: string }

const norm = (type: string, v: any): any => {
  if (type === 'number') { if (v === '' || v === null || v === undefined) return 0; const n = Number(String(v).replace(/[,₹\s]/g, '')); if (!Number.isFinite(n)) throw new Error(`"${v}" is not a number`); return n; }
  if (type === 'date') { const s = isoDay(v ?? ''); if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`"${v}" is not a date`); return s; }
  return String(v ?? '').replace(/\r\n/g, '\n').trim();
};
const same = (a: any, b: any) => String(a ?? '') === String(b ?? '');

export async function saveInvoiceEdit(id: number, input: EditInput, userId?: number) {
  const master = new Set(input.master ?? []);
  const out = await tx(async (c) => {
    await c.query('SELECT id FROM invoices WHERE id = $1 FOR UPDATE', [id]);
    const st = await loadInvoiceState(id, c);
    const lock = editLock(st.inv);
    if (lock) throw new Error(lock);
    const s = st.s;
    const changes: Change[] = [];
    const warnings: string[] = [];
    const cols: Record<string, any> = {};
    const ov: Record<string, any> = { ...st.overrides };
    const masterOps: { kind: MasterKind; id: number; column: string; value: any; label: string; name: string }[] = [];

    // ---- header fields
    const newFields: Record<string, any> = {};
    for (const [k, raw] of Object.entries(input.fields ?? {})) {
      const def = FIELD_DEFS[k];
      if (!def || (def.derived && k !== 'period_label')) continue;
      const v = norm(def.type, raw);
      if (same(v, st.fields[k])) continue;
      newFields[k] = v;
    }
    if ('invoice_number' in newFields) {
      if (!newFields.invoice_number) throw new Error('The invoice number cannot be empty');
      if ((await c.query('SELECT 1 FROM invoices WHERE number = $1 AND id <> $2', [newFields.invoice_number, id])).rowCount) throw new Error(`Invoice number ${newFields.invoice_number} is already used by another invoice`);
    }
    for (const k of ['invoice_date', 'due_date', 'period_start', 'period_end']) if (k in newFields && !newFields[k]) throw new Error(`${FIELD_DEFS[k].label} cannot be empty`);
    const pStart = newFields.period_start ?? st.fields.period_start, pEnd = newFields.period_end ?? st.fields.period_end;
    if (pEnd < pStart) throw new Error('The billing period ends before it starts');
    if ((newFields.due_date ?? st.fields.due_date) < (newFields.invoice_date ?? st.fields.invoice_date)) warnings.push('The due date is before the invoice date.');

    const addressToMaster = master.has('field:client_address') || ADDRESS_KEYS.some((k) => master.has(`field:${k}`));
    for (const [k, v] of Object.entries(newFields)) {
      const def = FIELD_DEFS[k];
      const toMaster = master.has(`field:${k}`) || (addressToMaster && (k === 'client_address' || ADDRESS_KEYS.includes(k)));
      if (def.column) {
        cols[def.column] = v || null;
        if (def.master === 'contract' && toMaster && st.contract) masterOps.push({ kind: 'contract', id: st.contract.id, column: 'po_number', value: v || null, label: def.label, name: st.contract.name });
      } else if (k === 'period_label') {
        if (same(v, monYear(pStart))) delete ov[k]; else ov[k] = v;
      } else if (def.master && toMaster) {
        delete ov[k];
        if (def.master === 'client') {
          if (k === 'client_address' || ADDRESS_KEYS.includes(k)) continue; // written together below
          const col = def.masterColumn!;
          const value = col === 'gstin' ? String(v).toUpperCase().replace(/\s+/g, '') || null : v || null;
          masterOps.push({ kind: 'client', id: st.client.id, column: col, value, label: def.label, name: st.client.name });
        } else if (def.master === 'settings') masterOps.push({ kind: 'settings', id: 0, column: def.masterColumn!, value: def.masterColumn === 'company_gstin' ? String(v).toUpperCase().replace(/\s+/g, '') : v, label: def.label, name: s.company_name });
      } else if (def.master) {
        if (same(v, st.original[k])) delete ov[k]; else ov[k] = v;
      }
      changes.push({ field: k, label: def.label, from: st.fields[k], to: v, scope: toMaster && def.master ? 'master' : 'invoice', master: toMaster && def.master ? MASTER_NAMES[def.master] : undefined });
    }
    if (addressToMaster && (ADDRESS_KEYS.some((k) => k in newFields) || 'client_address' in newFields)) {
      const value = 'client_address' in newFields ? newFields.client_address : ADDRESS_KEYS.map((k) => (k in newFields ? newFields[k] : st.fields[k])).filter(Boolean).join('\n');
      for (const k of [...ADDRESS_KEYS, 'client_address']) delete ov[k];
      masterOps.push({ kind: 'client', id: st.client.id, column: 'billing_address', value: value || null, label: 'Customer address', name: st.client.name });
    }

    // ---- lines
    const byId = new Map(st.lines.map((l) => [l.id, l]));
    const inLines = input.lines ?? st.lines.map((l) => ({ id: l.id, values: {} }));
    if (!inLines.length) throw new Error('An invoice needs at least one line');
    const keep = new Set(inLines.map((l) => l.id).filter((x): x is number => !!x));
    for (const x of keep) if (!byId.has(x)) throw new Error('A line on this page no longer exists. Reload the page.');
    const removed = st.lines.filter((l) => !keep.has(l.id));
    const lineRows: { id?: number; kind: string; unit: string; description: string; qty: number; rate: number; amount: number; overrides: Record<string, any>; timesheet_id?: number | null; placement_id?: number | null }[] = [];
    inLines.forEach((inp, idx) => {
      const old = inp.id ? byId.get(inp.id)! : null;
      const cur = old ? old.values : { contractor: '', role: '', doj: '', billing_note: '', description: '', uom: 'Hours', base: 1, rate: 0, qty: 1, amount: 0 };
      const orig = old ? old.original : cur;
      const lov: Record<string, any> = old ? { ...old.overrides } : {};
      const vals: Record<string, any> = { ...cur };
      for (const [k, def] of Object.entries(LINE_DEFS)) {
        if (def.derived || !(k in (inp.values ?? {}))) continue;
        const v = norm(def.type, inp.values[k]);
        if (def.type === 'number' && v < 0) throw new Error(`Line ${idx + 1}: ${def.label} cannot be negative`);
        if (!old && def.type !== 'number' && v === '' && same(v, cur[k])) continue;
        if (old && same(v, cur[k])) continue;
        vals[k] = v;
        const m = old?.masters[k];
        const toMaster = !!m && master.has(`line:${old!.id}:${k}`);
        if (k === 'rate') {
          if (toMaster) masterOps.push({ kind: 'placement', id: m!.id, column: 'bill_rate', value: v, label: `Line ${idx + 1} rate`, name: m!.name });
        } else if (k === 'description') lov.description = v;
        else if (k === 'particulars') { if (v) lov.particulars = v; else delete lov.particulars; }
        else if (toMaster) {
          delete lov[k];
          masterOps.push({ kind: m!.kind, id: m!.id, column: LINE_DEFS[k].masterColumn!, value: k === 'doj' || k === 'emp_id' ? v || null : v, label: `Line ${idx + 1} ${LINE_DEFS[k].label.toLowerCase()}`, name: m!.name });
        } else if (old && same(v, orig[k])) delete lov[k];
        else lov[k] = v;
        if (old) changes.push({ field: k, label: LINE_DEFS[k].label, line: old.id, lineNo: idx + 1, from: cur[k], to: v, scope: toMaster ? 'master' : 'invoice', master: toMaster ? MASTER_NAMES[m!.kind] : undefined });
      }
      if (k_dateCheck(vals.doj)) throw new Error(`Line ${idx + 1}: date of joining is not a date`);
      const amount = lineAmount(vals.rate, vals.base, vals.qty);
      if (!Number(vals.base) && Number(vals.qty)) throw new Error(`Line ${idx + 1}: working days (the divisor) cannot be 0`);
      const unit = old?.timesheet_id ? old.unit : String(vals.uom || old?.unit || 'unit');
      const qty = unit === 'month' ? (Number(vals.base) ? Math.round(Number(vals.qty) / Number(vals.base) * 10000) / 10000 : 0) : Number(vals.qty);
      let description = String(vals.description ?? '');
      if (old && !('description' in lov) && old.timesheet_id) {
        const month = (vals.billing_note ?? '').match(/month of (.+)$/)?.[1] ?? monYear(pStart);
        description = old.kind === 'overtime' ? `${vals.contractor} – overtime – ${month}` : unit === 'month' ? `${vals.contractor} – ${vals.role} – ${month} (${vals.qty}/${vals.base} days)` : `${vals.contractor} – ${vals.role} – ${month}`;
      }
      if (!old && !description) description = [vals.contractor, vals.role, vals.billing_note].filter(Boolean).join(' – ') || 'Services';
      if (lov.particulars) description = String(lov.particulars).replace(/\s+/g, ' ').trim(); // the printed wording is the line's description everywhere
      if (!old) lov.description = description;
      if (!old) for (const k of ['contractor', 'role', 'doj', 'billing_note', 'uom', 'base', 'qty']) lov[k] = vals[k];
      if (!old && vals.particulars) lov.particulars = vals.particulars;
      if (!old) changes.push({ field: 'line', label: 'Line added', lineNo: idx + 1, from: null, to: `${description}: ${amount}`, scope: 'invoice' });
      lineRows.push({ id: old?.id, kind: old?.kind ?? 'manual', unit, description, qty, rate: Number(vals.rate), amount, overrides: lov, timesheet_id: old?.timesheet_id, placement_id: old?.placement_id });
    });
    for (const l of removed) changes.push({ field: 'line', label: 'Line removed', line: l.id, from: `${l.values.description}: ${l.values.amount}`, to: null, scope: 'invoice' });

    // ---- totals, with the tax split for the customer's state as the invoice now has it
    const subtotal = r2(lineRows.reduce((a, l) => a + l.amount, 0));
    const gstinNow = String('client_gstin' in newFields ? newFields.client_gstin : st.fields.client_gstin).toUpperCase();
    const clientState = ('client_gstin' in newFields && /^\d{2}/.test(gstinNow)) ? gstinNow.slice(0, 2) : st.clientState;
    const cg = String('company_gstin' in newFields ? newFields.company_gstin : st.fields.company_gstin);
    const companyState = (('company_gstin' in newFields) || ('company_gstin' in ov)) && /^\d{2}/.test(cg) ? cg.slice(0, 2) : String(s.company_state_code);
    const g = gstSplit(subtotal, clientState, companyState, Number(s.gst_rate), st.supplyType);
    const total = r2(subtotal + g.cgst + g.sgst + g.igst);
    const before = { subtotal: Number(st.inv.subtotal), cgst: Number(st.inv.cgst), sgst: Number(st.inv.sgst), igst: Number(st.inv.igst), total: Number(st.inv.total) };
    const after = { subtotal, ...g, total };
    if ((before.igst > 0) !== (after.igst > 0) && subtotal > 0 && after.cgst + after.igst > 0) warnings.push(after.igst > 0 ? 'Tax changed from CGST + SGST to IGST: the customer is now in another state.' : 'Tax changed from IGST to CGST + SGST: the customer is now in your state.');

    if (!changes.length && !removed.length) return { changed: 0, warnings, masterUpdates: [], protectedInvoices: 0 };

    // ---- write
    for (const l of removed) {
      await c.query('DELETE FROM invoice_lines WHERE id = $1', [l.id]);
      if (l.timesheet_id && !lineRows.some((x) => x.timesheet_id === l.timesheet_id)) {
        await c.query('UPDATE timesheets SET invoice_id = NULL WHERE id = $1 AND invoice_id = $2', [l.timesheet_id, id]);
        await c.query('UPDATE payouts SET invoice_id = NULL WHERE timesheet_id = $1 AND invoice_id = $2', [l.timesheet_id, id]);
      }
    }
    for (const l of lineRows) {
      if (l.id) await c.query('UPDATE invoice_lines SET description = $2, qty = $3, unit = $4, rate = $5, amount = $6, overrides = $7 WHERE id = $1', [l.id, l.description, l.qty, l.unit, l.rate, l.amount, JSON.stringify(l.overrides)]);
      else await c.query('INSERT INTO invoice_lines (invoice_id, description, qty, unit, rate, amount, kind, overrides) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, l.description, l.qty, l.unit, l.rate, l.amount, 'manual', JSON.stringify(l.overrides)]);
    }
    const sets: string[] = [], vals: unknown[] = [id];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`"${col}" = $${vals.length}`); };
    for (const [col, v] of Object.entries(cols)) set(col, v);
    set('overrides', JSON.stringify(ov));
    for (const [k, v] of Object.entries(after)) set(k, v);
    set('edited_at', new Date()); set('edited_by', userId ?? null);
    if (st.inv.einv_status === 'exported') { set('einv_status', null); warnings.push('The e-invoice JSON exported earlier is out of date: export it again before registering on the IRP.'); }
    await c.query(`UPDATE invoices SET ${sets.join(', ')} WHERE id = $1`, vals);

    // ---- masters: first keep invoices that went out as they were sent, then update
    let protectedInvoices = 0;
    const done: string[] = [];
    const groups = new Map<string, typeof masterOps>();
    for (const op of masterOps) groups.set(`${op.kind}:${op.id}`, [...(groups.get(`${op.kind}:${op.id}`) ?? []), op]);
    for (const ops of groups.values()) {
      const { kind, id: mid, name } = ops[0];
      const columns = ops.map((o) => o.column);
      protectedInvoices += await protectIssuedInvoices(kind, kind === 'settings' ? null : mid, columns, c, id);
      if (kind === 'settings') {
        const cur = (await c.query(`SELECT value FROM settings WHERE key = 'company' FOR UPDATE`)).rows[0]?.value ?? {};
        const next = { ...cur };
        for (const o of ops) { next[o.column] = o.value; if (o.column === 'company_gstin' && /^\d{2}/.test(String(o.value))) next.company_state_code = String(o.value).slice(0, 2); }
        await c.query(`INSERT INTO settings (key, value) VALUES ('company', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify({ ...(await getSettings()), ...next })]);
      } else {
        const table = { client: 'clients', contract: 'contracts', person: 'persons', placement: 'placements' }[kind];
        const set2: string[] = [], v2: unknown[] = [mid];
        for (const o of ops) { v2.push(o.value); set2.push(`"${o.column}" = $${v2.length}`); if (kind === 'client' && o.column === 'gstin' && /^\d{2}/.test(String(o.value ?? ''))) { v2.push(String(o.value).slice(0, 2)); set2.push(`state_code = $${v2.length}`); } }
        if (kind === 'person') set2.push('updated_at = now()');
        await c.query(`UPDATE ${table} SET ${set2.join(', ')} WHERE id = $1`, v2);
        if (kind === 'placement' && columns.includes('bill_rate')) {
          const pl = (await c.query('SELECT bill_rate, pay_rate FROM placements WHERE id = $1', [mid])).rows[0];
          const margin = pl && Number(pl.bill_rate) > 0 ? (Number(pl.bill_rate) - Number(pl.pay_rate)) / Number(pl.bill_rate) * 100 : 0;
          if (pl && margin < Number(s.min_margin_pct)) warnings.push(`${name}: margin at the new bill rate is ${margin.toFixed(1)}%, below the ${s.min_margin_pct}% minimum in Settings.`);
        }
      }
      done.push(`${MASTER_NAMES[kind][0].toUpperCase()}${MASTER_NAMES[kind].slice(1)}${kind === 'settings' ? '' : ` (${name})`}: ${ops.map((o) => o.label.toLowerCase()).join(', ')}`);
    }
    await c.query('INSERT INTO invoice_edits (invoice_id, user_id, changes, totals_before, totals_after) VALUES ($1,$2,$3,$4,$5)', [id, userId ?? null, JSON.stringify(changes), JSON.stringify(before), JSON.stringify(after)]);
    return { changed: changes.length, warnings, masterUpdates: done, protectedInvoices, totals: after };
  });
  return out;
}
const k_dateCheck = (v: any) => !!v && !/^\d{4}-\d{2}-\d{2}$/.test(String(v));

/** For the master edit screens: keep issued invoices as sent when these columns really change. */
export async function protectBeforeMasterUpdate(kind: MasterKind, id: number | null, patch: Record<string, any>) {
  let current: Record<string, any> | undefined;
  if (kind === 'settings') current = await getSettings() as any;
  else current = (await pool.query(`SELECT * FROM ${{ client: 'clients', contract: 'contracts', person: 'persons', placement: 'placements' }[kind]} WHERE id = $1`, [id])).rows[0];
  if (!current) return 0;
  const cols = Object.keys(patch).filter((k) => k in current! && String(current![k] ?? '') !== String(patch[k] ?? ''));
  return cols.length ? protectIssuedInvoices(kind, id, cols) : 0;
}
