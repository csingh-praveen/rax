import { q, one, insert, update } from '../db/index.js';
import { registerDaily } from './jobs.js';
import { sendMessage, notifyPerson, alreadySent } from './messaging.js';
import { signLink } from './auth.js';
import { config } from '../config.js';
import { getSettings } from './settings.js';
import { refreshTags } from './ingest.js';

export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
export const monthEnd = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 864e5);
export const periodLabel = (start: string) => new Date(start + 'T00:00:00Z').toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Mon–Fri working days between two dates (inclusive). Client holiday calendars can subtract from this. */
export function workingDays(from: Date, to: Date): number {
  let n = 0;
  for (let d = new Date(from); d <= to; d = addDays(d, 1)) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}

/** Create a placement from a selected submission and flip the person to an active contractor. */
/** Checks for a placement made directly (from a contract) rather than from a requirement pipeline. */
export async function checkDirectPlacement(data: any, clientId: number, contractId: number | null) {
  const person = data.person_id ? await one('SELECT id, full_name FROM persons WHERE id = $1', [Number(data.person_id)]) : null;
  if (!person) throw new Error('Choose the contractor');
  const who = person.full_name;
  if (!String(data.role_title ?? '').trim()) throw new Error(`${who}: add the role title`);
  if (!data.start_date) throw new Error(`${who}: add the start date`);
  if (data.end_date && data.end_date < data.start_date) throw new Error(`${who}: the end date is before the start date`);
  if (!(Number(data.bill_rate) > 0)) throw new Error(`${who}: add the bill rate`);
  if (!(Number(data.pay_rate) > 0)) throw new Error(`${who}: add the pay rate`);
  if (!['month', 'hour'].includes(data.rate_unit ?? 'month')) throw new Error(`${who}: rate unit is per month or per hour`);
  if (data.approver_contact_id && !(await one('SELECT 1 FROM contacts WHERE id = $1 AND client_id = $2', [Number(data.approver_contact_id), clientId]))) throw new Error(`${who}: the timesheet approver is not a contact of this client`);
  if (contractId && await one(`SELECT 1 FROM placements WHERE person_id = $1 AND contract_id = $2 AND status <> 'ended'`, [person.id, contractId])) throw new Error(`${who} is already on this contract`);
  return person;
}

export async function createPlacement(data: any) {
  if (!data.submission_id) {
    const clientId = Number(data.client_id ?? (data.contract_id ? (await one('SELECT client_id FROM contracts WHERE id = $1', [Number(data.contract_id)]))?.client_id : 0));
    if (!clientId) throw new Error('Choose the client or contract');
    if (data.contract_id && (await one('SELECT client_id FROM contracts WHERE id = $1', [Number(data.contract_id)]))?.client_id !== clientId) throw new Error('That contract belongs to another client');
    await checkDirectPlacement(data, clientId, data.contract_id ? Number(data.contract_id) : null);
    data = { ...data, client_id: clientId };
  }
  const sub = data.submission_id ? await one('SELECT s.*, r.client_id, r.contract_id, r.title, r.bill_rate, r.rate_unit FROM submissions s JOIN requirements r ON r.id = s.requirement_id WHERE s.id = $1', [data.submission_id]) : null;
  const contract = (data.contract_id ?? sub?.contract_id) ? await one('SELECT * FROM contracts WHERE id = $1', [data.contract_id ?? sub?.contract_id]) : null;
  const s = await getSettings();
  const pl = await insert('placements', {
    submission_id: data.submission_id, person_id: data.person_id ?? sub?.person_id, client_id: data.client_id ?? sub?.client_id,
    contract_id: data.contract_id ?? sub?.contract_id, requirement_id: data.requirement_id ?? sub?.requirement_id,
    role_title: data.role_title ?? sub?.title, bill_rate: data.bill_rate ?? sub?.bill_rate, pay_rate: data.pay_rate ?? sub?.offered_pay,
    rate_unit: data.rate_unit ?? sub?.rate_unit ?? sub?.pay_unit ?? 'month', start_date: data.start_date, end_date: data.end_date,
    approver_contact_id: data.approver_contact_id, payout_policy: data.payout_policy ?? contract?.payout_policy ?? 'fixed_date',
    tds_pct: data.tds_pct ?? s.default_tds_pct, status: new Date(data.start_date) > new Date() ? 'upcoming' : 'active',
  });
  if (sub) await q(`UPDATE submissions SET stage = 'joined' WHERE id = $1`, [sub.id]);
  await update('persons', pl.person_id, { status: 'active', availability: 'on_assignment' });
  await refreshTags(pl.person_id);
  if (pl.requirement_id) {
    await q(`UPDATE requirements SET status = CASE WHEN (SELECT count(*) FROM placements WHERE requirement_id = $1) >= positions THEN 'filled' ELSE status END WHERE id = $1`, [pl.requirement_id]);
  }
  return pl;
}

/** Get or create the monthly timesheet for a placement. */
export async function ensureTimesheet(placementId: number, anyDayInPeriod: Date) {
  const pl = await one('SELECT * FROM placements WHERE id = $1', [placementId]);
  if (!pl) throw new Error('placement not found');
  const ps = monthStart(anyDayInPeriod), pe = monthEnd(anyDayInPeriod);
  const existing = await one('SELECT * FROM timesheets WHERE placement_id = $1 AND period_start = $2', [placementId, iso(ps)]);
  if (existing) return existing;
  // billable days = working days in the period that fall inside the assignment
  const from = new Date(Math.max(ps.getTime(), new Date(pl.start_date + 'T00:00:00Z').getTime()));
  const to = new Date(Math.min(pe.getTime(), pl.end_date ? new Date(pl.end_date + 'T00:00:00Z').getTime() : pe.getTime()));
  return insert('timesheets', { placement_id: placementId, period_start: iso(ps), period_end: iso(pe), billable_days: to >= from ? workingDays(from, to) : 0 });
}

export const timesheetLink = (id: number) => `${config.publicWebUrl}/p/timesheet/${signLink('timesheet', id, 60)}`;
export const approvalLink = (id: number) => `${config.publicWebUrl}/p/approve/${signLink('approve', id, 30)}`;

export async function submitTimesheet(id: number, data: { hours?: number; ot_hours?: number; days_worked?: number; notes?: string; attachment_path?: string }) {
  const ts = await one('SELECT * FROM timesheets WHERE id = $1', [id]);
  if (!ts) throw new Error('timesheet not found');
  if (ts.status === 'approved') throw new Error('Timesheet is already approved');
  const updated = await update('timesheets', id, { ...data, status: 'submitted', submitted_at: new Date(), rejection_reason: null });
  // ask the client approver
  const ctx = await one(`SELECT p.full_name, pl.rate_unit, c.name AS client, ct.name AS approver, ct.email AS approver_email
    FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
    LEFT JOIN contacts ct ON ct.id = pl.approver_contact_id WHERE pl.id = $1`, [ts.placement_id]);
  if (ctx?.approver_email) {
    await sendMessage({ channel: 'email', template: 'timesheet_approval_request', to: ctx.approver_email, refType: 'timesheet', refId: id, vars: {
      name: ctx.approver, contractor: ctx.full_name, period: periodLabel(ts.period_start), link: approvalLink(id),
      quantity: ctx.rate_unit === 'hour' ? `${updated!.hours} hours${updated!.ot_hours ? ` + ${updated!.ot_hours} OT` : ''}` : `${updated!.days_worked} of ${ts.billable_days} days`,
    } });
  }
  return updated;
}

export async function decideTimesheet(id: number, approve: boolean, by: string, reason?: string) {
  const ts = await one('SELECT * FROM timesheets WHERE id = $1', [id]);
  if (!ts) throw new Error('timesheet not found');
  if (ts.status !== 'submitted') throw new Error(`Timesheet is ${ts.status}, not awaiting approval`);
  return update('timesheets', id, approve
    ? { status: 'approved', approved_at: new Date(), approved_by: by }
    : { status: 'rejected', rejection_reason: reason ?? 'Rejected', approved_by: by });
}

/** Daily: remind contractors from 2 days before period end until submitted; escalate when overdue. */
export async function runTimesheetChasers(today: Date) {
  const s = await getSettings();
  const sent: any[] = [];
  const placements = await q(`SELECT pl.*, p.full_name, p.phone, p.email, p.whatsapp_opt_in, c.name AS client, u.email AS am_email
    FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
    LEFT JOIN users u ON u.id = c.account_manager_id WHERE pl.status IN ('active','ended')`);
  for (const pl of placements) {
    // the current period and the previous one (late submissions)
    for (const ref of [today, addDays(monthStart(today), -1)]) {
      const pStart = monthStart(ref), pEnd = monthEnd(ref);
      if (new Date(pl.start_date + 'T00:00:00Z') > pEnd) continue;
      if (pl.end_date && new Date(pl.end_date + 'T00:00:00Z') < pStart) continue;
      const remindFrom = addDays(pEnd, -s.timesheet_due_day);
      if (today < remindFrom) continue;
      const ts = await ensureTimesheet(pl.id, pStart);
      if (['submitted', 'approved'].includes(ts.status)) continue;
      const overdueDays = Math.floor((today.getTime() - pEnd.getTime()) / 864e5);
      const vars = { name: pl.full_name.split(' ')[0], period: periodLabel(ts.period_start), client: pl.client, due: iso(addDays(pEnd, s.timesheet_due_day)), link: timesheetLink(ts.id) };
      const remKey = `ts-reminder:${ts.id}:${iso(today)}`;
      if (!(await alreadySent(remKey))) sent.push(...(await notifyPerson({ ...pl, id: pl.person_id }, 'timesheet_reminder', vars, { type: 'timesheet', id: ts.id }, ['whatsapp', 'email'], undefined, remKey)));
      const escKey = `ts-escalation:${ts.id}:${iso(today)}`;
      if (overdueDays > s.escalate_after_days && pl.am_email && !(await alreadySent(escKey))) {
        sent.push(await sendMessage({ channel: 'email', template: 'timesheet_escalation', to: pl.am_email, refType: 'timesheet', refId: ts.id, dedupeKey: escKey, vars: { contractor: pl.full_name, client: pl.client, period: vars.period, days: overdueDays } }));
      }
    }
  }
  return sent;
}

/** Daily: contract end alerts at 30/15/7 days, availability updates, auto-end finished placements. */
export async function runContractAlerts(today: Date) {
  const out: any[] = [];
  const rows = await q(`SELECT pl.*, p.full_name, c.name AS client, u.email AS am_email FROM placements pl
    JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id LEFT JOIN users u ON u.id = c.account_manager_id
    WHERE pl.status IN ('active','upcoming')`);
  const hr = await q(`SELECT email FROM users WHERE role IN ('hr_ops','admin')`);
  for (const pl of rows) {
    if (pl.status === 'upcoming' && new Date(pl.start_date + 'T00:00:00Z') <= today) await update('placements', pl.id, { status: 'active' });
    if (!pl.end_date) continue;
    const days = Math.round((new Date(pl.end_date + 'T00:00:00Z').getTime() - today.getTime()) / 864e5);
    if (days < 0) {
      await update('placements', pl.id, { status: 'ended' });
      const other = await one(`SELECT 1 FROM placements WHERE person_id = $1 AND status = 'active' AND id <> $2`, [pl.person_id, pl.id]);
      if (!other) { await update('persons', pl.person_id, { status: 'bench', availability: 'available' }); await refreshTags(pl.person_id); }
      continue;
    }
    if (days <= 30) { await update('persons', pl.person_id, { availability: 'ending_soon' }); }
    if ([30, 15, 7].includes(days)) {
      for (const to of new Set([pl.am_email, ...hr.map((h) => h.email)].filter(Boolean))) {
        const key = `contract-end:${pl.id}:${days}:${to}`;
        if (await alreadySent(key)) continue;
        out.push(await sendMessage({ channel: 'email', template: 'contract_end_alert', to, refType: 'placement', refId: pl.id, dedupeKey: key, vars: { contractor: pl.full_name, client: pl.client, end: pl.end_date, days } }));
      }
    }
  }
  return out;
}

registerDaily('timesheet_chasers', runTimesheetChasers);
registerDaily('contract_alerts', runContractAlerts);
