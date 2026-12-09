/** Work timings from JD text: "2 PM to 11 PM IST", "UK shift", "Mon-Fri", "overlap with EST". */
export interface Timings { work_shift?: string; work_start?: string; work_end?: string; work_timezone?: string; work_days?: string; work_timing_notes?: string }

const TZ = /\b(IST|EST|EDT|CST|CDT|PST|PDT|MST|GMT|BST|CET|CEST|SGT|AEST|AEDT|GST|UTC)\b/;
const hhmm = (h: number, m: number, ap?: string) => {
  let hh = h;
  if (ap) { const pm = /p/i.test(ap); if (pm && hh < 12) hh += 12; if (!pm && hh === 12) hh = 0; }
  return `${String(hh).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

export function parseTimings(text: string): Timings {
  const t = text.replace(/\s+/g, ' ');
  const out: Timings = {};
  const T = String.raw`(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?`;
  // the first range that is clearly a time (am/pm or minutes): "5-9 years" is skipped
  const range = [...t.matchAll(new RegExp(`${T}\\s*(?:-|–|—|to|till|until)\\s*${T}\\s*(?:\\(?\\s*(IST|EST|EDT|CST|CDT|PST|PDT|MST|GMT|BST|CET|CEST|SGT|AEST|AEDT|GST|UTC)\\s*\\)?)?`, 'gi'))]
    .find((m) => m[3] || m[6] || m[2] || m[5]);
  if (range && (range[3] || range[6] || range[2] || range[5])) {
    const [, h1, m1, a1, h2, m2, a2, tz] = range;
    if (+h1 <= 24 && +h2 <= 24) {
      out.work_start = hhmm(+h1, +(m1 ?? 0), a1 ?? (a2 && +h1 <= +h2 ? a2 : undefined));
      out.work_end = hhmm(+h2, +(m2 ?? 0), a2);
      if (tz) out.work_timezone = tz.toUpperCase();
    }
  }
  // a time zone named only in "overlap with EST" is the client's, not the shift's; Indian JDs mean IST otherwise
  if (!out.work_timezone) out.work_timezone = t.replace(/overlap(?:ping)?\s+with\s+\w+/gi, '').match(TZ)?.[1] ?? (out.work_start ? 'IST' : undefined);
  const shift = t.match(/\b(us|usa|uk|emea|apac|australia|night|general|day|rotational|rotating|flexible|afternoon|evening)\s+shifts?\b/i)?.[1]?.toLowerCase();
  if (shift) out.work_shift = ({ usa: 'us', emea: 'uk', australia: 'apac', rotating: 'rotational', day: 'general', afternoon: 'uk', evening: 'uk' } as Record<string, string>)[shift] ?? shift;
  if (!out.work_shift && /flexible (work(ing)? )?(hours|timings)/i.test(t)) out.work_shift = 'flexible';
  if (!out.work_shift && out.work_start) {
    const h = +out.work_start.slice(0, 2);
    out.work_shift = h >= 17 || h < 4 ? 'us' : h >= 12 ? 'uk' : 'general';
  }
  const days = t.match(/\b(mon(?:day)?\s*(?:-|–|to)\s*(?:fri|sat)(?:day|urday)?|5 days? (?:a|per) week|6 days? (?:a|per) week|weekdays)\b/i)?.[1];
  if (days) out.work_days = /6/.test(days) || /sat/i.test(days) ? 'Mon-Sat' : 'Mon-Fri';
  const overlap = t.match(/(\d+)\s*(?:-|to)?\s*(\d+)?\s*hours?\s+(?:of\s+)?overlap\s+with\s+([A-Za-z ]{2,25}?)(?:\s+(?:time|hours|team|business))?(?:[.,;]|$)/i)
    ?? t.match(/overlap(?:ping)?\s+with\s+([A-Za-z ]{2,25}?)\s+(?:time|hours|business hours|team)/i);
  if (overlap) out.work_timing_notes = overlap[0].replace(/[.,;]$/, '').trim();
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v)) as Timings;
}

const SHIFT: Record<string, string> = { general: 'General (India day) shift', us: 'US shift', uk: 'UK shift', apac: 'APAC shift', night: 'Night shift', rotational: 'Rotational shifts', flexible: 'Flexible hours' };
const ampm = (v?: string | null) => { if (!v) return ''; const [h, m] = v.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
/** "UK shift · 2 PM – 11 PM IST · Mon-Fri · 4 hours overlap with EST" */
export function timingLabel(r: any) {
  return [r.work_shift ? SHIFT[r.work_shift] ?? r.work_shift : null, r.work_start || r.work_end ? `${ampm(r.work_start)} – ${ampm(r.work_end)}${r.work_timezone ? ` ${r.work_timezone}` : ''}` : r.work_timezone,
    r.work_days, r.work_timing_notes].filter(Boolean).join(' · ');
}
