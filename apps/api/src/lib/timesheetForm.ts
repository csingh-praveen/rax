/**
 * The day-by-day timesheet form.
 *
 * Every timesheet can carry one row per calendar day (kind, billable day, hours, OT, tasks, the client's own status).
 * The monthly figures invoicing uses (days_worked, billable_days, hours, ot_hours) are worked out from those rows,
 * so an online form, a contractor's link and an imported client file all end up in the same place.
 */
import { q, one, pool } from '../db/index.js';
import { leaveLedger, applyPaid, type LeaveMonth } from './leave.js';

export type DayKind = 'work' | 'weekend' | 'holiday' | 'leave' | 'compoff' | 'unbooked';
/** comp_earned: weekend or holiday work that adds comp-off (a paid day off) to the leave balance */
export interface Day { day: string; kind: DayKind; billed: number; hours: number; ot_hours: number; tasks?: string | null; client_status?: string | null; comp_earned?: number }
export interface Header {
  client_employee_ref?: string | null; project?: string | null; client_manager?: string | null; notes?: string | null;
  leave_carry_in?: number | null; leave_allowed?: number | null; leave_taken?: number | null; leave_lop?: number | null; leave_carry_out?: number | null;
  /** which leave figures were typed in rather than worked out */
  leave_manual?: { carry_in?: boolean; allowed?: boolean };
}
export const HOURS_PER_DAY = 8;
const KINDS: DayKind[] = ['work', 'weekend', 'holiday', 'leave', 'compoff', 'unbooked'];
const r2 = (n: number) => Math.round(n * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const isWeekend = (day: string) => { const w = new Date(day + 'T00:00:00Z').getUTCDay(); return w === 0 || w === 6; };

/** Every day of the month. Weekdays start as full working days (8 h), weekends as off: the contractor changes leave and holidays. */
export function defaultDays(periodStart: string, periodEnd: string, within?: { from?: string | null; to?: string | null }): Day[] {
  const out: Day[] = [];
  for (let d = new Date(periodStart + 'T00:00:00Z'); iso(d) <= periodEnd; d = new Date(d.getTime() + 864e5)) {
    const day = iso(d);
    const outside = (within?.from && day < within.from) || (within?.to && day > within.to);
    const we = isWeekend(day);
    out.push({ day, kind: outside ? 'unbooked' : we ? 'weekend' : 'work', billed: outside || we ? 0 : 1, hours: outside || we ? 0 : HOURS_PER_DAY, ot_hours: 0, tasks: outside ? 'Not on this assignment' : null, client_status: null });
  }
  return out;
}

/** Monthly figures from the days. Working days = days that are neither weekend, holiday nor outside the assignment (leave counts: it is a working day not worked). */
export function totals(days: Day[]) {
  const sum = (f: (d: Day) => number) => r2(days.reduce((a, d) => a + (Number(f(d)) || 0), 0));
  const count = (k: DayKind) => days.filter((d) => d.kind === k).length;
  const workingDays = days.filter((d) => d.kind === 'work' || d.kind === 'leave' || d.kind === 'compoff').length;
  return {
    calendar_days: days.length,
    working_days: workingDays,
    days_worked: sum((d) => d.billed),
    hours: sum((d) => d.hours),
    ot_hours: sum((d) => d.ot_hours),
    weekends: count('weekend'), holidays: count('holiday'), leave_days: days.filter((d) => d.kind === 'leave').length, compoff_days: count('compoff'),
    leave_billed: sum((d) => (d.kind === 'leave' || d.kind === 'compoff' ? d.billed : 0)), comp_earned: sum((d) => d.comp_earned ?? 0),
    weekend_worked: days.filter((d) => (d.kind === 'weekend' || d.kind === 'holiday') && (d.billed > 0 || d.hours > 0)).length,
    pending_at_client: days.filter((d) => d.client_status && /pend/i.test(d.client_status)).map((d) => d.day),
    not_booked: days.filter((d) => d.kind === 'unbooked').length,
  };
}

/** Clean and check days sent by a browser or a reader: one row per day of the period, sensible numbers. */
export function cleanDays(input: any[], periodStart: string, periodEnd: string): Day[] {
  const byDay = new Map<string, any>();
  for (const x of input ?? []) { const day = String(x?.day ?? '').slice(0, 10); if (day >= periodStart && day <= periodEnd) byDay.set(day, x); }
  const num = (v: any, max: number, what: string, day: string) => {
    const n = v === '' || v == null ? 0 : Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${day}: ${what} must be 0 or more`);
    if (n > max) throw new Error(`${day}: ${what} cannot be more than ${max}`);
    return r2(n);
  };
  return defaultDays(periodStart, periodEnd).map((def) => {
    const x = byDay.get(def.day);
    if (!x) return { ...def, kind: def.kind === 'weekend' ? 'weekend' : 'unbooked', billed: 0, hours: 0, tasks: null } as Day;
    const kind: DayKind = KINDS.includes(x.kind) ? x.kind : def.kind;
    const billed = num(x.billed, 1, 'billable day', def.day);
    if (![0, 0.25, 0.5, 0.75, 1].includes(billed)) throw new Error(`${def.day}: a billable day is 0, ½ or 1`);
    // comp-off is earned by working on a weekend or holiday: a half or full day
    const comp = kind === 'weekend' || kind === 'holiday' ? num(x.comp_earned, 1, 'comp-off earned', def.day) : 0;
    return { day: def.day, kind, billed, hours: num(x.hours, 24, 'hours', def.day), ot_hours: num(x.ot_hours, 16, 'overtime', def.day),
      tasks: x.tasks ? String(x.tasks).slice(0, 2000) : null, client_status: x.client_status ? String(x.client_status).slice(0, 40) : null, comp_earned: comp };
  });
}

/** The form: header, days (made up from the month when none are saved yet) and the totals. */
export async function loadForm(id: number) {
  const ts = await one(`SELECT ts.*, pl.rate_unit, pl.role_title, pl.bill_rate, pl.pay_rate, pl.start_date AS pl_start, pl.end_date AS pl_end, pl.client_employee_ref AS pl_employee_ref,
      p.id AS person_id, p.full_name, p.email, c.id AS client_id, c.name AS client, ac.name AS client_approver, i.number AS invoice_number, i.status AS invoice_status
    FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
    LEFT JOIN contacts ac ON ac.id = pl.approver_contact_id LEFT JOIN invoices i ON i.id = ts.invoice_id WHERE ts.id = $1`, [id]);
  if (!ts) return null;
  const saved = await q('SELECT day::text AS day, kind, billed::float AS billed, hours::float AS hours, ot_hours::float AS ot_hours, tasks, client_status, comp_earned::float AS comp_earned FROM timesheet_days WHERE timesheet_id = $1 ORDER BY day', [id]);
  const ps = String(ts.period_start).slice(0, 10), pe = String(ts.period_end).slice(0, 10);
  let days: Day[] = saved.length ? saved as Day[] : defaultDays(ps, pe, { from: ts.pl_start, to: ts.pl_end });
  // a timesheet entered before day-by-day forms existed: keep its figures visible on the days
  const prefilled = !saved.length;
  if (prefilled && (Number(ts.days_worked) > 0 || Number(ts.hours) > 0)) days = spreadTotals(days, ts);
  // the leave account for the month, when the contract allows paid leave
  const ledger = await leaveLedger(ts.placement_id, { until: ps.slice(0, 7) });
  const leave = ledger.policy ? { policy: ledger.policy, month: ledger.months.find((m) => m.period === ps.slice(0, 7)) ?? null, opening: ledger.months[0]?.period ?? null } : null;
  return { ...ts, period_start: ps, period_end: pe, days, prefilled, totals: totals(days), leave } as Record<string, any> & { days: Day[]; period_start: string; period_end: string };
}

/** Old timesheets have only monthly numbers: put them on the working days so the form shows the same totals. */
function spreadTotals(days: Day[], ts: any): Day[] {
  let left = Number(ts.rate_unit === 'hour' ? Number(ts.hours) / HOURS_PER_DAY : ts.days_worked) || 0;
  let hoursLeft = Number(ts.hours) || 0;
  return days.map((d) => {
    if (d.kind !== 'work') return d;
    const b = Math.min(1, Math.max(0, Math.round(left * 2) / 2 >= 1 ? 1 : Math.round(left * 2) / 2)); left = r2(left - b);
    const h = ts.rate_unit === 'hour' ? Math.min(hoursLeft, HOURS_PER_DAY) : b * HOURS_PER_DAY; hoursLeft = r2(hoursLeft - h);
    return { ...d, billed: b, hours: r2(h) };
  });
}

/** Who may change a timesheet in its current state. */
export function editProblem(ts: any, role: string): string | null {
  if (ts.invoice_id) return `Already invoiced${ts.invoice_number ? ` on ${ts.invoice_number}` : ''}: cancel the invoice first to change it`;
  if (ts.status === 'approved' && role !== 'admin') return 'Approved: only an admin can change it before it is invoiced';
  return null;
}

/**
 * Save the header and days and work out the monthly figures.
 * billable_days (the month's working days, used to prorate monthly rates) follows the days unless `keepWorkingDays`.
 */
export async function saveForm(id: number, body: { header?: Header; days?: any[]; working_days?: number | null }, role: string, user?: { id: number; name: string }) {
  const ts = await loadForm(id);
  if (!ts) throw new Error('timesheet not found');
  const p = editProblem(ts, role);
  if (p) throw new Error(p);
  let days = body.days ? cleanDays(body.days, ts.period_start, ts.period_end) : ts.days;
  const h = body.header ?? {};
  const n = (v: any) => (v === '' || v == null ? null : Number.isFinite(Number(v)) ? r2(Number(v)) : null);
  // paid leave from the contract: carried in + allowed + comp-off earned pays for leave and comp-off days, the rest is LOP
  let acc: LeaveMonth | null = null;
  if (ts.leave) {
    const manual = { ...(ts.leave_manual ?? {}), ...(h.leave_manual ?? {}) };
    const carry = 'leave_carry_in' in h ? n(h.leave_carry_in) : ts.leave_carry_in, allowed = 'leave_allowed' in h ? n(h.leave_allowed) : ts.leave_allowed;
    if (manual.carry_in && carry == null) throw new Error('Type the accumulated paid leave, or let it be worked out');
    if (manual.allowed && allowed == null) throw new Error("Type this month's allowed paid leave, or use the contract's");
    const ledger = await leaveLedger(ts.placement_id, { draft: { timesheet_id: id, days, manual, carry_in: carry, allowed } });
    acc = ledger.months.find((m) => m.timesheet_id === id) ?? null;
    if (acc) days = applyPaid(days, acc.paid);
  }
  const t = totals(days);
  const workingDays = body.working_days != null && body.working_days !== ('' as any) ? Number(body.working_days) : t.working_days;
  if (!(workingDays > 0 && workingDays <= 31)) throw new Error('Working days in the month must be between 1 and 31');
  if (ts.rate_unit !== 'hour' && t.days_worked > workingDays) throw new Error(`${t.days_worked} billable days is more than the ${workingDays} working days in the month: mark the extra days as worked weekends only if the client bills them, and raise the working days`);
  const changed = ['days_worked', 'hours', 'ot_hours'].some((k) => Number((t as any)[k]) !== Number(ts[k])) || workingDays !== Number(ts.billable_days);
  if (changed && ts.payout_id) throw new Error(`${ts.full_name}'s payout was already worked out from this timesheet: remove that payout before changing the numbers`);
  const s = (v: any, max = 200) => (v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, max));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM timesheet_days WHERE timesheet_id = $1', [id]);
    for (const d of days) await client.query(`INSERT INTO timesheet_days (timesheet_id, day, kind, billed, hours, ot_hours, tasks, client_status, comp_earned) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, d.day, d.kind, d.billed, d.hours, d.ot_hours, d.tasks ?? null, d.client_status ?? null, d.comp_earned ?? 0]);
    await client.query(`UPDATE timesheets SET days_worked = $2, hours = $3, ot_hours = $4, billable_days = $5,
        client_employee_ref = $6, project = $7, client_manager = $8, notes = $9, leave_carry_in = $10, leave_allowed = $11, leave_taken = $12, leave_lop = $13, leave_carry_out = $14,
        source = coalesce(source, 'online') WHERE id = $1`,
      [id, t.days_worked, t.hours, t.ot_hours, workingDays,
        'client_employee_ref' in h ? s(h.client_employee_ref, 60) : ts.client_employee_ref, 'project' in h ? s(h.project) : ts.project, 'client_manager' in h ? s(h.client_manager, 120) : ts.client_manager,
        'notes' in h ? s(h.notes, 1000) : ts.notes,
        'leave_carry_in' in h ? n(h.leave_carry_in) : ts.leave_carry_in, 'leave_allowed' in h ? n(h.leave_allowed) : ts.leave_allowed, 'leave_taken' in h ? n(h.leave_taken) : ts.leave_taken,
        'leave_lop' in h ? n(h.leave_lop) : ts.leave_lop, 'leave_carry_out' in h ? n(h.leave_carry_out) : ts.leave_carry_out]);
    if (acc) await client.query(`UPDATE timesheets SET leave_carry_in = $2, leave_allowed = $3, leave_comp_earned = $4, leave_taken = $5, leave_paid = $6, leave_lop = $7, leave_carry_out = $8, leave_manual = $9 WHERE id = $1`,
      [id, acc.carry_in, acc.allowed, acc.comp_earned, acc.taken, acc.paid, acc.lop, acc.carry_out, JSON.stringify(acc.manual ?? {})]);
    if (h.client_employee_ref && !ts.pl_employee_ref) await client.query('UPDATE placements SET client_employee_ref = $2 WHERE id = $1', [ts.placement_id, s(h.client_employee_ref, 60)]);
    if (user && ts.status === 'approved') await client.query(`INSERT INTO audit_log (user_id, entity, entity_id, action, diff) VALUES ($1, 'timesheet', $2, 'edit_approved', $3)`,
      [user.id, id, JSON.stringify({ before: { days_worked: ts.days_worked, hours: ts.hours, ot_hours: ts.ot_hours, billable_days: ts.billable_days }, after: { ...t, working_days: workingDays } })]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  if (acc) await refreshLaterMonths(ts.placement_id, ts.period_start.slice(0, 7));
  return loadForm(id);
}



/**
 * A change in one month moves the balance carried into the following months: work their leave accounts out again
 * and bill their leave days accordingly. Months already invoiced or paid out are left as billed.
 */
export async function refreshLaterMonths(placementId: number, afterPeriod: string) {
  const { months } = await leaveLedger(placementId);
  for (const m of months) {
    if (m.period <= afterPeriod || !m.timesheet_id || m.frozen) continue;
    const ts = await one('SELECT ts.id, ts.invoice_id, ts.payout_id, pl.rate_unit, ts.days_worked FROM timesheets ts JOIN placements pl ON pl.id = ts.placement_id WHERE ts.id = $1', [m.timesheet_id]);
    if (!ts || ts.invoice_id || ts.payout_id) continue;
    const days = await q('SELECT day::text AS day, kind, billed::float AS billed, hours::float AS hours, ot_hours::float AS ot_hours, comp_earned::float AS comp_earned FROM timesheet_days WHERE timesheet_id = $1 ORDER BY day', [m.timesheet_id]) as Day[];
    if (!days.length) continue;
    const paid = applyPaid(days, m.paid);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const [i, d] of paid.entries()) if (d.billed !== days[i].billed) await client.query('UPDATE timesheet_days SET billed = $3, hours = $4 WHERE timesheet_id = $1 AND day = $2', [m.timesheet_id, d.day, d.billed, d.hours]);
      const t = totals(paid);
      await client.query(`UPDATE timesheets SET days_worked = $2, hours = $3, leave_carry_in = $4, leave_allowed = $5, leave_comp_earned = $6, leave_taken = $7, leave_paid = $8, leave_lop = $9, leave_carry_out = $10 WHERE id = $1`,
        [m.timesheet_id, t.days_worked, t.hours, m.carry_in, m.allowed, m.comp_earned, m.taken, m.paid, m.lop, m.carry_out]);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  }
}
