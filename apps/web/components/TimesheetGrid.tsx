'use client';
import { Fragment, useState } from 'react';

export type Day = { day: string; kind: 'work' | 'weekend' | 'holiday' | 'leave' | 'compoff' | 'unbooked'; billed: number; hours: number; ot_hours: number; tasks?: string | null; client_status?: string | null; comp_earned?: number };
export const KINDS: [Day['kind'], string][] = [['work', 'Working day'], ['leave', 'Leave'], ['compoff', 'Comp-off'], ['holiday', 'Holiday'], ['weekend', 'Weekend'], ['unbooked', 'Not on assignment']];
const r2 = (n: number) => Math.round(n * 100) / 100;
const dow = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const dm = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const isWeekend = (d: string) => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w === 0 || w === 6; };

/** Same rules as the server: working days = days that are neither weekend, holiday nor outside the assignment. */
export function dayTotals(days: Day[]) {
  const sum = (f: (d: Day) => number) => r2(days.reduce((a, d) => a + (Number(f(d)) || 0), 0));
  return {
    working_days: days.filter((d) => d.kind === 'work' || d.kind === 'leave' || d.kind === 'compoff').length,
    days_worked: sum((d) => d.billed), hours: sum((d) => d.hours), ot_hours: sum((d) => d.ot_hours),
    leave_days: days.filter((d) => d.kind === 'leave' || d.kind === 'compoff').length, leave_unpaid: days.filter((d) => (d.kind === 'leave' || d.kind === 'compoff') && !Number(d.billed)).length,
    comp_earned: sum((d) => d.comp_earned ?? 0),
    holidays: days.filter((d) => d.kind === 'holiday').length, weekends: days.filter((d) => d.kind === 'weekend').length,
    pending: days.filter((d) => d.client_status && /pend/i.test(d.client_status) && d.hours > 0).map((d) => d.day),
  };
}

/** Changing the type of a day sets the obvious billable day and hours; they can still be changed after. */
export function withKind(d: Day, kind: Day['kind']): Day {
  if (kind === 'work') return { ...d, kind, billed: d.billed || 1, hours: d.hours || 8 };
  if (kind === 'leave' || kind === 'compoff') return { ...d, kind, billed: 0, hours: 0, comp_earned: 0 };
  return { ...d, kind, billed: 0, hours: 0, ot_hours: 0, comp_earned: kind === 'weekend' || kind === 'holiday' ? d.comp_earned ?? 0 : 0 };
}

/** The day-by-day timesheet: one row per date. Editable for the form and the contractor, read-only elsewhere. */
export function TimesheetGrid({ days, onChange, hourly, editable = true, compact = false }: { days: Day[]; onChange?: (d: Day[]) => void; hourly?: boolean; editable?: boolean; compact?: boolean }) {
  const [openTask, setOpenTask] = useState<string | null>(null);
  const set = (i: number, patch: Partial<Day>) => onChange?.(days.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  const hasStatus = days.some((d) => d.client_status);
  const can = editable && !!onChange;
  return (
    <div className={`ts-grid-wrap${compact ? ' compact' : ''}`}>
      <table className="t ts-grid">
        <thead><tr><th style={{ width: 92 }}>Date</th><th style={{ width: 150 }}>Type</th><th className="n" style={{ width: 92 }}>Billable day</th><th className="n" style={{ width: 82 }}>Hours</th><th className="n" style={{ width: 72 }}>OT</th><th>Work done / remarks</th>{hasStatus && <th style={{ width: 96 }}>Client</th>}</tr></thead>
        <tbody>{days.map((d, i) => (
          <Fragment key={d.day}>
            <tr className={`k-${d.kind}${d.client_status && /pend|reject/i.test(d.client_status) && d.hours > 0 ? ' pending' : ''}`}>
              <td><b>{dm(d.day)}</b> <span className="muted small">{dow(d.day)}</span></td>
              <td>{can ? <select value={d.kind} onChange={(e) => set(i, withKind(d, e.target.value as Day['kind']))} aria-label={`Type of day, ${dm(d.day)}`}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                : <span className={`kind-pill k-${d.kind}`}>{KINDS.find((k) => k[0] === d.kind)?.[1]}</span>}
                {(d.kind === 'weekend' || d.kind === 'holiday') && (can || Number(d.comp_earned) > 0) && <label className="small ts-comp" title="Worked this day: add a comp-off (paid day off) to the leave balance">
                  <input type="checkbox" disabled={!can} checked={Number(d.comp_earned) > 0} onChange={(e) => set(i, { comp_earned: e.target.checked ? 1 : 0, hours: e.target.checked ? d.hours || 8 : d.hours, billed: e.target.checked ? 0 : d.billed })} /> worked: earn comp-off</label>}</td>
              <td className="n">{can ? <select value={String(d.billed)} onChange={(e) => set(i, { billed: Number(e.target.value), hours: hourly ? d.hours : Number(e.target.value) * 8 })} aria-label={`Billable day, ${dm(d.day)}`}>
                <option value="0">–</option><option value="0.5">½</option><option value="1">1</option>{![0, 0.5, 1].includes(Number(d.billed)) && <option value={String(d.billed)}>{d.billed}</option>}</select>
                : Number(d.billed) ? (Number(d.billed) === 0.5 ? '½' : d.billed) : '–'}</td>
              <td className="n">{can ? <input type="number" min={0} max={24} step="0.25" value={d.hours || ''} placeholder="0" onChange={(e) => { const h = Number(e.target.value) || 0; set(i, { hours: h, ...(hourly ? { billed: h >= 6 ? 1 : h > 0 ? 0.5 : 0 } : {}) }); }} aria-label={`Hours, ${dm(d.day)}`} /> : d.hours || '–'}</td>
              <td className="n">{can ? <input type="number" min={0} max={16} step="0.25" value={d.ot_hours || ''} placeholder="0" onChange={(e) => set(i, { ot_hours: Number(e.target.value) || 0 })} aria-label={`Overtime, ${dm(d.day)}`} /> : d.ot_hours || ''}</td>
              <td className="ts-task">{can ? (openTask === d.day || (d.tasks ?? '').length < 70
                  ? <input value={d.tasks ?? ''} onChange={(e) => set(i, { tasks: e.target.value })} onFocus={() => setOpenTask(d.day)} placeholder={d.kind === 'work' ? 'What was worked on (optional)' : ''} aria-label={`Work done, ${dm(d.day)}`} />
                  : <button className="linklike ts-more" onClick={() => setOpenTask(d.day)} title={d.tasks ?? ''}>{(d.tasks ?? '').slice(0, 90)}…</button>)
                : <span className="small" title={d.tasks ?? ''}>{compact ? (d.tasks ?? '').slice(0, 90) + ((d.tasks ?? '').length > 90 ? '…' : '') : d.tasks}</span>}</td>
              {hasStatus && <td className="small">{d.client_status ? <span className={`kind-pill ${/approved/i.test(d.client_status) ? 'ok' : /pend/i.test(d.client_status) ? 'pend' : 'bad'}`}>{d.client_status}</span> : ''}
                {can && d.client_status && /pend/i.test(d.client_status) && d.hours > 0 && !d.billed && <button className="linklike small" title="The client has approved it since: bill this day" onClick={() => set(i, { client_status: 'Approved', billed: d.hours >= 6 ? 1 : 0.5 })}> approved now</button>}</td>}
            </tr>
            {can && openTask === d.day && (d.tasks ?? '').length >= 70 && <tr className="ts-task-open"><td colSpan={hasStatus ? 7 : 6}><textarea value={d.tasks ?? ''} onChange={(e) => set(i, { tasks: e.target.value })} onBlur={() => setOpenTask(null)} autoFocus rows={3} /></td></tr>}
          </Fragment>))}</tbody>
      </table>
    </div>
  );
}

/** The month at a glance. */
export function TotalsBar({ days, workingDays, hourly }: { days: Day[]; workingDays?: number; hourly?: boolean }) {
  const t = dayTotals(days);
  const wd = workingDays ?? t.working_days;
  return (
    <div className="ts-totals">
      <div><span>Billable days</span><b>{t.days_worked}<small> of {wd}</small></b></div>
      <div><span>Hours</span><b>{t.hours}{t.ot_hours ? <small> + {t.ot_hours} OT</small> : null}</b></div>
      <div><span>Leave &amp; comp-off</span><b>{t.leave_days}{t.leave_unpaid ? <small> ({t.leave_unpaid} LOP)</small> : null}</b></div>
      {t.comp_earned > 0 && <div><span>Comp-off earned</span><b>{t.comp_earned}</b></div>}
      <div><span>Holidays</span><b>{t.holidays}</b></div>
      <div><span>Weekend days</span><b>{t.weekends}</b></div>
      {hourly ? <div><span>Billed on</span><b>hours</b></div> : <div><span>Billed on</span><b>{wd ? `${Math.round((t.days_worked / wd) * 1000) / 10}%` : '–'}<small> of the month</small></b></div>}
      {t.pending.length > 0 && <div className="warn"><span>Pending at client</span><b>{t.pending.map((d) => Number(d.slice(8))).join(', ')}</b></div>}
    </div>
  );
}

/** Quick fills for a month. */
export function fillWeekdays(days: Day[], hourly?: boolean): Day[] {
  return days.map((d) => (d.kind === 'unbooked' ? d : isWeekend(d.day) ? { ...d, kind: 'weekend', billed: 0, hours: 0 } : { ...d, kind: 'work', billed: 1, hours: 8, tasks: d.tasks }));
}
