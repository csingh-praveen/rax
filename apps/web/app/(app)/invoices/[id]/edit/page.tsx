'use client';
/**
 * Edit an invoice in a form, with a live preview laid out exactly like its Excel/PDF output (the client's template).
 * Every value is a field, including each line's Particulars wording. Values that come from a master record
 * (client, company settings, contractor, assignment, contract) are kept on this invoice only or written back to
 * the master: you are asked on save.
 */
import { use, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import { Alert, Badge, Button, Card, Field, Loading, Modal, Page, inr, dateTime, useAction, useApi } from '@/lib/ui';
import { SheetView, splitTemplate, type LayoutCell, type Ph, type SheetLayout, type Shown } from '@/components/SheetView';
import { evalFormula, Err, type Val } from '@/lib/formula';
import { dateToSerial } from '@/lib/xlsxFormat';
import { dmy, gstSplit, inrInWords, lineAmount, monYear, r2 } from '@/lib/invoiceCalc';

type FieldInfo = { label: string; type: 'text' | 'longtext' | 'date' | 'number'; value: any; original: any; editable: boolean; derived: string | null; master?: { kind: string; id: number; name: string; label: string }; own?: boolean; changed?: boolean };
type LineInfo = { id: number; kind: string; timesheet_id: number | null; values: Record<string, any>; original: Record<string, any>; masters: Record<string, { kind: string; id: number; name: string; label: string } | undefined>; changed: string[] };
type EditLine = { id?: number; key: string; values: Record<string, any> };
interface Editor {
  invoice: any; editable: boolean; lock: string | null; warning: string | null;
  fields: Record<string, FieldInfo>; lineDefs: Record<string, { label: string; type: string; derived: string | null }>; lines: LineInfo[];
  tax: { rate: number; supplyType: string; companyState: string; companyGstin: string; clientState: string | null; clientGstin: string; intraNow: boolean };
  states: Record<string, string>; layout: SheetLayout; template: { id: number | null; name: string; placeholders: { fields: string[]; lineFields: string[] } };
  history: { id: number; changes: any[]; totals_before: any; totals_after: any; created_at: string; user_name: string | null }[];
  particulars: string | null;
}

const DATE_FIELDS = ['invoice_date', 'due_date', 'period_start', 'period_end'];
const ADDRESS = ['client_address_1', 'client_address_2', 'client_address_3', 'client_address'];
const NEW_LINE = { contractor: '', role: '', doj: '', billing_note: '', description: '', uom: 'Hours', base: 1, rate: 0, qty: 1 };
const str = (v: any) => (v === null || v === undefined ? '' : String(v));
const sameVal = (a: any, b: any) => str(a).trim() === str(b).trim();
let keySeq = 0;

export default function InvoiceEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, error, setData } = useApi<Editor>(`/invoices/${id}/editor`);
  const [result, setResult] = useState<{ ok: string[]; warn: string[] } | null>(null);
  if (error) return <Page title="Edit invoice"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Edit invoice"><Loading /></Page>;
  return <InvoiceEditor key={data.invoice.edited_at ?? 'x'} id={id} ed={data} onSaved={setData} result={result} setResult={setResult} />;
}

type Result = { ok: string[]; warn: string[] } | null;
function InvoiceEditor({ id, ed, onSaved, result, setResult }: { id: string; ed: Editor; onSaved: (e: Editor) => void; result: Result; setResult: (r: Result) => void }) {
  const initFields = () => Object.fromEntries(Object.entries(ed.fields).map(([k, f]) => [k, f.value]));
  const initLines = () => ed.lines.map((l) => ({ id: l.id, key: `l${l.id}`, values: { ...l.values } }));
  const [fields, setFields] = useState<Record<string, any>>(initFields);
  const [lines, setLines] = useState<EditLine[]>(initLines);
  const [layout, setLayout] = useState<SheetLayout>(ed.layout);
  const [layoutLines, setLayoutLines] = useState(ed.lines.length);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const previewBox = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(560);
  useEffect(() => { const el = previewBox.current; if (!el) return; const ro = new ResizeObserver(() => setBoxW(el.clientWidth - 24)); ro.observe(el); return () => ro.disconnect(); }, []);
  const [asking, setAsking] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const a = useAction();
  const editable = ed.editable;

  // more or fewer lines than the page was drawn for: ask the API for the template laid out with that many rows
  useEffect(() => {
    if (lines.length === layoutLines) return;
    let stop = false;
    const n = lines.length;
    api(`/invoices/${id}/editor/layout`, { body: { lines: n } }).then((r: any) => { if (!stop) { setLayout(r.layout); setLayoutLines(n); } }).catch(() => {});
    return () => { stop = true; };
  }, [lines.length, layoutLines, id]);

  // ---------------------------------------------------------------- values, totals and derived fields
  const calc = useMemo(() => {
    const ls: Record<string, any>[] = lines.map((l, i) => ({ ...l.values, no: i + 1, amount: lineAmount(l.values.rate, l.values.base, l.values.qty) }));
    const subtotal = r2(ls.reduce((s, l) => s + l.amount, 0));
    const gst = str(fields.client_gstin).trim().toUpperCase();
    const clientState = !sameVal(gst, ed.tax.clientGstin) && /^\d{2}/.test(gst) ? gst.slice(0, 2) : ed.tax.clientState;
    const cg = str(fields.company_gstin).trim();
    const companyState = !sameVal(cg, ed.tax.companyGstin) && /^\d{2}/.test(cg) ? cg.slice(0, 2) : ed.tax.companyState;
    const g = gstSplit(subtotal, clientState, companyState, ed.tax.rate, ed.tax.supplyType);
    const total = r2(subtotal + g.cgst + g.sgst + g.igst);
    const intra = subtotal > 0 ? g.cgst + g.sgst > 0 : ed.tax.intraNow;
    const periodChanged = !sameVal(fields.period_start, ed.fields.period_start.value);
    const label = periodChanged && sameVal(fields.period_label, ed.fields.period_label.value) && !ed.fields.period_label.changed ? monYear(fields.period_start) : fields.period_label;
    const monthly = ls.some((l) => l.uom === 'Working Days') || !ls.length;
    const rate = ed.tax.rate;
    const f: Record<string, any> = {
      ...fields, period_label: label,
      place_of_supply: clientState ? ed.states[clientState] ?? clientState : '', reverse_charge: 'No',
      tax1_label: intra ? `CGST ${rate / 2}%` : `IGST ${rate}%`, tax1_rate: intra ? rate / 2 : rate,
      tax2_label: intra ? `SGST ${rate / 2}%` : '', tax2_rate: intra ? rate / 2 : null,
      subtotal, ...g, total, total_in_words: inrInWords(total),
      col_base: monthly ? `No. of working days - ${label}` : 'Billing Unit (hours)',
      col_rate: monthly ? 'Monthly Rate \n(in INR)' : 'Hourly Rate \n(in INR)',
      col_unit_rate: monthly ? 'Per Day Rate \n(in INR)' : 'Rate per Hour \n(in INR)',
      col_qty: monthly ? 'No. of Days Billed' : 'No. of Hours Billed',
    };
    if (!ed.fields.client_address.changed && sameVal(fields.client_address, ed.fields.client_address.value)) f.client_address = ['client_address_1', 'client_address_2', 'client_address_3'].map((k) => fields[k]).filter(Boolean).join(' ');
    return { f, ls, subtotal, g, total };
  }, [fields, lines, ed]);

  /** value of a placeholder as the template gets it */
  const phValue = useCallback((key: string, line: number | null): any => {
    if (line === null) return calc.f[key];
    const l = calc.ls[line];
    if (!l) return null;
    if (key === 'doj') return dmy(l.doj);
    if (key === 'emp_id_part' || key === 'billing_text') {
      const emp = str(l.emp_id).trim(), note = str(l.billing_note).trim().replace(/\.$/, ''), n = (x: any) => String(Number(x) || 0);
      return key === 'emp_id_part' ? (emp ? `EMPID: ${emp}, ` : '') : l.leave_line ? `${note}. (${n(l.paid_leaves)} - Paid Leave(s), ${n(l.lop)} - LOP)` : `${note}.`;
    }
    return l[key];
  }, [calc]);
  const typed = (key: string, line: number | null): Val => {
    const v = phValue(key, line);
    if (v === null || v === undefined || v === '') return null;
    if (line === null && DATE_FIELDS.includes(key)) return /^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? dateToSerial(str(v)) : str(v);
    return typeof v === 'number' ? v : str(v);
  };

  // ---------------------------------------------------------------- what each cell shows
  const cellByRef = useMemo(() => new Map(layout.cells.map((c) => [c.ref, c])), [layout]);
  const shown = useMemo(() => {
    const memo = new Map<string, Val>(); const busy = new Set<string>();
    const valueOf = (ref: string): Val => {
      if (memo.has(ref)) return memo.get(ref)!;
      const c = cellByRef.get(ref);
      if (!c) return null;
      if (busy.has(ref)) return new Err('#REF!');
      busy.add(ref);
      let v: Val = null;
      if (c.f) {
        let empty = false;
        const src = c.f.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => {
          const [key, line] = k.startsWith('line.') ? [k.slice(5), c.line ?? null] : [k, null];
          const x = typed(key, line);
          if (x === null) { empty = true; return '0'; }
          return String(x);
        });
        v = empty ? null : evalFormula(src, valueOf);
      } else if (c.tpl) {
        const only = /^\s*\{\{\s*([\w.]+)\s*\}\}\s*$/.exec(c.tpl);
        if (only) { const k = only[1]; v = k.startsWith('line.') ? typed(k.slice(5), c.line ?? null) : typed(k, null); }
        else v = c.tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => str(k.startsWith('line.') ? phValue(k.slice(5), c.line ?? null) : phValue(k, null)));
      } else v = (c.v ?? null) as Val;
      busy.delete(ref); memo.set(ref, v);
      return v;
    };
    return (c: LayoutCell): Shown | null => {
      if (c.f) { const v = valueOf(c.ref); return { kind: 'value', value: v instanceof Err ? v.code : v }; }
      if (c.tpl) {
        if (c.line !== undefined && c.line !== null && ed.particulars && c.tpl === ed.particulars && lines[c.line]?.values.particulars) return { kind: 'text', pieces: [{ t: str(lines[c.line].values.particulars), ph: { key: 'particulars', line: c.line } }] };
        const only = /^\s*\{\{\s*([\w.]+)\s*\}\}\s*$/.exec(c.tpl);
        if (only && !c.runs) {
          const k = only[1]; const ph: Ph = k.startsWith('line.') ? { key: k.slice(5), line: c.line ?? null } : { key: k, line: null };
          const v = valueOf(c.ref);
          return { kind: 'value', value: v === null && isEditable(ph) ? ' ' : v, ph };
        }
        const pieces = (c.runs?.length ? c.runs : [{ t: c.tpl }]).flatMap((r) => splitTemplate(r.t, c.line ?? null, r.font));
        return { kind: 'text', pieces: pieces.map((p) => (p.ph ? { ...p, t: str(phValue(p.ph.key, p.ph.line)) } : p)) };
      }
      if (c.runs?.length) return { kind: 'text', pieces: c.runs.map((r) => ({ t: r.t, font: r.font })) };
      return c.v === undefined ? null : { kind: 'value', value: c.v };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cellByRef, calc]);

  // ---------------------------------------------------------------- editability and change marks
  function isEditable(ph: Ph) {
    if (!editable) return false;
    if (ph.line === null) return !!ed.fields[ph.key]?.editable;
    const d = ed.lineDefs[ph.key];
    return !!d && !d.derived && !!lines[ph.line];
  }
  function isChanged(ph: Ph) {
    if (ph.line === null) {
      const f = ed.fields[ph.key]; if (!f) return false;
      return !sameVal(fields[ph.key], f.value) || !!f.changed;
    }
    const l = lines[ph.line]; if (!l) return false;
    if (!l.id) return true;
    const srv = ed.lines.find((x) => x.id === l.id)!;
    if (ph.key === 'doj' ? !sameVal(l.values.doj, srv.values.doj) : ph.key === 'amount' ? lineAmount(l.values.rate, l.values.base, l.values.qty) !== Number(srv.values.amount) : !sameVal(l.values[ph.key], srv.values[ph.key])) return true;
    return srv.changed.includes(ph.key);
  }
  /** In the preview, a value: highlighted when changed; click it to go to its field in the form. */
  const renderPh = (ph: Ph, text: string, font: CSSProperties): ReactNode => {
    const changed = isChanged(ph);
    const target = ph.line === null ? `fld-${ph.key}` : `fld-${ph.line}-${ph.key}`;
    const can = isEditable(ph);
    return (
      <span className={['ph', can ? 'ph-link' : '', changed ? 'ph-changed' : ''].join(' ')} style={font} title={can ? 'Go to this field' : undefined}
        onClick={() => { if (!can) return; const el = document.getElementById(target) ?? document.getElementById(`${target}-box`); el?.scrollIntoView({ behavior: 'smooth', block: 'center' }); (el as HTMLInputElement | null)?.focus?.(); }}>
        {text}
      </span>
    );
  };

  // ---------------------------------------------------------------- changes
  const setField = (k: string, v: any) => setFields((f) => ({ ...f, [k]: v }));
  const setLineVal = (i: number, k: string, v: any) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, values: { ...l.values, [k]: v } } : l)));
  const addLine = () => setLines((ls) => [...ls, { key: `n${++keySeq}`, values: { ...NEW_LINE, uom: ls[0]?.values.uom === 'Working Days' ? 'Unit' : 'Hours', billing_note: '' } }]);
  const removeLine = (i: number) => setLines((ls) => ls.filter((_, j) => j !== i));

  const fieldChanges = Object.keys(ed.fields).filter((k) => ed.fields[k].editable && !sameVal(fields[k], ed.fields[k].value));
  const lineChanges = lines.flatMap((l, i) => {
    if (!l.id) return [{ i, key: '*new', line: l }];
    const srv = ed.lines.find((x) => x.id === l.id)!;
    return Object.keys(ed.lineDefs).filter((k) => !ed.lineDefs[k].derived && !sameVal(l.values[k], srv.values[k])).map((key) => ({ i, key, line: l }));
  });
  const removed = ed.lines.filter((l) => !lines.some((x) => x.id === l.id));
  const dirty = fieldChanges.length + lineChanges.length + removed.length > 0;
  useEffect(() => { if (dirty) setResult(null); }, [dirty, setResult]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h); return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  /** changed values that came from a master record: the questions asked on save */
  const questions = useMemo(() => {
    const qs: { key: string; label: string; from: string; to: string; master: { kind: string; name: string; label: string }; effect: string }[] = [];
    const addrChanged = fieldChanges.filter((k) => ADDRESS.includes(k));
    for (const k of fieldChanges) {
      const f = ed.fields[k];
      if (!f.master || ADDRESS.includes(k) || sameVal(fields[k], f.original)) continue;
      qs.push({ key: `field:${k}`, label: f.label, from: str(f.original), to: str(fields[k]), master: f.master, effect: EFFECT[f.master.kind] ?? '' });
    }
    if (addrChanged.length && !addrChanged.every((k) => sameVal(fields[k], ed.fields[k].original))) {
      const useSingle = addrChanged.includes('client_address') && !addrChanged.some((k) => k !== 'client_address');
      const keys = useSingle ? ['client_address'] : ['client_address_1', 'client_address_2', 'client_address_3'];
      qs.push({ key: 'field:client_address', label: 'Customer address', from: keys.map((k) => str(ed.fields[k].original)).filter(Boolean).join('\n'), to: keys.map((k) => str(fields[k])).filter(Boolean).join('\n'), master: ed.fields.client_name.master!, effect: EFFECT.client });
    }
    for (const c of lineChanges) {
      if (!c.line.id || c.key === '*new') continue;
      const srv = ed.lines.find((x) => x.id === c.line.id)!;
      const m = srv.masters[c.key];
      if (!m || sameVal(c.line.values[c.key], srv.original[c.key])) continue;
      const fmt = (v: any) => (c.key === 'rate' ? inr(Number(v), 2) : c.key === 'doj' ? dmy(str(v)) : str(v));
      qs.push({ key: `line:${c.line.id}:${c.key}`, label: `Line ${c.i + 1}: ${ed.lineDefs[c.key].label}`, from: fmt(srv.original[c.key]), to: fmt(c.line.values[c.key]), master: m, effect: EFFECT[`${m.kind}:${c.key}`] ?? EFFECT[m.kind] ?? '' });
    }
    return qs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields, lines, ed]);

  async function save(master: string[]) {
    const r = await a.run(() => api<any>(`/invoices/${id}/editor`, { method: 'PUT', body: {
      fields: Object.fromEntries(fieldChanges.map((k) => [k, fields[k]])),
      lines: lines.map((l) => ({ id: l.id, values: l.values })),
      master,
    } }));
    if (!r) return;
    setAsking(false);
    const ok = [r.changed ? `Saved ${r.changed} change${r.changed === 1 ? '' : 's'}. Total now ${inr(r.totals?.total ?? r.editor.invoice.total, 2)}.` : 'Nothing changed.', ...r.masterUpdates.map((m: string) => `Master updated: ${m}`)];
    if (r.protectedInvoices) ok.push(`${r.protectedInvoices} e-invoice${r.protectedInvoices === 1 ? '' : 's'} already registered on the IRP keep the old value${r.protectedInvoices === 1 ? '' : 's'}.`);
    setResult({ ok, warn: r.warnings ?? [] });
    onSaved(r.editor);
  }

  const reset = () => { setFields(initFields()); setLines(initLines()); };
  const used = new Set(ed.template.placeholders.fields);
  const usedLine = new Set(ed.template.placeholders.lineFields.map((k) => k.replace(/^line\./, '')));
  // fields printed through the combined wording: "EMPID: …, " and "Billing for the month of … (n - Paid Leave(s), n - LOP)"
  if (usedLine.has('emp_id_part')) usedLine.add('emp_id');
  if (usedLine.has('billing_text')) ['billing_note', 'paid_leaves', 'lop'].forEach((k) => usedLine.add(k));
  const i = ed.invoice;
  const scale = zoom === 'fit' ? Math.min(1, Math.max(0.3, boxW / layout.width)) : zoom;

  /** the Particulars wording a line prints when it has none of its own: the template's sentence with the line's values */
  const defaultParticulars = (k: number) => (ed.particulars ? ed.particulars.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => str(key.startsWith('line.') ? phValue(key.slice(5), k) : phValue(key, null))) : '');

  const F = ({ k, wide, rows }: { k: string; wide?: boolean; rows?: number }) => {
    const f = ed.fields[k];
    if (!f) return null;
    const changedNow = !sameVal(fields[k], f.value);
    const differs = !sameVal(fields[k], f.original) && f.editable;
    const val = f.editable ? str(fields[k]) : str(calc.f[k]);
    return (
      <label className={`field ief${changedNow ? ' ief-changed' : differs ? ' ief-differs' : ''}`} style={wide ? { gridColumn: '1 / -1' } : undefined}>
        <span className="field-label">{f.label}{f.master && <span className={`ief-src src-${f.master.kind}`} title={`From the ${f.master.label}${f.master.kind !== 'settings' ? ` (${f.master.name})` : ''}`}>{f.master.kind === 'settings' ? 'Settings' : f.master.label}</span>}{!used.has(k) && f.editable && <span className="ief-note" title="This template does not print it; it is still saved with the invoice">not printed</span>}</span>
        {!f.editable ? <input id={`fld-${k}`} value={val} disabled title={f.derived ?? undefined} />
          : f.type === 'longtext' || rows ? <textarea id={`fld-${k}`} rows={rows ?? 2} value={val} onChange={(e) => setField(k, e.target.value)} disabled={!editable} />
          : <input id={`fld-${k}`} type={f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined} value={val} onChange={(e) => setField(k, e.target.value)} disabled={!editable} />}
        {(f.derived && !f.editable) ? <span className="field-hint">{f.derived}</span>
          : differs && editable ? <span className="field-hint">{f.master ? <>Master: <i>{f.type === 'date' ? dmy(str(f.original)) : str(f.original) || '(blank)'}</i></> : <>Was: <i>{str(f.original)}</i></>} · <button type="button" className="linklike" onClick={() => setField(k, f.original)}>{f.master ? 'use master value' : 'restore'}</button></span> : null}
      </label>
    );
  };

  const L = ({ k, n, type, wide, label }: { k: string; n: number; type?: string; wide?: boolean; label?: string }) => {
    const l = lines[n];
    const srv = l.id ? ed.lines.find((x) => x.id === l.id) : null;
    const d = ed.lineDefs[k];
    const m = srv?.masters[k];
    const t = type ?? d?.type ?? 'text';
    const changedNow = srv ? !sameVal(l.values[k], srv.values[k]) : false;
    const differs = srv && !sameVal(l.values[k], srv.original[k]);
    return (
      <label className={`field ief${changedNow ? ' ief-changed' : differs ? ' ief-differs' : ''}`} style={wide ? { gridColumn: '1 / -1' } : undefined}>
        <span className="field-label">{label ?? d?.label}{m && <span className={`ief-src src-${m.kind}`} title={`From the ${m.label} (${m.name})`}>{m.label}</span>}{!usedLine.has(k) && <span className="ief-note">not printed</span>}</span>
        <input id={`fld-${n}-${k}`} type={t === 'date' ? 'date' : 'text'} inputMode={t === 'number' ? 'decimal' : undefined} value={str(l.values[k])} disabled={!editable}
          onChange={(e) => setLineVal(n, k, t === 'number' ? e.target.value.replace(/[^\d.\-]/g, '') : e.target.value)}
          onBlur={(e) => { if (t === 'number') setLineVal(n, k, e.target.value === '' ? 0 : Number(e.target.value) || 0); }} />
        {differs && editable && <span className="field-hint">{m ? 'Master' : srv?.timesheet_id && ['base', 'qty'].includes(k) ? 'Timesheet' : 'Was'}: <i>{t === 'date' ? dmy(str(srv!.original[k])) : str(srv!.original[k])}</i> · <button type="button" className="linklike" onClick={() => setLineVal(n, k, srv!.original[k])}>restore</button></span>}
      </label>
    );
  };

  const addressSingle = used.has('client_address') && !['client_address_1', 'client_address_2', 'client_address_3'].some((k) => used.has(k));

  return (
    <Page title={`${editable ? 'Edit' : 'View'} invoice ${i.number}`} crumb={editable ? 'Edit' : 'As printed'} subtitle={<><Link href={`/clients/${i.client_id}`}>{i.client}</Link> · preview uses the <b>{ed.template.name}</b> template</>}
      actions={<>
        <Badge>{i.status}</Badge>
        {editable && dirty && <Button onClick={reset}>Undo changes</Button>}
        {!dirty && <><a className="btn" href={fileUrl(`/invoices/${id}/xlsx`)}>Excel</a><a className="btn" href={fileUrl(`/invoices/${id}/pdf`)} target="_blank" rel="noreferrer">PDF</a></>}
        {editable && <Button kind="primary" busy={a.busy} disabled={!dirty} onClick={() => (questions.length ? setAsking(true) : save([]))}>Save changes</Button>}
      </>}>
      <Alert>{a.error}</Alert>
      {ed.lock && <Alert tone="warn">{ed.lock}</Alert>}
      {ed.warning && <Alert tone="warn">{ed.warning}</Alert>}
      {result && <>{result.ok.length > 0 && <Alert tone="good">{result.ok.map((m, k) => <div key={k}>{m}</div>)}</Alert>}{result.warn.length > 0 && <Alert tone="warn">{result.warn.map((m, k) => <div key={k}>{m}</div>)}</Alert>}</>}

      <div className="ie-layout">
        <div className="ie-form">
          <Card title="Invoice">
            <div className="form ie-grid">
              {F({ k: "invoice_number" })}{F({ k: "invoice_date" })}{F({ k: "due_date" })}{F({ k: "po_number" })}
              {F({ k: "period_start" })}{F({ k: "period_end" })}{F({ k: "period_label" })}
            </div>
          </Card>

          <Card title={<>Customer <span className="small muted" style={{ fontWeight: 400 }}>· from the client {ed.fields.client_name.master?.name}</span></>}>
            <div className="form ie-grid">
              {F({ k: "client_name", wide: true })}
              {addressSingle ? F({ k: "client_address", wide: true, rows: 3 }) : <>{F({ k: "client_address_1", wide: true })}{F({ k: "client_address_2", wide: true })}{F({ k: "client_address_3", wide: true })}</>}
              {F({ k: "client_gstin" })}{F({ k: "client_pan" })}{F({ k: "place_of_supply" })}
            </div>
          </Card>

          <Card title={<>Your company <span className="small muted" style={{ fontWeight: 400 }}>· from Settings</span></>}>
            <div className="form ie-grid">
              {F({ k: "company_name", wide: true })}{F({ k: "company_address", wide: true })}{F({ k: "company_gstin" })}{F({ k: "company_pan" })}
              {F({ k: "sac_code" })}{F({ k: "service_description" })}
              {F({ k: "bank_name" })}{F({ k: "bank_account" })}{F({ k: "bank_ifsc" })}
            </div>
          </Card>

          <Card title={`Lines (${lines.length})`} actions={editable && <Button small onClick={addLine}>Add line</Button>}>
            {lines.map((l, n) => {
              const srv = l.id ? ed.lines.find((x) => x.id === l.id) : null;
              const dflt = defaultParticulars(n);
              const own = !!str(l.values.particulars).trim();
              const amount = lineAmount(l.values.rate, l.values.base, l.values.qty);
              return (
                <div key={l.key} className={`ie-line${!l.id ? ' new' : ''}`}>
                  <div className="spread" style={{ marginBottom: 8 }}>
                    <b>Line {n + 1}</b>
                    <span className="row" style={{ gap: 8 }}>
                      <span className="small muted">{srv?.timesheet_id ? 'from a timesheet' : l.id ? 'added by hand' : 'new line'}</span>
                      {editable && <Button small kind="ghost" disabled={lines.length === 1} title={lines.length === 1 ? 'An invoice needs at least one line' : 'Remove this line'} onClick={() => { if (srv?.timesheet_id && !confirm(`Remove line ${n + 1}? Its timesheet becomes billable again.`)) return; removeLine(n); }}>Remove</Button>}
                    </span>
                  </div>
                  <label className={`field ief${own ? ' ief-differs' : ''}`} id={`fld-${n}-particulars-box`}>
                    <span className="field-label">Particulars{ed.particulars ? '' : ' (line description)'}{own && <span className="ief-note">own wording</span>}</span>
                    <textarea id={`fld-${n}-particulars`} rows={3} disabled={!editable} value={own ? str(l.values.particulars) : dflt}
                      onChange={(e) => setLineVal(n, 'particulars', e.target.value === dflt ? '' : e.target.value)} />
                    <span className="field-hint">{own ? <>Printed exactly as typed. <button type="button" className="linklike" onClick={() => setLineVal(n, 'particulars', '')}>Use the template wording</button> (it follows the contractor, joining date and billing note below).</> : 'From the template, filled with the contractor, joining date and billing note below. Type here to change the wording.'}</span>
                  </label>
                  <div className="form ie-grid" style={{ marginTop: 10 }}>
                    {L({ k: "contractor", n: n })}{L({ k: "emp_id", n: n })}{L({ k: "doj", n: n })}{L({ k: "role", n: n })}{L({ k: "billing_note", n: n })}
                    {l.values.leave_line && <>{L({ k: "paid_leaves", n: n })}{L({ k: "lop", n: n })}</>}
                    {L({ k: "uom", n: n })}{L({ k: "base", n: n, label: l.values.uom === 'Working Days' ? 'Working days in the month' : 'Billing unit (1 for hourly)' })}
                    {L({ k: "rate", n: n, label: l.values.uom === 'Working Days' ? 'Monthly rate (₹)' : 'Rate (₹)' })}{L({ k: "qty", n: n, label: l.values.uom === 'Working Days' ? 'Days billed' : 'Hours / quantity billed' })}
                    <label className="field"><span className="field-label">Value</span><input value={inr(amount, 2)} disabled /><span className="field-hint">Rate ÷ {l.values.uom === 'Working Days' ? 'working days' : 'unit'} × billed</span></label>
                  </div>
                </div>
              );
            })}
            {editable && <Button onClick={addLine}>+ Add line</Button>}
          </Card>

          <Card title="Totals">
            <table className="t"><tbody>
              <tr><td>Sub total</td><td className="n">{inr(calc.subtotal, 2)}</td></tr>
              {calc.g.igst > 0 && <tr><td>{calc.f.tax1_label}</td><td className="n">{inr(calc.g.igst, 2)}</td></tr>}
              {calc.g.cgst > 0 && <><tr><td>{calc.f.tax1_label}</td><td className="n">{inr(calc.g.cgst, 2)}</td></tr><tr><td>{calc.f.tax2_label}</td><td className="n">{inr(calc.g.sgst, 2)}</td></tr></>}
              <tr><td><b>Total</b><div className="small muted">{calc.f.total_in_words}</div></td><td className="n"><b>{inr(calc.total, 2)}</b>{calc.total !== i.total && <div className="small muted">was {inr(i.total, 2)}</div>}</td></tr>
            </tbody></table>
            <p className="small muted" style={{ marginBottom: 0 }}>Tax, totals and amount in words are worked out from the lines and the customer&apos;s GSTIN. Fixed text on the template (terms, bank block) is changed by uploading a template in <Link href="/settings">Settings</Link>.</p>
          </Card>

          <Card title="Edit history" actions={ed.history.length > 0 && <Button small kind="ghost" onClick={() => setShowHistory(!showHistory)}>{showHistory ? 'Hide' : `Show (${ed.history.length})`}</Button>}>
            {!ed.history.length ? <p className="small muted" style={{ margin: 0 }}>Not edited yet.</p> : !showHistory ? <p className="small muted" style={{ margin: 0 }}>Last edited {dateTime(ed.history[0].created_at)}{ed.history[0].user_name ? ` by ${ed.history[0].user_name}` : ''}.</p> : (
              <div className="small">{ed.history.map((h) => (
                <div key={h.id} style={{ marginBottom: 10 }}>
                  <b>{dateTime(h.created_at)}</b>{h.user_name ? ` · ${h.user_name}` : ''} · total {inr(h.totals_before?.total, 2)} → {inr(h.totals_after?.total, 2)}
                  <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>{h.changes.map((c: any, k: number) => <li key={k}>{c.lineNo ? `Line ${c.lineNo}: ` : ''}{c.label}{c.from !== null && c.to !== null ? <>: <s>{str(c.from)}</s> → {str(c.to)}</> : c.to ? `: ${c.to}` : c.from ? `: ${c.from}` : ''}{c.scope === 'master' ? <Badge tone="info">{c.master} updated</Badge> : null}</li>)}</ul>
                </div>
              ))}</div>
            )}
          </Card>
          {editable && <div className="row sticky-actions" style={{ justifyContent: 'flex-end', gap: 8 }}>
            {dirty && <Button onClick={reset}>Undo changes</Button>}
            <Button kind="primary" busy={a.busy} disabled={!dirty} onClick={() => (questions.length ? setAsking(true) : save([]))}>Save changes</Button>
          </div>}
        </div>

        <div className="ie-preview" ref={previewBox}>
          <div className="spread" style={{ marginBottom: 8 }}>
            <b className="small">Preview{dirty ? ' (unsaved)' : ''}</b>
            <select value={String(zoom)} onChange={(e) => setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))} aria-label="Preview size" style={{ width: 'auto', padding: '2px 6px', minHeight: 0 }}>
              <option value="fit">Fit</option>{[0.5, 0.75, 1].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}</select>
          </div>
          <div className="ie-paper-wrap"><div className="sheet-paper"><SheetView layout={layout} shown={shown} renderPh={renderPh} zoom={scale} /></div></div>
          <p className="small muted" style={{ marginBottom: 0 }}>Highlighted values are changed. Click a value to jump to its field.</p>
        </div>
      </div>

      {asking && <MasterQuestions questions={questions} busy={a.busy} error={a.error} onCancel={() => setAsking(false)} onSave={save} />}
    </Page>
  );
}

const EFFECT: Record<string, string> = {
  client: "Changes the client's record: its other invoices that are not yet e-invoiced show the new value too.",
  settings: 'Changes your company details in Settings for every invoice that is not yet e-invoiced.',
  contract: 'Future invoices under this contract use this PO number.',
  person: "Changes the contractor's name in their profile.",
  'placement:rate': "Changes the assignment's bill rate: future invoices bill at this rate. Contractor pay is not changed.",
  'placement:role': "Changes the contractor's role on the assignment.",
  'placement:doj': "Changes the assignment's start date.",
};

// ---------------------------------------------------------------- update the master records?
function MasterQuestions({ questions, busy, error, onCancel, onSave }: { questions: { key: string; label: string; from: string; to: string; master: { kind: string; name: string; label: string }; effect: string }[]; busy: boolean; error: string | null; onCancel: () => void; onSave: (master: string[]) => void }) {
  const [choice, setChoice] = useState<Record<string, 'invoice' | 'master' | undefined>>({});
  const all = (c: 'invoice' | 'master') => setChoice(Object.fromEntries(questions.map((q) => [q.key, c])));
  const done = questions.every((q) => choice[q.key]);
  return (
    <Modal title="Update the master records too?" onClose={onCancel} wide>
      <Alert>{error}</Alert>
      <p className="small" style={{ marginTop: 0 }}>These values came from a master record. Choose for each whether the change is for <b>this invoice only</b> or should also <b>update the master</b>.</p>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}><Button small onClick={() => all('invoice')}>All: this invoice only</Button><Button small onClick={() => all('master')}>All: update the masters</Button></div>
      <table className="t">
        <thead><tr><th>Value</th><th>Master</th><th>Change</th><th>Save to</th></tr></thead>
        <tbody>{questions.map((q) => (
          <tr key={q.key}>
            <td><b>{q.label}</b></td>
            <td className="small">{q.master.label[0].toUpperCase() + q.master.label.slice(1)}{q.master.kind !== 'settings' ? <div className="muted">{q.master.name}</div> : null}</td>
            <td className="small" style={{ whiteSpace: 'pre-wrap', maxWidth: 320 }}><s className="muted">{q.from || '(blank)'}</s><br />{q.to || '(blank)'}</td>
            <td className="small" style={{ minWidth: 230 }}>
              <label style={{ display: 'block' }}><input type="radio" name={q.key} checked={choice[q.key] === 'invoice'} onChange={() => setChoice({ ...choice, [q.key]: 'invoice' })} /> This invoice only</label>
              <label style={{ display: 'block' }}><input type="radio" name={q.key} checked={choice[q.key] === 'master'} onChange={() => setChoice({ ...choice, [q.key]: 'master' })} /> Also update the {q.master.label}</label>
              {choice[q.key] === 'master' && <div className="muted" style={{ marginTop: 2 }}>{q.effect}</div>}
            </td>
          </tr>
        ))}</tbody>
      </table>
      <p className="small muted">E-invoices already registered on the IRP always keep the values they were registered with.</p>
      <div className="modal-foot"><Button onClick={onCancel}>Back to editing</Button><Button kind="primary" busy={busy} disabled={!done} onClick={() => onSave(questions.filter((q) => choice[q.key] === 'master').map((q) => q.key))}>{done ? 'Save' : `Choose for ${questions.filter((q) => !choice[q.key]).length} more`}</Button></div>
    </Modal>
  );
}
