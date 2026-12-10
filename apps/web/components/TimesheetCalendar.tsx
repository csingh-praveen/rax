'use client';
/**
 * The month as a calendar: one tile per day. Click a day (Shift-click or drag for several), then set them in one go:
 * working day, half day, leave, holiday, weekend, not on assignment, or hours. A panel shows the selected day in full.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/lib/ui';
import { type Day, withKind } from '@/components/TimesheetGrid';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LABEL: Record<Day['kind'], string> = { work: 'Working', leave: 'Leave', compoff: 'Comp-off', holiday: 'Holiday', weekend: 'Weekend', unbooked: 'Not on assignment' };

export function TimesheetCalendar({ days, onChange, hourly, editable, leaveManaged }: { days: Day[]; onChange?: (d: Day[]) => void; hourly?: boolean; editable?: boolean; leaveManaged?: boolean }) {
  const [sel, setSel] = useState<number[]>([]);
  const [anchor, setAnchor] = useState<number | null>(null);
  const dragFrom = useRef<number | null>(null);
  const [hours, setHours] = useState('8');
  const can = !!editable && !!onChange;
  useEffect(() => { const up = () => { dragFrom.current = null; }; window.addEventListener('mouseup', up); return () => window.removeEventListener('mouseup', up); }, []);
  useEffect(() => { setSel((s) => s.filter((i) => i < days.length)); }, [days.length]);

  const lead = useMemo(() => (days.length ? (new Date(days[0].day + 'T00:00:00Z').getUTCDay() + 6) % 7 : 0), [days]);
  const range = (a: number, b: number) => Array.from({ length: Math.abs(b - a) + 1 }, (_, k) => Math.min(a, b) + k);
  const apply = (f: (d: Day) => Day) => { if (!sel.length || !onChange) return; onChange(days.map((d, i) => (sel.includes(i) ? f(d) : d))); };
  const pick = (i: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchor !== null) setSel(range(anchor, i));
    else if (e.metaKey || e.ctrlKey) setSel((s) => (s.includes(i) ? s.filter((x) => x !== i) : [...s, i]));
    else { setSel(sel.length === 1 && sel[0] === i ? [] : [i]); setAnchor(i); }
  };
  const one = sel.length === 1 ? days[sel[0]] : null;
  const setOne = (patch: Partial<Day>) => onChange?.(days.map((d, i) => (i === sel[0] ? { ...d, ...patch } : d)));
  const weekdays = () => days.map((d, i) => ({ d, i })).filter(({ d }) => { const w = new Date(d.day + 'T00:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && d.kind !== 'unbooked'; }).map(({ i }) => i);

  return (
    <div className="tsc">
      {can && (
        <div className="tsc-bar">
          <span className="small muted">{sel.length ? <><b>{sel.length}</b> day{sel.length === 1 ? '' : 's'} selected · set as:</> : 'Click a day, Shift-click or drag for several, then set them:'}</span>
          <Button small disabled={!sel.length} onClick={() => apply((d) => ({ ...withKind(d, 'work'), billed: 1, hours: hourly ? d.hours || Number(hours) || 8 : 8 }))}>Working day</Button>
          <Button small disabled={!sel.length} onClick={() => apply((d) => ({ ...withKind(d, 'work'), billed: 0.5, hours: 4 }))}>Half day</Button>
          <Button small disabled={!sel.length} onClick={() => apply((d) => withKind(d, 'leave'))}>Leave</Button>
          <Button small disabled={!sel.length} onClick={() => apply((d) => withKind(d, 'compoff'))} title="A day off taken against comp-off or the leave balance">Comp-off</Button>
          {!leaveManaged && <Button small disabled={!sel.length} onClick={() => apply((d) => ({ ...withKind(d, 'leave'), billed: 1, hours: 0 }))} title="Leave the client pays for: billed as a working day">Paid leave</Button>}
          <Button small disabled={!sel.length} onClick={() => apply((d) => { const w = new Date(d.day + 'T00:00:00Z').getUTCDay(); const off = w === 0 || w === 6; return off || d.kind === 'holiday' ? { ...d, kind: off ? 'weekend' : 'holiday', hours: d.hours || 8, billed: 0, comp_earned: 1 } : d; })} title="For weekend or holiday days only. Worked on a weekend or holiday: adds a comp-off (paid day off) to the leave balance instead of billing the day">Worked: earn comp-off</Button>
          <Button small disabled={!sel.length} onClick={() => apply((d) => withKind(d, 'holiday'))}>Holiday</Button>
          <Button small disabled={!sel.length} onClick={() => apply((d) => withKind(d, 'weekend'))}>Weekend</Button>
          <Button small disabled={!sel.length} onClick={() => apply((d) => withKind(d, 'unbooked'))} title="Before joining or after leaving">Not on assignment</Button>
          {hourly && <span className="row" style={{ gap: 4 }}><input className="tsc-hours" type="number" min={0} max={24} step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} aria-label="Hours for the selected days" />
            <Button small disabled={!sel.length} onClick={() => apply((d) => { const h = Number(hours) || 0; return { ...d, kind: h > 0 && d.kind !== 'leave' ? 'work' : d.kind, hours: h, billed: h >= 6 ? 1 : h > 0 ? 0.5 : 0 }; })}>Set hours</Button></span>}
          <span style={{ flex: 1 }} />
          <Button small kind="ghost" onClick={() => setSel(weekdays())}>Select weekdays</Button>
          {sel.length > 0 && <Button small kind="ghost" onClick={() => setSel([])}>Clear</Button>}
        </div>
      )}
      <div className="tsc-body">
        <div className="tsc-grid" role="grid" aria-label="Days of the month">
          {DOW.map((d) => <div key={d} className="tsc-dow">{d}</div>)}
          {Array.from({ length: lead }, (_, k) => <div key={`e${k}`} className="tsc-empty" />)}
          {days.map((d, i) => {
            const pending = d.client_status && /pend|reject/i.test(d.client_status) && d.hours > 0;
            return (
              <button key={d.day} type="button" className={`tsc-day k-${d.kind}${sel.includes(i) ? ' on' : ''}${pending ? ' pending' : ''}`} aria-pressed={sel.includes(i)}
                onMouseDown={(e) => { if (!can) { pick(i, e); return; } if (!e.shiftKey && !e.metaKey && !e.ctrlKey) dragFrom.current = i; pick(i, e); }}
                onMouseEnter={() => { if (dragFrom.current !== null && dragFrom.current !== i) setSel(range(dragFrom.current, i)); }}
                title={d.tasks ?? undefined}>
                <span className="tsc-num">{Number(d.day.slice(8))}</span>
                <span className="tsc-kind">{d.kind === 'work' && Number(d.billed) === 0.5 ? 'Half day' : (d.kind === 'leave' || d.kind === 'compoff') ? `${LABEL[d.kind]}${Number(d.billed) ? ' · paid' : ' · LOP'}` : Number(d.comp_earned) > 0 ? `${LABEL[d.kind]} · worked` : LABEL[d.kind]}</span>
                {Number(d.comp_earned) > 0 && <span className="tsc-hrs">+{d.comp_earned} comp-off</span>}
                {(d.kind === 'work' || d.hours > 0) && <span className="tsc-hrs">{hourly ? `${d.hours} h` : Number(d.billed) === 1 ? '1 day' : Number(d.billed) ? `${d.billed} day` : 'not billed'}{d.ot_hours ? ` +${d.ot_hours} OT` : ''}</span>}
                {d.tasks && <span className="tsc-note" aria-label="Has remarks">✎</span>}
                {pending && <span className="tsc-flag">pending at client</span>}
              </button>
            );
          })}
        </div>
        <div className="tsc-side">
          {one ? <>
            <div className="tsc-side-title">{new Date(one.day + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}</div>
            <label className="field"><span className="field-label">Type</span><select disabled={!can} value={one.kind} onChange={(e) => onChange?.(days.map((d, i) => (i === sel[0] ? withKind(d, e.target.value as Day['kind']) : d)))}>{(Object.keys(LABEL) as Day['kind'][]).map((k) => <option key={k} value={k}>{LABEL[k]}</option>)}</select></label>
            {(one.kind === 'weekend' || one.kind === 'holiday') && <label className="check-line"><input type="checkbox" disabled={!can} checked={Number(one.comp_earned) > 0} onChange={(e) => setOne({ comp_earned: e.target.checked ? 1 : 0, hours: e.target.checked ? one.hours || 8 : one.hours, billed: e.target.checked ? 0 : one.billed })} /><span>Worked this day: add a comp-off (paid day off) to the leave balance</span></label>}
            <label className="field"><span className="field-label">Billable day</span><select disabled={!can} value={String(one.billed)} onChange={(e) => setOne({ billed: Number(e.target.value), ...(hourly ? {} : { hours: Number(e.target.value) * 8 }) })}><option value="0">Not billed</option><option value="0.5">Half</option><option value="1">Full</option>{![0, 0.5, 1].includes(Number(one.billed)) && <option value={String(one.billed)}>{one.billed}</option>}</select></label>
            <div className="row" style={{ gap: 8 }}>
              <label className="field" style={{ flex: 1 }}><span className="field-label">Hours</span><input disabled={!can} type="number" min={0} max={24} step="0.25" value={one.hours || ''} placeholder="0" onChange={(e) => { const h = Number(e.target.value) || 0; setOne({ hours: h, ...(hourly ? { billed: h >= 6 ? 1 : h > 0 ? 0.5 : 0 } : {}) }); }} /></label>
              <label className="field" style={{ flex: 1 }}><span className="field-label">Overtime</span><input disabled={!can} type="number" min={0} max={16} step="0.25" value={one.ot_hours || ''} placeholder="0" onChange={(e) => setOne({ ot_hours: Number(e.target.value) || 0 })} /></label>
            </div>
            <label className="field"><span className="field-label">Work done / remarks</span><textarea disabled={!can} rows={4} value={one.tasks ?? ''} onChange={(e) => setOne({ tasks: e.target.value })} placeholder={one.kind === 'work' ? 'What was worked on (optional)' : ''} /></label>
            {one.client_status && <div className="small">Client: <b>{one.client_status}</b>{can && /pend/i.test(one.client_status) && one.hours > 0 && !one.billed && <> · <button className="linklike" onClick={() => setOne({ client_status: 'Approved', billed: one.hours >= 6 ? 1 : 0.5 })}>approved now: bill it</button></>}</div>}
          </> : <div className="small muted">{sel.length > 1 ? `${sel.length} days selected. Use the buttons above to set them all at once.` : can ? 'Select a day to see and change its hours and remarks.' : 'Select a day to see its details.'}
            <div className="tsc-legend">{(['work', 'leave', 'compoff', 'holiday', 'weekend', 'unbooked'] as Day['kind'][]).map((k) => <span key={k}><i className={`k-${k}`} />{LABEL[k]}</span>)}</div></div>}
        </div>
      </div>
    </div>
  );
}
