/**
 * Paid leave, month by month, for a contractor on a contract that allows paid leave.
 *
 *   carried in (from last month, or the opening balance)  +  allowed this month  +  comp-off earned (weekend / holiday work)
 *   = available;   leave and comp-off days taken: as many as are available are paid, the rest are loss of pay (LOP);
 *   carried forward = available − paid (when the contract lets leave accumulate, up to its cap), else 0.
 *
 * Paid leave days are billable (billed = 1), LOP days are not, so the month's billing follows the leave account.
 * Carried-in and allowed can be typed in for a month (manual override); everything else is worked out.
 * A month already invoiced or paid out keeps the figures it was billed with.
 */
import type pg from 'pg';
import { q } from '../db/index.js';

export interface LeavePolicy { allowed: number; carryForward: boolean; carryMax: number | null }
export interface LeaveMonth {
  period: string; timesheet_id: number | null;
  carry_in: number; allowed: number; comp_earned: number; available: number; taken: number; paid: number; lop: number; carry_out: number;
  manual: { carry_in?: boolean; allowed?: boolean }; frozen: boolean;
  /** what carried-in and allowed would be without the manual override */
  auto_carry_in: number; auto_allowed: number;
}
export interface LeaveDay { day: string; kind: string; billed: number; hours: number; comp_earned?: number }

const r2 = (n: number) => Math.round(n * 100) / 100;
const month = (d: any) => String(d instanceof Date ? d.toISOString() : d).slice(0, 7);
const nextMonth = (m: string) => { const x = new Date(`${m}-01T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); return x.toISOString().slice(0, 7); };
type Db = { query: pg.PoolClient['query'] };
const rows = async (db: Db | undefined, sql: string, p: unknown[]) => (db ? (await db.query(sql, p)).rows : q(sql, p));

export const isLeaveDay = (d: { kind: string }) => d.kind === 'leave' || d.kind === 'compoff';
export const leaveTaken = (days: LeaveDay[]) => days.filter(isLeaveDay).length;
export const compEarned = (days: LeaveDay[]) => r2(days.reduce((a, d) => a + (Number(d.comp_earned) || 0), 0));

/** The month's account from its days. */
export function monthAccount(days: LeaveDay[], carryIn: number, allowed: number, policy: LeavePolicy) {
  const comp = compEarned(days), taken = leaveTaken(days);
  const available = r2(carryIn + allowed + comp);
  const paid = r2(Math.max(0, Math.min(taken, available)));
  const lop = r2(taken - paid);
  let carryOut = policy.carryForward ? r2(available - paid) : 0;
  if (policy.carryMax != null && carryOut > policy.carryMax) carryOut = policy.carryMax;
  return { comp_earned: comp, available, taken, paid, lop, carry_out: Math.max(0, carryOut) };
}

/** Bill the paid leave days (comp-off days first, then leave in date order) and not the LOP days. */
export function applyPaid<T extends LeaveDay>(days: T[], paid: number): T[] {
  const order = days.map((d, i) => ({ d, i })).filter(({ d }) => isLeaveDay(d))
    .sort((a, b) => (a.d.kind === b.d.kind ? a.d.day.localeCompare(b.d.day) : a.d.kind === 'compoff' ? -1 : 1));
  let left = paid;
  const billed = new Map<number, number>();
  for (const { i } of order) { const b = left >= 1 ? 1 : left >= 0.5 ? 0.5 : 0; billed.set(i, b); left = r2(left - b); }
  return days.map((d, i) => (billed.has(i) ? { ...d, billed: billed.get(i)!, hours: 0 } : d));
}

export async function leavePolicy(placementId: number, db?: Db): Promise<{ policy: LeavePolicy | null; placement: any }> {
  const [pl] = await rows(db, `SELECT pl.id, pl.start_date, pl.leave_opening_balance, pl.leave_opening_month, k.paid_leave_per_month, k.leave_carry_forward, k.leave_carry_max
    FROM placements pl LEFT JOIN contracts k ON k.id = pl.contract_id WHERE pl.id = $1`, [placementId]);
  if (!pl) return { policy: null, placement: null };
  const policy = pl.paid_leave_per_month == null ? null
    : { allowed: Number(pl.paid_leave_per_month), carryForward: pl.leave_carry_forward !== false, carryMax: pl.leave_carry_max == null ? null : Number(pl.leave_carry_max) };
  return { policy, placement: pl };
}

/**
 * Every month of the contractor's leave account, from the opening month (or the start of the assignment)
 * to the last timesheet. `draft` replaces one timesheet's days and overrides with what is being edited.
 */
export async function leaveLedger(placementId: number, opts: { db?: Db; draft?: { timesheet_id: number; days: LeaveDay[]; manual: LeaveMonth['manual']; carry_in?: number | null; allowed?: number | null }; until?: string } = {}) {
  const { policy, placement } = await leavePolicy(placementId, opts.db);
  if (!policy || !placement) return { policy: null, months: [] as LeaveMonth[] };
  const ts = await rows(opts.db, `SELECT id, to_char(period_start, 'YYYY-MM') AS period, invoice_id, payout_id, leave_carry_in, leave_allowed, leave_comp_earned, leave_taken, leave_paid, leave_lop, leave_carry_out, leave_manual
    FROM timesheets WHERE placement_id = $1 ORDER BY period_start`, [placementId]);
  const dayRows = ts.length ? await rows(opts.db, `SELECT timesheet_id, day::text AS day, kind, billed::float AS billed, hours::float AS hours, comp_earned::float AS comp_earned FROM timesheet_days WHERE timesheet_id = ANY($1)`, [ts.map((t: any) => t.id)]) : [];
  const daysOf = new Map<number, LeaveDay[]>();
  for (const d of dayRows) daysOf.set(d.timesheet_id, [...(daysOf.get(d.timesheet_id) ?? []), d]);
  const byPeriod = new Map(ts.map((t: any) => [t.period, t]));
  const opening = placement.leave_opening_month ? month(placement.leave_opening_month) : null;
  const first = opening ?? month(placement.start_date);
  let last = ts.length ? ts[ts.length - 1].period : first;
  if (opts.until && opts.until > last) last = opts.until;
  let running = opening ? Number(placement.leave_opening_balance ?? 0) : 0;
  const months: LeaveMonth[] = [];
  for (let m = first; m <= last; m = nextMonth(m)) {
    const t: any = byPeriod.get(m);
    const draft = t && opts.draft?.timesheet_id === t.id ? opts.draft : null;
    const frozen = !!t && !draft && (!!t.invoice_id || !!t.payout_id) && t.leave_paid != null;
    if (frozen) {
      const mo: LeaveMonth = { period: m, timesheet_id: t.id, carry_in: Number(t.leave_carry_in ?? 0), allowed: Number(t.leave_allowed ?? 0), comp_earned: Number(t.leave_comp_earned ?? 0),
        available: 0, taken: Number(t.leave_taken ?? 0), paid: Number(t.leave_paid ?? 0), lop: Number(t.leave_lop ?? 0), carry_out: Number(t.leave_carry_out ?? 0), manual: t.leave_manual ?? {}, frozen: true,
        auto_carry_in: r2(running), auto_allowed: policy.allowed };
      mo.available = r2(mo.carry_in + mo.allowed + mo.comp_earned);
      months.push(mo); running = mo.carry_out; continue;
    }
    const manual = draft ? draft.manual ?? {} : (t?.leave_manual ?? {});
    const carryIn = manual.carry_in ? Number((draft ? draft.carry_in : t?.leave_carry_in) ?? 0) : running;
    const allowed = manual.allowed ? Number((draft ? draft.allowed : t?.leave_allowed) ?? 0) : policy.allowed;
    const days = draft ? draft.days : t ? daysOf.get(t.id) ?? [] : [];
    const acc = monthAccount(days, carryIn, allowed, policy);
    months.push({ period: m, timesheet_id: t?.id ?? null, carry_in: r2(carryIn), allowed: r2(allowed), ...acc, manual, frozen: false, auto_carry_in: r2(running), auto_allowed: policy.allowed });
    running = acc.carry_out;
  }
  return { policy, months };
}
