/**
 * Reading client timesheet files into the day-by-day form.
 *
 * Layouts recognised (from real client files):
 *  - daily_list      one row per date: Date | Working Day | Billed Day | Remarks, with a header block
 *                    (Resource Name, Start/End date, Approving Manager, Account/Project) and a leave summary
 *                    (Calendar days, Working days, Leave carry/allowed/taken/LOP, Total billed days, carry forward).
 *                    Also any sheet with a Date column and Hours / Billable columns.
 *  - task_grid       tasks down the side, dates across the top, hours in the cells (Name/Role/Engagement/From/To).
 *  - booking_report  a client's "Time Booking Report" PDF: one booking per date with billable hours and the
 *                    client's approval status, plus totals (days booked / approved / leave / weekend & holidays).
 * Nothing is saved here: the result is shown for checking first.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { q } from '../db/index.js';
import { readSpreadsheet, cellDate, textDate, type Cell, type Sheet } from './sheets.js';
import { nameSimilarity } from './dedupe.js';
import { extractTextFrom } from './extract.js';
import { type Day, type DayKind, HOURS_PER_DAY, isWeekend, totals, defaultDays } from './timesheetForm.js';

export interface Parsed {
  format: 'daily_list' | 'task_grid' | 'booking_report';
  format_label: string;
  name: string | null; employee_ref: string | null; project: string | null; manager: string | null; role: string | null;
  period_start: string | null; period_end: string | null;
  days: Day[];
  declared: Partial<Record<'calendar_days' | 'working_days' | 'billed_days' | 'total_hours' | 'booked_days' | 'approved_days' | 'leave_days' | 'weekends_holidays', number>>;
  leave: { carry_in?: number | null; allowed?: number | null; taken?: number | null; lop?: number | null; carry_out?: number | null };
  notes: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const txt = (c: Cell) => (c == null ? '' : String(c)).replace(/\s+/g, ' ').trim();
const num = (c: Cell): number | null => (typeof c === 'number' ? c : c != null && /^\s*-?\d+(\.\d+)?\s*$/.test(String(c)) ? Number(c) : null);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthEndOf = (day: string) => { const d = new Date(day + 'T00:00:00Z'); return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); };
const monthStartOf = (day: string) => day.slice(0, 8) + '01';
/** Billable day from hours: a full day from 6 h, half a day for less. */
const billedFromHours = (h: number) => (h >= 6 ? 1 : h > 0 ? 0.5 : 0);
/** "30min", "1h 30m", "1.5 hrs", "2:30" -> hours */
export function durationHours(c: Cell): number | null {
  if (typeof c === 'number') return c >= 0 && c <= 24 ? c : null;
  const s = txt(c).toLowerCase();
  if (!s) return null;
  let m = /^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)?$/.exec(s); if (m) return Number(m[1]);
  m = /^(\d+):(\d{2})$/.exec(s); if (m) return Number(m[1]) + Number(m[2]) / 60;
  let h = 0, hit = false;
  for (const x of s.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)\b/g)) { hit = true; h += /^m/.test(x[2]) ? Number(x[1]) / 60 : Number(x[1]); }
  return hit ? r2(h) : null;
}

// ---------------------------------------------------------------- header fields ("Label | value" anywhere near the top)
const LABELS: [keyof Pick<Parsed, 'name' | 'employee_ref' | 'project' | 'manager' | 'role'> | 'start' | 'end' | 'month', RegExp][] = [
  ['employee_ref', /^(employee|emp\.?|resource|associate|consultant|staff)\s*(id|no\.?|number|code)$/i],
  ['name', /^((resource|employee|consultant|contractor|associate|candidate|person)\s*)?name$/i],
  ['start', /^(start\s*date|from(\s*date)?|period\s*from|week\s*start)$/i],
  ['end', /^(end\s*date|to(\s*date)?|period\s*to|till)$/i],
  ['manager', /^(approving\s*manager|approver|approved\s*by|reporting\s*manager|manager|project\s*manager|client\s*manager)$/i],
  ['project', /^(account\s*\/\s*project|account|project(\s*name)?|engagement|client)$/i],
  ['role', /^(role|designation|position)$/i],
  ['month', /^(month|period)$/i],
];
function headerFields(rows: Cell[][], upTo: number, date1904: boolean) {
  const out: Record<string, any> = {};
  for (let r = 0; r < Math.min(rows.length, upTo); r++) {
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      const label = txt(row[c]).replace(/[:*]+$/, '').trim();
      if (!label || label.length > 40) continue;
      const hit = LABELS.find(([, re]) => re.test(label));
      if (!hit || out[hit[0]] != null) continue;
      const val = row.slice(c + 1).find((x) => txt(x) !== '');
      if (val == null) continue;
      out[hit[0]] = hit[0] === 'start' || hit[0] === 'end' ? cellDate(val, date1904) : txt(val);
    }
  }
  return out;
}

/** A row of labels with numbers under them (Calendar days | Working days | Leave taken | Total billed days …). */
function summaryBlock(rows: Cell[][]) {
  const map: [string, RegExp][] = [
    ['calendar_days', /calendar\s*days/i], ['working_days', /^working\s*days|^no\.?\s*of\s*working/i], ['carry_in', /carry.*(last|previous|from)/i],
    ['allowed', /leave\s*allowed|leave\s*entitle/i], ['taken', /leave\s*taken|leaves?\s*availed/i], ['lop', /\blop\b|loss\s*of\s*pay/i],
    ['billed_days', /billed\s*days|billable\s*days|days\s*billed/i], ['carry_out', /carry.*(forward|next)/i], ['total_hours', /^total\s*hours|billable\s*hours/i],
  ];
  for (let r = 0; r < Math.min(rows.length - 1, 15); r++) {
    const found: Record<string, number | null> = {};
    (rows[r] ?? []).forEach((cell, c) => {
      const label = txt(cell);
      const hit = label && map.find(([, re]) => re.test(label));
      if (hit) found[hit[0]] = num((rows[r + 1] ?? [])[c] ?? null);
    });
    if (Object.keys(found).length >= 2) return found;
  }
  return {};
}

function kindFrom(day: string, remark: string, worked: boolean, workingFlag: number | null): DayKind {
  const r = remark.toLowerCase();
  if (/holiday/.test(r) && !worked) return 'holiday';
  if (/leave|day off|absent|sick|\bpto\b|vacation|comp\s*off/.test(r)) return 'leave';
  if (isWeekend(day) && (workingFlag === 0 || workingFlag === null) && !(worked && workingFlag === null)) return 'weekend';
  if (isWeekend(day) && /week\s*end|weekend|saturday|sunday/.test(r)) return 'weekend';
  if (!isWeekend(day) && workingFlag === 0) return /leave/.test(r) ? 'leave' : 'holiday';
  return isWeekend(day) && !worked ? 'weekend' : 'work';
}

// ---------------------------------------------------------------- 1. one row per date
function readDailyList(sheet: Sheet, date1904: boolean): Parsed | null {
  const rows = sheet.rows;
  let hr = -1, cols: Record<string, number> = {};
  for (let r = 0; r < Math.min(rows.length, 40) && hr < 0; r++) {
    const row = (rows[r] ?? []).map(txt);
    const date = row.findIndex((x) => /^(date|day\s*date|work\s*date)$/i.test(x));
    if (date < 0) continue;
    const find = (re: RegExp) => row.findIndex((x, i) => i !== date && re.test(x));
    const c = { date, working: find(/^working\s*day/i), billed: find(/billed|billable\s*day|^bill(able)?$/i), hours: find(/hours?|billable\s*time|effort/i),
      ot: find(/^(ot|over\s*time)/i), remarks: find(/remark|comment|task|activity|description|notes?/i), status: find(/status|approval/i) };
    if (c.working < 0 && c.billed < 0 && c.hours < 0) continue;
    hr = r; cols = c;
  }
  if (hr < 0) return null;
  const head = headerFields(rows, hr, date1904);
  const days: Day[] = [];
  let misses = 0;
  for (let r = hr + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const day = cellDate(row[cols.date] ?? null, date1904);
    if (!day) { if (++misses > 3 && days.length) break; continue; }
    misses = 0;
    const working = cols.working >= 0 ? num(row[cols.working] ?? null) : null;
    const hours = cols.hours >= 0 ? durationHours(row[cols.hours] ?? null) : null;
    let billed = cols.billed >= 0 ? num(row[cols.billed] ?? null) : null;
    if (billed == null) billed = hours != null ? billedFromHours(hours) : working ?? 0;
    const remark = cols.remarks >= 0 ? txt(row[cols.remarks] ?? null) : '';
    const kind = kindFrom(day, remark, (billed ?? 0) > 0 || (hours ?? 0) > 0, working);
    days.push({ day, kind, billed: Math.min(1, Math.max(0, billed ?? 0)), hours: r2(hours ?? (billed ?? 0) * HOURS_PER_DAY), ot_hours: cols.ot >= 0 ? (durationHours(row[cols.ot] ?? null) ?? 0) : 0,
      tasks: remark || null, client_status: cols.status >= 0 ? txt(row[cols.status] ?? null) || null : null });
  }
  if (days.length < 5) return null;
  const sum = summaryBlock(rows);
  const notes: string[] = [];
  const weekendWorked = days.filter((d) => d.kind === 'weekend' && /work/i.test(d.tasks ?? '') && d.billed === 0);
  if (weekendWorked.length) notes.push(`${weekendWorked.length} weekend day(s) mention work but are not billed in the file (${weekendWorked.map((d) => d.day.slice(8)).join(', ')})`);
  return {
    format: 'daily_list', format_label: 'Daily sheet (one row per date)',
    name: head.name ?? null, employee_ref: head.employee_ref ?? null, project: head.project ?? null, manager: head.manager ?? null, role: head.role ?? null,
    period_start: head.start ?? days[0].day, period_end: head.end ?? days[days.length - 1].day, days,
    declared: { calendar_days: sum.calendar_days ?? undefined, working_days: sum.working_days ?? undefined, billed_days: sum.billed_days ?? undefined, total_hours: sum.total_hours ?? undefined },
    leave: { carry_in: sum.carry_in, allowed: sum.allowed, taken: sum.taken, lop: sum.lop, carry_out: sum.carry_out }, notes,
  } as Parsed;
}

// ---------------------------------------------------------------- 2. tasks down, dates across
function readTaskGrid(sheet: Sheet, date1904: boolean): Parsed | null {
  const rows = sheet.rows;
  let dr = -1, dateCols: { col: number; day: string }[] = [];
  for (let r = 0; r < Math.min(rows.length, 40); r++) {
    const ds = (rows[r] ?? []).map((c, col) => ({ col, day: cellDate(c, date1904) })).filter((x) => x.day) as { col: number; day: string }[];
    if (ds.length >= 7 && ds.length > dateCols.length) { dr = r; dateCols = ds; }
  }
  if (dr < 0) return null;
  const firstDateCol = dateCols[0].col, lastDateCol = dateCols[dateCols.length - 1].col;
  const label = (row: Cell[]) => row.slice(0, firstDateCol).map(txt).filter(Boolean).join(' ').trim();
  const head = headerFields(rows, dr, date1904);
  const perDay = new Map<string, { hours: number; text: number; tasks: string[] }>();
  for (const { day } of dateCols) perDay.set(day, { hours: 0, text: 0, tasks: [] });
  let declaredTotal: number | null = null, stringNotes = 0;
  for (let r = 0; r < rows.length; r++) {
    if (r === dr) continue;
    const row = rows[r] ?? [];
    const lab = label(row);
    if (/^total/i.test(lab)) { // the file's own total: the cell after the last date
      const t = num(row[lastDateCol + 1] ?? null); if (t != null) declaredTotal = t;
      continue;
    }
    if (r < dr) continue;
    for (const { col, day } of dateCols) {
      const c = row[col] ?? null;
      if (c == null || txt(c) === '') continue;
      const slot = perDay.get(day)!;
      if (typeof c === 'number') { if (c > 0 && c <= 24) { slot.hours += c; slot.tasks.push(`${lab || 'Work'} (${r2(c)} h)`); } }
      else { const h = durationHours(c); if (h != null) { slot.text += h; stringNotes++; slot.tasks.push(`${lab || 'Work'} (${txt(c)})`); } }
    }
  }
  const days: Day[] = dateCols.map(({ day }) => {
    const s = perDay.get(day)!;
    const hours = r2(s.hours > 0 ? s.hours : s.text); // short notes like "30min" count only on days with nothing else
    const kind: DayKind = hours > 0 ? 'work' : isWeekend(day) ? 'weekend' : 'leave';
    return { day, kind, billed: billedFromHours(hours), hours, ot_hours: 0, tasks: s.tasks.join('; ').slice(0, 2000) || (kind === 'leave' ? 'No hours entered' : null), client_status: null };
  });
  const notes: string[] = [];
  if (stringNotes) notes.push(`Entries written as text (like “30min” stand-ups) are kept as notes; only on days without numbers do they count as hours`);
  const empty = days.filter((d) => d.kind === 'leave');
  if (empty.length) notes.push(`No hours on ${empty.length} weekday(s) (${empty.map((d) => d.day.slice(8)).join(', ')}): marked as leave, change to holiday if they were`);
  return {
    format: 'task_grid', format_label: 'Task grid (hours per task per day)',
    name: head.name ?? null, employee_ref: head.employee_ref ?? null, project: head.project ?? null, manager: head.manager ?? null, role: head.role ?? null,
    period_start: head.start ?? dateCols[0].day, period_end: head.end ?? dateCols[dateCols.length - 1].day, days,
    declared: { total_hours: declaredTotal ?? undefined }, leave: {}, notes,
  } as Parsed;
}

// ---------------------------------------------------------------- 3. client time booking report (PDF)
async function pdftotext(buf: Buffer, args: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rax-pdf-'));
  try {
    const src = join(dir, 'in.pdf');
    await writeFile(src, buf);
    return await new Promise<string>((res, rej) => execFile('pdftotext', [...args, src, '-'], { maxBuffer: 30 * 1024 * 1024, timeout: 60_000 }, (e, out) => (e ? rej(e) : res(out))));
  } finally { await rm(dir, { recursive: true, force: true }); }
}
interface Word { x: number; y: number; x2: number; y2: number; t: string; cy: number }
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** Words per page; each word also carries the vertical centre of its text block (a table cell), so a cell stays in one row. */
function pagesOfWords(html: string): Word[][] {
  return [...html.matchAll(/<page\b[^>]*>([\s\S]*?)<\/page>/g)].map((pg) => [...pg[1].matchAll(/<block xMin="[\d.]+" yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">([\s\S]*?)<\/block>/g)]
    .flatMap((b) => { const cy = (+b[1] + +b[2]) / 2; return [...b[3].matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)]
      .map((m) => ({ x: +m[1], y: +m[2], x2: +m[3], y2: +m[4], t: unesc(m[5]), cy })); }));
}

/**
 * Without pdftotext (poppler): words and their positions from pdf.js, which the app already bundles.
 * Lines of the same cell (same left edge, stacked closely) are grouped so a cell keeps one vertical centre, like pdftotext's blocks.
 */
async function pdfjsPages(buf: Buffer): Promise<{ pages: Word[][]; text: string }> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const pages: Word[][] = []; const textLines: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const H = page.getViewport({ scale: 1 }).height;
    const items = ((await page.getTextContent()).items as any[]).filter((it) => it.str && it.str.trim())
      .map((it) => { const h = Math.abs(it.transform[3]) || it.height || 8; const x = it.transform[4]; const y = H - it.transform[5] - h; return { str: String(it.str), x, y, x2: x + (it.width || 0), y2: y + h, h }; });
    // cells: items sharing a left edge, each starting just below the previous one
    const sorted = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
    const cellOf = new Map<any, number>(); const cells: { y: number; y2: number }[] = [];
    for (const it of sorted) {
      const prev = cells.length ? sorted.filter((o) => cellOf.has(o) && Math.abs(o.x - it.x) < 1.5 && it.y - o.y2 < o.h * 0.9 && it.y >= o.y).pop() : undefined;
      if (prev) { const c = cellOf.get(prev)!; cellOf.set(it, c); cells[c].y2 = Math.max(cells[c].y2, it.y2); }
      else { cellOf.set(it, cells.length); cells.push({ y: it.y, y2: it.y2 }); }
    }
    const words: Word[] = [];
    for (const it of items) {
      const c = cells[cellOf.get(it)!]; const cy = (c.y + c.y2) / 2;
      let off = 0;
      for (const part of it.str.split(/(\s+)/)) {
        if (part.trim()) { const w = (it.x2 - it.x) * (part.length / Math.max(1, it.str.length)); const x = it.x + (it.x2 - it.x) * (off / Math.max(1, it.str.length)); words.push({ x, y: it.y, x2: x + w, y2: it.y2, t: part, cy }); }
        off += part.length;
      }
    }
    pages.push(words);
    // a text version with wide gaps as double spaces, enough for the header fields
    const lines = new Map<number, typeof items>();
    for (const it of items) { const k = [...lines.keys()].find((y) => Math.abs(y - it.y) < 2.5) ?? it.y; lines.set(k, [...(lines.get(k) ?? []), it]); }
    for (const [, ls] of [...lines.entries()].sort((a, b) => a[0] - b[0])) {
      ls.sort((a, b) => a.x - b.x);
      textLines.push(ls.reduce((acc, it, i) => acc + (i === 0 ? '' : it.x - ls[i - 1].x2 > 12 ? '    ' : ' ') + it.str, ''));
    }
  }
  return { pages, text: textLines.join('\n') };
}

/** Header totals and fields from the report text. */
function bookingHeader(text: string) {
  const field = (re: RegExp) => re.exec(text)?.[1]?.trim() ?? null;
  const tot = (re: RegExp) => { const v = field(re); return v != null ? Number(v) : undefined; };
  return {
    name: field(/^\s*(?:Employee\s*|Resource\s*)?Name\s*:\s*(.+?)(?:\s{2,}|$)/im),
    employee: field(/Employee\s*(?:ID|Code|No\.?)\s*:\s*(\S+)/i),
    start: textDate(field(/Start\s*Date\s*:\s*([0-9]{1,2}[\s-][A-Za-z]{3,9}[\s-][0-9]{4})/i) ?? ''),
    end: textDate(field(/End\s*Date\s*:\s*([0-9]{1,2}[\s-][A-Za-z]{3,9}[\s-][0-9]{4})/i) ?? ''),
    // the totals are written with a decimal ("19.0"), which keeps them apart from dates on the same lines
    declared: {
      booked_days: tot(/days\s*Booked\s*:\s*(\d+\.\d+)/i), approved_days: tot(/days\s*Approved\s*:\s*(\d+\.\d+)/i),
      leave_days: tot(/booked\s*as\s*Leave\s*:\s*(\d+\.\d+)/i), weekends_holidays: tot(/Week\s*End\s*\/[\s\S]{0,200}?:\s*(\d+\.\d+)/i),
    },
  };
}

/**
 * The booking table, from word positions: columns from the header words (Date, Project, Activity, Comments, Billable,
 * Non Billable, Approval), rows split half-way between dates, so multi-line comments stay with their own day.
 */
function bookingRows(pages: Word[][], year: string): { days: Day[]; project: string | null } {
  const days: Day[] = [];
  let project: string | null = null;
  let cols: Record<string, number> | null = null;
  const MON = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec';
  for (const words of pages) {
    const byLine = (ws: Word[]) => ws.sort((a, b) => (Math.abs(a.y - b.y) < 3 ? a.x - b.x : a.y - b.y));
    // the details header: "Date" with "Activity"/"Comments" on the same band
    const head = words.find((w) => w.t === 'Date' && words.some((v) => /^(Activity|Comments)$/.test(v.t) && Math.abs(v.y - w.y) < 4));
    if (head) {
      const at = (re: RegExp) => words.find((w) => re.test(w.t) && Math.abs(w.y - head.y) < 4)?.x ?? -1;
      cols = { date: head.x, project: at(/^Project$/), fli: at(/^Financial$/), activity: at(/^Activity$/), comments: at(/^Comments$/), billable: at(/^Billable$/), non: at(/^Non$/), status: at(/^Approval$/), booked: at(/^Booked$/) };
    }
    if (!cols) continue;
    const c = cols;
    const top = head ? Math.max(...words.filter((w) => Math.abs(w.y - head.y) < 30 && w.x >= head.x - 2).map((w) => w.y2)) : 0;
    const end = words.find((w) => /^For$/.test(w.t) && words.some((v) => v.t === 'Consultant:' && Math.abs(v.y - w.y) < 3))?.y ?? Infinity;
    // a row: "dd" + "Mon" in the date column, the year just below
    const dateWords = words.filter((w) => w.x < c.project - 2 && /^\d{1,2}$/.test(w.t) && w.y > top && w.y < end)
      .map((w) => ({ w, mon: words.find((v) => new RegExp(`^(${MON})$`).test(v.t) && Math.abs(v.y - w.y) < 3 && v.x > w.x && v.x < c.project), yr: words.find((v) => /^\d{4}$/.test(v.t) && v.x < c.project && v.y > w.y && v.y - w.y < 16) }))
      .filter((d) => d.mon);
    const centers = dateWords.map((d) => ({ ...d, cy: d.yr ? (d.w.y + d.yr.y2) / 2 : (d.w.y + d.w.y2) / 2 }));
    centers.forEach((d, k) => {
      const from = k === 0 ? top : (centers[k - 1].cy + d.cy) / 2, to = k === centers.length - 1 ? Math.min(end, d.cy + 60) : (d.cy + centers[k + 1].cy) / 2;
      const inRow = words.filter((w) => w.cy >= from && w.cy < to);
      const colText = (x1: number, x2: number) => byLine(inRow.filter((w) => w.x >= x1 - 2 && w.x < x2 - 2)).map((w) => w.t).join(' ').trim();
      const day = textDate(`${d.w.t} ${d.mon!.t} ${d.yr?.t ?? year}`);
      if (!day) return;
      const activity = colText(c.activity, c.comments > 0 ? c.comments : c.billable);
      const comments = c.comments > 0 ? colText(c.comments, c.billable) : '';
      const billable = Number(colText(c.billable, c.non > 0 ? c.non : c.status).match(/\d+(\.\d+)?/)?.[0] ?? 0);
      const status = (colText(c.status, c.booked > 0 ? c.booked : 9999).match(/[A-Za-z]+/)?.[0] ?? '') || null;
      if (!project && c.project > 0) project = colText(c.project, c.fli > 0 ? c.fli : c.activity) || null;
      const off = /week\s*end|holiday/i.test(activity);
      let kind: DayKind = 'work';
      if (!billable) kind = isWeekend(day) ? 'weekend' : /holiday/i.test(activity) ? 'holiday' : /leave/i.test(activity) ? 'leave' : off ? 'holiday' : 'work';
      const approved = !status || /approved/i.test(status);
      days.push({ day, kind, billed: approved ? billedFromHours(billable) : 0, hours: r2(billable), ot_hours: 0,
        tasks: (off ? '' : [activity, comments].filter(Boolean).join(': ')).slice(0, 2000) || (off ? activity : null), client_status: billable ? status : null });
    });
  }
  return { days, project };
}

async function readBookingReport(buf: Buffer | null, textIn?: string): Promise<Parsed | null> {
  const text = textIn ?? (buf ? await pdftotext(buf, ['-layout']) : '');
  if (!/booking|timesheet|time\s*sheet|billable/i.test(text)) return null;
  const h = bookingHeader(text);
  const year = (h.start ?? h.end ?? '').slice(0, 4) || String(new Date().getUTCFullYear());
  let rows: { days: Day[]; project: string | null } = { days: [], project: null };
  if (buf) { try { rows = bookingRows(pagesOfWords(await pdftotext(buf, ['-bbox-layout'])), year); } catch { /* no pdftotext: pdf.js below */ } }
  if (buf && rows.days.length < 5) { try { rows = bookingRows((await pdfjsPages(buf)).pages, year); } catch { /* fall back below */ } }
  if (rows.days.length < 5) { // no word positions (or another layout): dates and hours line by line
    const re = new RegExp(`(\\d{1,2})\\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\s+(\\d{4})?[^\\n]*?(?:(\\d+\\.\\d{2})\\s+(\\d+\\.\\d{2})\\s+(Approved|Pending|Rejected))?`, 'g');
    rows.days = [...text.matchAll(re)].map((m) => {
      const day = textDate(`${m[1]} ${m[2]} ${m[3] ?? year}`)!; const hours = m[4] ? Number(m[4]) : 0; const status = m[6] ?? null;
      return { day, kind: (hours ? 'work' : isWeekend(day) ? 'weekend' : 'holiday') as DayKind, billed: !status || /approved/i.test(status) ? billedFromHours(hours) : 0, hours, ot_hours: 0, tasks: null, client_status: hours ? status : null };
    }).filter((d) => d.day);
  }
  const seen = new Set<string>(); const days = rows.days.filter((d) => !seen.has(d.day) && seen.add(d.day));
  if (days.length < 5) return null;
  const s = h.start ?? days[0].day, e = h.end ?? days[days.length - 1].day;
  // dates the report leaves out were not booked at all
  const missing = defaultDays(s, e).filter((d) => !seen.has(d.day));
  for (const m of missing) days.push({ ...m, billed: 0, hours: 0, tasks: m.kind === 'weekend' ? null : 'Not booked in the client’s report' });
  days.sort((a, b) => a.day.localeCompare(b.day));
  const notes: string[] = [];
  const pending = days.filter((d) => d.client_status && !/approved/i.test(d.client_status) && d.hours > 0);
  if (pending.length) notes.push(`${pending.map((d) => `${Number(d.day.slice(8))} ${new Date(d.day + 'T00:00:00Z').toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} is ${d.client_status?.toLowerCase()}`).join(', ')} at the client: not counted as billable until approved (tick it in the form once it is)`);
  const nb = missing.filter((m) => m.kind === 'work');
  if (nb.length) notes.push(`${nb.length} weekday(s) not booked at all (${nb.map((d) => Number(d.day.slice(8))).join(', ')})`);
  const leaveBilled = days.filter((d) => d.hours > 0 && /leave/i.test(d.tasks ?? ''));
  if (leaveBilled.length) notes.push(`${leaveBilled.length} day(s) booked as billable but described as leave (${leaveBilled.map((d) => Number(d.day.slice(8))).join(', ')}): billed as the client approved them`);
  return {
    format: 'booking_report', format_label: 'Client time booking report (PDF)',
    name: h.name, employee_ref: h.employee, project: rows.project, manager: null, role: null, period_start: s, period_end: e, days, declared: h.declared, leave: {}, notes,
  } as Parsed;
}

// ---------------------------------------------------------------- any file
const MONTH_IN_NAME = /(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*[\s_-]*'?(\d{2,4})/i;
/** Read one timesheet file. `fallbackPeriod` (yyyy-mm) is used only when neither the file nor its name says which month. */
export async function readTimesheetFile(buf: Buffer, filename: string, fallbackPeriod?: string): Promise<Parsed> {
  const ext = (/\.(\w+)$/.exec(filename)?.[1] ?? '').toLowerCase();
  let parsed: Parsed | null = null;
  if (['xlsx', 'xlsm', 'xls', 'ods', 'csv'].includes(ext)) {
    const { sheets, date1904 } = await readSpreadsheet(buf, filename);
    for (const sh of sheets) { parsed = readDailyList(sh, date1904) ?? readTaskGrid(sh, date1904); if (parsed) break; }
    if (!parsed) throw new Error('No dates found: expected a row per date (Date | Working/Billed day | Hours) or dates across the top with hours under them');
  } else if (ext === 'pdf') {
    let text = '';
    try { text = await pdftotext(buf, ['-layout']); } catch { try { text = (await pdfjsPages(buf)).text; } catch { text = (await extractTextFrom(buf, 'application/pdf', filename)).text; } }
    parsed = await readBookingReport(buf, text);
    if (!parsed) throw new Error(text.trim().length < 40 ? 'This PDF has no readable text (a scan?): enter the days in the form and attach the file as proof' : 'No dated bookings found in this PDF');
  } else if (['docx', 'doc', 'txt'].includes(ext)) {
    const { text } = await extractTextFrom(buf, ext === 'txt' ? 'text/plain' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename);
    parsed = await readBookingReport(null, text);
    if (!parsed) throw new Error('No dated bookings found in this document');
  } else throw new Error('Use an Excel, CSV or PDF timesheet');
  // keep to one month: the period the file states, or the month most of its days fall in
  const counts = new Map<string, number>();
  for (const d of parsed.days) counts.set(d.day.slice(0, 7), (counts.get(d.day.slice(0, 7)) ?? 0) + 1);
  let month: string | undefined = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!month) { const m = MONTH_IN_NAME.exec(filename); if (m) { const y = m[2].length === 2 ? `20${m[2]}` : m[2]; month = `${y}-${String(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0')}`; } }
  month ??= fallbackPeriod;
  if (!month) throw new Error('Could not tell which month this timesheet is for');
  const m0: string = month;
  const ps = `${m0}-01`, pe = monthEndOf(ps);
  if (parsed.period_start && parsed.period_start.slice(0, 7) !== m0) parsed.notes.push(`The file says it runs ${parsed.period_start} to ${parsed.period_end}; only ${m0} is used`);
  parsed.days = parsed.days.filter((d) => d.day >= ps && d.day <= pe);
  parsed.period_start = ps; parsed.period_end = pe;
  if (!parsed.name) { const fromFile = filename.replace(/\.\w+$/, '').replace(/^\d+\s*-\s*/, '').replace(/time\s*h?e?sheet|timehseet/ig, '').replace(MONTH_IN_NAME, '').replace(/[\d_-]+/g, ' ').trim(); if (fromFile.split(/\s+/).length >= 2) parsed.name = fromFile; }
  return parsed;
}

/** What the file says next to what its days add up to. */
export function checksFor(p: Parsed, workingDays: number) {
  const t = totals(p.days);
  const out: { label: string; file: number; counted: number; ok: boolean }[] = [];
  const add = (label: string, file: number | undefined, counted: number) => { if (file != null && Number.isFinite(file)) out.push({ label, file, counted: r2(counted), ok: Math.abs(file - counted) < 0.01 }); };
  add('Billed days', p.declared.billed_days, t.days_worked);
  add('Working days', p.declared.working_days, workingDays);
  add('Total hours', p.declared.total_hours, t.hours);
  add('Days approved by the client', p.declared.approved_days, p.days.filter((d) => d.client_status && /approved/i.test(d.client_status) && d.hours > 0).length);
  add('Days booked', p.declared.booked_days, p.days.filter((d) => d.hours > 0).length);
  add('Weekend and holiday days', p.declared.weekends_holidays, t.weekends + t.holidays);
  add('Calendar days', p.declared.calendar_days, t.calendar_days);
  return out;
}

/** Contractors on assignment in the month, best match first: the client's employee ID, then the name. */
export async function matchContractor(p: Parsed, filename: string) {
  const ps = p.period_start!, pe = p.period_end!;
  const pls = await q(`SELECT pl.id AS placement_id, pl.client_employee_ref, pl.rate_unit, pl.role_title, pl.start_date, pl.end_date, p.full_name, p.id AS person_id, c.name AS client, c.id AS client_id,
      (SELECT ts.id FROM timesheets ts WHERE ts.placement_id = pl.id AND ts.period_start = $1::date) AS timesheet_id,
      (SELECT ts.status FROM timesheets ts WHERE ts.placement_id = pl.id AND ts.period_start = $1::date) AS timesheet_status,
      (SELECT ts.invoice_id FROM timesheets ts WHERE ts.placement_id = pl.id AND ts.period_start = $1::date) AS invoice_id
    FROM placements pl JOIN persons p ON p.id = pl.person_id JOIN clients c ON c.id = pl.client_id
    WHERE pl.start_date <= $2 AND (pl.end_date IS NULL OR pl.end_date >= $1) ORDER BY p.full_name`, [ps, pe]);
  const fileWords = filename.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ');
  const scored = pls.map((x) => {
    let score = 0, by = '';
    if (p.employee_ref && x.client_employee_ref && x.client_employee_ref.toLowerCase() === p.employee_ref.toLowerCase()) { score = 1; by = 'client employee ID'; }
    if (p.name) { const s = nameSimilarity(p.name, x.full_name); if (s > score) { score = s; by = 'name in the file'; } }
    const f = nameSimilarity(fileWords, x.full_name) * 0.9; if (f > score && f >= 0.6) { score = f; by = 'file name'; }
    return { ...x, score: r2(score), by };
  }).filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score);
  const best = scored[0] && scored[0].score >= 0.85 && (!scored[1] || scored[1].score < scored[0].score) ? scored[0] : null;
  return { best, candidates: scored.slice(0, 5), everyone: pls };
}
