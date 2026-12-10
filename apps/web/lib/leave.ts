/** The month's paid-leave account, worked out the same way as the API (see apps/api/src/lib/leave.ts). */
import type { Day } from '@/components/TimesheetGrid';
export interface LeavePolicy { allowed: number; carryForward: boolean; carryMax: number | null }
const r2 = (n: number) => Math.round(n * 100) / 100;
export const isLeaveDay = (d: Day) => d.kind === 'leave' || d.kind === 'compoff';

export function monthAccount(days: Day[], carryIn: number, allowed: number, policy: LeavePolicy) {
  const comp = r2(days.reduce((a, d) => a + (Number(d.comp_earned) || 0), 0));
  const taken = days.filter(isLeaveDay).length;
  const available = r2(carryIn + allowed + comp);
  const paid = r2(Math.max(0, Math.min(taken, available)));
  const lop = r2(taken - paid);
  let carryOut = policy.carryForward ? r2(available - paid) : 0;
  if (policy.carryMax != null && carryOut > policy.carryMax) carryOut = policy.carryMax;
  return { comp_earned: comp, available, taken, paid, lop, carry_out: Math.max(0, carryOut) };
}

/** Comp-off days are paid first, then leave in date order; the rest are loss of pay (not billed). */
export function applyPaid(days: Day[], paid: number): Day[] {
  const order = days.map((d, i) => ({ d, i })).filter(({ d }) => isLeaveDay(d))
    .sort((a, b) => (a.d.kind === b.d.kind ? a.d.day.localeCompare(b.d.day) : a.d.kind === 'compoff' ? -1 : 1));
  let left = paid;
  const billed = new Map<number, number>();
  for (const { i } of order) { const b = left >= 1 ? 1 : left >= 0.5 ? 0.5 : 0; billed.set(i, b); left = r2(left - b); }
  return days.map((d, i) => (billed.has(i) ? { ...d, billed: billed.get(i)!, hours: 0 } : d));
}
