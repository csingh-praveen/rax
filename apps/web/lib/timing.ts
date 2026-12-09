const SHIFT: Record<string, string> = { general: 'General (India day) shift', us: 'US shift', uk: 'UK shift', apac: 'APAC shift', night: 'Night shift', rotational: 'Rotational shifts', flexible: 'Flexible hours' };
const ampm = (v?: string | null) => { if (!v) return ''; const [h, m] = v.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
/** "UK shift · 2 PM – 11 PM IST · Mon-Fri · 4 hours overlap with EST" */
export function timingLabel(r: any) {
  return [r.work_shift ? SHIFT[r.work_shift] ?? r.work_shift : null, r.work_start || r.work_end ? `${ampm(r.work_start)} – ${ampm(r.work_end)}${r.work_timezone ? ` ${r.work_timezone}` : ''}` : null,
    r.work_shift || r.work_start ? r.work_days : null, r.work_timing_notes].filter(Boolean).join(' · ');
}
