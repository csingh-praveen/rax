'use client';
/**
 * Edit an invoice on a page laid out exactly like its Excel/PDF output (the client's invoice template).
 * Click a value to change it. Values that come from a master record (client, company settings, contractor,
 * assignment, contract) are kept on this invoice only or written back to the master: you are asked on save.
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
  const [zoom, setZoom] = useState(1);
  const [pop, setPop] = useState<{ ph: Ph; x: number; y: number } | null>(null);
  const [lineModal, setLineModal] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const a = useAction();
  const wrap = useRef<HTMLDivElement>(null);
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
    return key === 'doj' ? dmy(l.doj) : l[key];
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
  const renderPh = (ph: Ph, text: string, font: CSSProperties): ReactNode => {
    const can = isEditable(ph);
    const changed = isChanged(ph);
    const cls = ['ph', can ? 'ph-edit' : 'ph-ro', changed ? 'ph-changed' : '', !str(text).trim() && can ? 'ph-empty' : ''].join(' ');
    const title = ph.line === null ? ed.fields[ph.key]?.label : `Line ${ph.line + 1}: ${ed.lineDefs[ph.key]?.label ?? ph.key}`;
    return (
      <span className={cls} style={font} title={title} role={can ? 'button' : undefined} tabIndex={can ? 0 : undefined}
        onClick={(e) => openPop(ph, e.currentTarget)} onKeyDown={(e) => { if (can && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPop(ph, e.currentTarget); } }}>
        {str(text).trim() ? text : can ? '   ' : ''}
      </span>
    );
  };
  function openPop(ph: Ph, el: HTMLElement) {
    const box = wrap.current!.getBoundingClientRect(), r = el.getBoundingClientRect();
    setPop({ ph, x: r.left - box.left + wrap.current!.scrollLeft, y: r.bottom - box.top + wrap.current!.scrollTop + 4 });
  }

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
  useEffect(() => { if (!pop) return; const h = () => setPop(null); document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [pop]);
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

  const reset = () => { setFields(initFields()); setLines(initLines()); setPop(null); };
  const lineTop = (i: number) => { const ys = layout.cells.filter((c) => c.line === i).map((c) => c.r); if (!ys.length) return null; const r = Math.min(...ys); return layout.rows.slice(0, r - 1).reduce((s, h) => s + h, 0); };
  const notOnPage = ['invoice_number', 'invoice_date', 'due_date', 'period_start', 'period_end', 'po_number', 'period_label'].filter((k) => !ed.template.placeholders.fields.includes(k));
  const i = ed.invoice;

  return (
    <Page title={`${editable ? 'Edit' : 'View'} invoice ${i.number}`} subtitle={<><Link href={`/invoices/${id}`}>Back to invoice</Link> · <Link href={`/clients/${i.client_id}`}>{i.client}</Link> · laid out with the <b>{ed.template.name}</b> template</>}
      actions={<>
        <Badge>{i.status}</Badge>
        <select value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-label="Zoom" style={{ width: 'auto' }}>{[0.75, 0.9, 1, 1.25, 1.5].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}</select>
        {editable && <Button onClick={addLine}>Add line</Button>}
        {editable && dirty && <Button onClick={reset}>Undo changes</Button>}
        {!dirty && <><a className="btn" href={fileUrl(`/invoices/${id}/xlsx`)}>Excel</a><a className="btn" href={fileUrl(`/invoices/${id}/pdf`)} target="_blank" rel="noreferrer">PDF</a></>}
        {editable && <Button kind="primary" busy={a.busy} disabled={!dirty} onClick={() => (questions.length ? setAsking(true) : save([]))}>Save changes</Button>}
      </>}>
      <Alert>{a.error}</Alert>
      {ed.lock && <Alert tone="warn">{ed.lock}</Alert>}
      {ed.warning && <Alert tone="warn">{ed.warning}</Alert>}
      {result && <>{result.ok.length > 0 && <Alert tone="good">{result.ok.map((m, k) => <div key={k}>{m}</div>)}</Alert>}{result.warn.length > 0 && <Alert tone="warn">{result.warn.map((m, k) => <div key={k}>{m}</div>)}</Alert>}</>}
      {editable && <p className="small muted" style={{ marginTop: 0 }}>Click a value to change it. <span className="ph ph-edit">Underlined</span> values can be edited, <span className="ph ph-changed">highlighted</span> ones differ from the master record or from what was saved. Totals, tax and amounts in words follow as you type. Fixed text such as the terms and bank block is part of the template: change it in <Link href="/settings">Settings → Invoice templates</Link>.</p>}

      {editable && notOnPage.length > 0 && (
        <Card title="Not shown on this template" style={{ marginBottom: 12 }}>
          <div className="form" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>
            {notOnPage.map((k) => (
              <Field key={k} label={ed.fields[k].label}>
                <input type={ed.fields[k].type === 'date' ? 'date' : 'text'} className={!sameVal(fields[k], ed.fields[k].value) ? 'changed-input' : undefined} value={str(fields[k])} onChange={(e) => setField(k, e.target.value)} />
              </Field>
            ))}
          </div>
        </Card>
      )}

      <div className="sheet-wrap" ref={wrap} onScroll={() => setPop(null)}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', position: 'relative' }}>
          {editable && (
            <div className="sheet-gutter" style={{ height: layout.height * zoom }}>
              {lines.map((l, k) => { const y = lineTop(k); return y === null ? null : (
                <div key={l.key} className="sheet-gutter-line" style={{ top: y * zoom }}>
                  <span className="small muted">#{k + 1}</span>
                  <button className="btn ghost small" title={`All fields of line ${k + 1}`} onClick={() => setLineModal(k)}>✎</button>
                  <button className="btn ghost small" title={`Remove line ${k + 1}`} disabled={lines.length === 1} onClick={() => removeLine(k)}>✕</button>
                </div>
              ); })}
            </div>
          )}
          <div className="sheet-paper">
            <SheetView layout={layout} shown={shown} renderPh={renderPh} zoom={zoom} />
          </div>
        </div>
        {pop && <Popover key={`${pop.ph.key}:${pop.ph.line}`} pop={pop} ed={ed} editable={isEditable(pop.ph)} value={pop.ph.line === null ? fields[pop.ph.key] : lines[pop.ph.line]?.values[pop.ph.key]}
          shownValue={phValue(pop.ph.key, pop.ph.line)}
          line={pop.ph.line === null ? null : lines[pop.ph.line]}
          onApply={(v) => { if (pop.ph.line === null) setField(pop.ph.key, v); else setLineVal(pop.ph.line, pop.ph.key, v); setPop(null); }}
          onClose={() => setPop(null)} />}
      </div>

      <div className="grid g2" style={{ marginTop: 16 }}>
        <Card title="Totals">
          <table className="t"><tbody>
            <tr><td>Sub total</td><td className="n">{inr(calc.subtotal, 2)}</td></tr>
            {calc.g.igst > 0 && <tr><td>IGST</td><td className="n">{inr(calc.g.igst, 2)}</td></tr>}
            {calc.g.cgst > 0 && <><tr><td>CGST</td><td className="n">{inr(calc.g.cgst, 2)}</td></tr><tr><td>SGST</td><td className="n">{inr(calc.g.sgst, 2)}</td></tr></>}
            <tr><td><b>Total</b></td><td className="n"><b>{inr(calc.total, 2)}</b>{calc.total !== i.total && <div className="small muted">was {inr(i.total, 2)}</div>}</td></tr>
          </tbody></table>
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
      </div>

      {lineModal !== null && lines[lineModal] && <LineModal n={lineModal} line={lines[lineModal]} ed={ed} onClose={() => setLineModal(null)} onSave={(values) => { setLines((ls) => ls.map((l, j) => (j === lineModal ? { ...l, values } : l))); setLineModal(null); }} />}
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

// ---------------------------------------------------------------- popover editor for one value
function Popover({ pop, ed, editable, value, shownValue, line, onApply, onClose }: { pop: { ph: Ph; x: number; y: number }; ed: Editor; editable: boolean; value: any; shownValue: any; line: EditLine | null; onApply: (v: any) => void; onClose: () => void }) {
  const { ph } = pop;
  const isLine = ph.line !== null;
  const f = isLine ? null : ed.fields[ph.key];
  const ld = isLine ? ed.lineDefs[ph.key] : null;
  const srv = isLine && line?.id ? ed.lines.find((l) => l.id === line.id) : null;
  const type = (f?.type ?? ld?.type ?? 'text') as string;
  const [v, setV] = useState(str(value));
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select?.(); }, []);
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  const master = f?.master ?? (srv ? srv.masters[ph.key] : undefined);
  const original = f ? f.original : srv ? srv.original[ph.key] : undefined;
  const label = f?.label ?? (ld ? `Line ${ph.line! + 1}: ${ld.label}` : ph.key);
  const derived = f?.derived ?? ld?.derived;
  const apply = () => onApply(type === 'number' ? (v.trim() === '' ? 0 : Number(v.replace(/[,₹\s]/g, ''))) : v);
  const bad = type === 'number' && v.trim() !== '' && !Number.isFinite(Number(v.replace(/[,₹\s]/g, '')));
  return (
    <div className="ph-pop" style={{ left: Math.max(4, pop.x - 8), top: pop.y }} onMouseDown={(e) => e.stopPropagation()}>
      <div className="ph-pop-title">{label}</div>
      {!editable ? (
        <div className="small">{str(shownValue) || '—'}<div className="muted" style={{ marginTop: 4 }}>{derived ? derived : ed.lock ?? 'Cannot be changed here.'}</div></div>
      ) : (
        <>
          {type === 'longtext' ? <textarea ref={ref} rows={3} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) apply(); }} />
            : <input ref={ref} type={type === 'date' ? 'date' : 'text'} inputMode={type === 'number' ? 'decimal' : undefined} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !bad) apply(); }} />}
          {bad && <div className="small" style={{ color: 'var(--bad, #b42318)' }}>Enter a number</div>}
          <div className="small muted" style={{ marginTop: 6 }}>
            {master ? <>From the {master.label}{master.kind !== 'settings' ? <> · <b>{master.name}</b></> : null}{!sameVal(original, v) ? <>: <span style={{ whiteSpace: 'pre-wrap' }}>{type === 'date' ? dmy(str(original)) : str(original) || '(blank)'}</span></> : null}. You choose on save whether to update it.</>
              : f?.own ? 'Saved on this invoice.' : isLine && srv?.timesheet_id && ['base', 'qty'].includes(ph.key) ? `From the timesheet (${str(original)}). Changed on this invoice only; the timesheet stays as approved.` : derived ?? 'Saved on this invoice.'}
            {ADDRESS.includes(ph.key) && ' The address lines are saved together as the billing address.'}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
            <Button small kind="primary" disabled={bad} onClick={apply}>Apply</Button>
            {original !== undefined && !sameVal(original, value) && <Button small onClick={() => onApply(original)}>{master ? 'Use master value' : 'Restore'}</Button>}
            <Button small kind="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- every field of a line
function LineModal({ n, line, ed, onClose, onSave }: { n: number; line: EditLine; ed: Editor; onClose: () => void; onSave: (v: Record<string, any>) => void }) {
  const [v, setV] = useState<Record<string, any>>({ ...line.values });
  const srv = line.id ? ed.lines.find((l) => l.id === line.id) : null;
  const keys = Object.keys(ed.lineDefs).filter((k) => !ed.lineDefs[k].derived);
  const amount = lineAmount(Number(v.rate), Number(v.base), Number(v.qty));
  return (
    <Modal title={`Line ${n + 1}${srv?.timesheet_id ? ' (from a timesheet)' : line.id ? '' : ' (new)'}`} onClose={onClose}>
      <div className="form">
        {keys.map((k) => {
          const d = ed.lineDefs[k];
          const m = srv?.masters[k];
          return (
            <Field key={k} label={d.label} span={d.type === 'longtext' ? 2 : undefined} hint={m ? `From the ${m.label} (${m.name})` : srv?.timesheet_id && ['base', 'qty'].includes(k) ? `Timesheet: ${str(srv.original[k])}` : undefined}>
              {d.type === 'longtext' ? <textarea rows={2} value={str(v[k])} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
                : <input type={d.type === 'date' ? 'date' : 'text'} inputMode={d.type === 'number' ? 'decimal' : undefined} value={str(v[k])} onChange={(e) => setV({ ...v, [k]: d.type === 'number' ? e.target.value.replace(/[^\d.\-]/g, '') : e.target.value })} />}
            </Field>
          );
        })}
      </div>
      <p className="small muted">Line value = rate ÷ working days × days billed = <b>{inr(amount, 2)}</b>. For hourly or one-off lines keep working days at 1.</p>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" onClick={() => onSave(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ed.lineDefs[k]?.type === 'number' ? Number(x) || 0 : x])))}>Apply</Button></div>
    </Modal>
  );
}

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
