'use client';
/**
 * Issue offer letters to selected candidates (one or several), or revise an issued one.
 * Every field printed on the letter is pre-filled from the candidate, requirement and client and can be edited.
 * Preview as PDF or Word before issuing (previews don't use a Ref. No.); download each issued letter as Word or PDF.
 */
import { useEffect, useState } from 'react';
import { api, getFile } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, useAction } from '@/lib/ui';

const SALUTATIONS = ['Mr.', 'Ms.', 'Mx.', 'Dr.'];
const NOTICE = ['fifteen (15) days’', 'one (1) month’s', 'two (2) months’', 'three (3) months’'];
const inr = (n: any) => (n ? new Intl.NumberFormat('en-IN').format(Number(n)) : '—');
const longDate = (d?: string) => (d ? new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');

export function OfferDownloads({ id, small = true }: { id: number; small?: boolean }) {
  const a = useAction();
  return <span className="row" style={{ gap: 4, flexWrap: "nowrap" }} onClick={(e) => e.stopPropagation()}>
    <Button small={small} kind="ghost" busy={a.busy} title="Download as Word (.docx)" onClick={() => a.run(() => getFile(`/offers/${id}/docx`, { save: true }))}>Word</Button>
    <Button small={small} kind="ghost" busy={a.busy} title="Open as PDF" onClick={() => a.run(() => getFile(`/offers/${id}/pdf`))}>PDF</Button>
    {a.error && <span className="small" style={{ color: 'var(--bad)' }}>{a.error}</span>}
  </span>;
}

/** Last day of a term of `months` from `start` (1 Mar 2027 + 12 -> 29 Feb 2028), as the server works it out. */
export function termEnd(start: string, months: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? '') || !(months > 0)) return '';
  const d = new Date(start + 'T00:00:00Z'), day = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  t.setUTCDate(Math.min(day, new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate()));
  t.setUTCDate(t.getUTCDate() - 1);
  return t.toISOString().slice(0, 10);
}

function OfferForm({ v, set: setRaw }: { v: any; set: (patch: any) => void }) {
  // the term's end follows its start and length until it is typed in
  const set = (patch: any) => {
    const n = { ...v, ...patch };
    if (!n.renewal) n.term_start = n.joining_date;
    if ('term_end' in patch) n.term_end_manual = true;
    else if (!n.term_end_manual) n.term_end = termEnd(n.term_start, Number(n.term_months));
    setRaw({ ...patch, term_start: n.term_start, term_end: n.term_end, term_end_manual: !!n.term_end_manual });
  };
  const inp = (k: string, props: any = {}) => <input value={v[k] ?? ''} onChange={(e) => set({ [k]: props.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value })} {...props} />;
  return (
    <div className="form">
      <Field label="Title"><select value={v.salutation ?? ''} onChange={(e) => set({ salutation: e.target.value })}><option value="">Choose…</option>{SALUTATIONS.map((s) => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Full name">{inp('full_name')}</Field>
      <Field label="First name" hint="For “Dear …”">{inp('first_name')}</Field>
      <Field label="Address" hint="Optional; left out of the letter when empty"><textarea rows={2} value={v.address ?? ''} onChange={(e) => set({ address: e.target.value })} /></Field>
      <Field label="Letter date">{inp('letter_date', { type: 'date' })}</Field>
      <Field label="Place" hint="“Place: …, India”">{inp('place')}</Field>
      <Field label="Designation">{inp('designation')}</Field>
      <Field label="Client">{inp('client_name')}</Field>
      <Field label="Work location" hint="e.g. Onsite – Bengaluru, Remote, Hybrid – Pune">{inp('work_location')}</Field>
      <Field label="Reporting to">{inp('reporting_to')}</Field>
      <Field label="Joining date" hint={v.renewal ? 'The original joining date; it stays the same on every renewal' : v.joining_type === 'actual' ? 'Printed as “Joining Date”' : 'Printed as “Tentative Joining Date”'}>
        <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
          {!v.renewal && <select style={{ width: 'auto' }} aria-label="Tentative or actual joining date" value={v.joining_type === 'actual' ? 'actual' : 'tentative'} onChange={(e) => set({ joining_type: e.target.value })}>
            <option value="tentative">Tentative</option><option value="actual">Actual</option>
          </select>}
          {inp('joining_date', { type: 'date' })}
        </div>
      </Field>
      {v.renewal && <Field label="Renewed term starts" hint="Usually the day after the previous term ends">{inp('term_start', { type: 'date' })}</Field>}
      <Field label={v.renewal ? 'Renewed term (months)' : 'Initial term (months)'} hint={v.renewal ? undefined : 'Starts on the joining date'}>{inp('term_months', { type: 'number', min: 1, max: 60 })}</Field>
      <Field label="Term ends" hint={v.term_end_manual ? <span>Set by hand · <a href="#" onClick={(e) => { e.preventDefault(); setRaw({ term_end_manual: false, term_end: termEnd(v.term_start, Number(v.term_months)) }); }}>work it out again</a></span> : 'Worked out from the start and the months; change it if needed'}>{inp('term_end', { type: 'date' })}</Field>
      <Field label="Monthly consulting fee (₹)" hint={v.monthly_fee ? `INR ${inr(v.monthly_fee)} per month (all-inclusive)` : 'All-inclusive, per month'}>{inp('monthly_fee', { type: 'number', min: 0, step: 1000 })}</Field>
      <Field label="Notice the candidate must give"><select value={v.notice ?? ''} onChange={(e) => set({ notice: e.target.value })}>{[...new Set([...NOTICE, v.notice].filter(Boolean))].map((n) => <option key={n} value={n}>{n.replace(/’s$|’$/, '')}</option>)}</select></Field>
    </div>
  );
}

type Item = { sid?: number; pid?: number; name: string; fields: any; warnings: string[]; next_ref: string | null; existing: any[]; open: boolean; renewal?: any; renewing?: boolean };
const blocked = (it: Item) => it.existing.length > 0 && !it.renewing;
const fmtTerm = (o: any) => (o?.term_start && o?.term_end ? `${longDate(o.term_start)} – ${longDate(o.term_end)}` : '');

/** `submissionIds` (pipeline candidates) or `placementIds` (contractors on a contract) to issue new letters; `offerId` to revise one. */
/** `renew`: start the contractor(s) on a renewal of the letter in force, when there is one. */
export function OfferLetterModal({ submissionIds, placementIds, offerId, renew, onClose, onDone }: { submissionIds?: number[]; placementIds?: number[]; offerId?: number; renew?: boolean; onClose: () => void; onDone?: () => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [revise, setRevise] = useState<any>(null);
  const [result, setResult] = useState<{ done: any[]; failed: any[] } | null>(null);
  const a = useAction();
  const load = useAction();

  useEffect(() => {
    load.run(async () => {
      if (offerId) { const o = await api(`/offers/${offerId}`); setRevise(o); setItems([{ sid: o.submission_id, name: o.fields.full_name, fields: o.fields, warnings: [], next_ref: o.ref_no, existing: [], open: true }]); return; }
      const ds = await Promise.all([
        ...(submissionIds ?? []).map(async (sid) => ({ sid, d: await api(`/submissions/${sid}/offer-defaults`) })),
        ...(placementIds ?? []).map(async (pid) => ({ pid, d: await api(`/placements/${pid}/offer-defaults`) })),
      ]);
      setItems(ds.map(({ sid, pid, d }: any) => {
        const existing = d.existing.filter((x: any) => ['issued', 'accepted'].includes(x.status));
        const renewing = !!(renew && d.renewal && existing.length);
        return { sid, pid, name: d.fields.full_name, fields: renewing ? d.renewal : d.fields, renewal: d.renewal, renewing, warnings: d.warnings, next_ref: d.next_ref, existing, open: ds.length === 1 };
      }));
    });
  }, []); // eslint-disable-line

  const setItem = (i: number, patch: Partial<Item>) => setItems((cur) => cur!.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const setField = (i: number, patch: any) => setItems((cur) => cur!.map((x, k) => (k === i ? { ...x, fields: { ...x.fields, ...patch } } : x)));
  const ready = (items ?? []).filter((x) => !blocked(x));
  const startRenewal = (i: number) => setItems((cur) => cur!.map((x, k) => (k === i ? { ...x, renewing: true, open: true, fields: x.renewal } : x)));
  const renewing = (items ?? []).some((x) => x.renewing);
  const count = (submissionIds ?? []).length + (placementIds ?? []).length;
  const many = count > 1;
  const src = (it: Item) => (it.pid ? { placement_id: it.pid } : { submission_id: it.sid });
  const preview = (it: Item, format: 'pdf' | 'docx') => a.run(() => getFile('/offers/preview', { body: { ...src(it), fields: it.fields, format }, save: format === 'docx' }));

  const issue = () => a.run(async () => {
    if (revise) { const r = await api(`/offers/${revise.id}`, { method: 'PUT', body: { fields: items![0].fields } }); setResult({ done: [r], failed: [] }); onDone?.(); return; }
    const missing = ready.filter((x) => !x.fields.salutation);
    if (missing.length) throw new Error(`Choose Mr./Ms. for ${missing.map((x) => x.name).join(', ')}`);
    const r = ready.length === 1 ? { done: [await api('/offers', { body: { ...src(ready[0]), fields: ready[0].fields } })], failed: [] }
      : await api('/offers/bulk', { body: { items: ready.map((x) => ({ ...src(x), fields: x.fields })) } });
    setResult(r); onDone?.();
  });

  const title = revise ? `Revise offer letter ${revise.ref_no}` : renewing && !many ? `Renew ${items![0].name}'s engagement` : many ? `Offer letters for ${count} ${placementIds?.length ? 'contractors' : 'selected candidates'}` : 'Offer letter';
  if (result) return (
    <Modal title={revise ? 'Offer letter revised' : renewing ? 'Renewal issued' : 'Offer letters issued'} onClose={onClose} wide>
      {result.done.length > 0 && <div className="kyc-list">{result.done.map((o: any) => (
        <div key={o.id} className="kyc-item spread"><div><b>{o.fields?.full_name ?? ''}</b> <span className="mono small">{o.ref_no}</span>
          {o.unknown_placeholders?.length > 0 && <div className="small" style={{ color: 'var(--warn)' }}>Not filled in: {o.unknown_placeholders.join(', ')}</div>}
          {o.note && <div className="small" style={{ color: 'var(--warn)' }}>{o.note}</div>}</div><OfferDownloads id={o.id} /></div>))}</div>}
      {result.failed.length > 0 && <Alert tone="warn"><b>Not issued:</b><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{result.failed.map((f: any) => <li key={f.submission_id ?? `p${f.placement_id}`} className="small">{f.name}: {f.error}</li>)}</ul></Alert>}
      {!revise && result.done.length > 0 && !placementIds?.length && <p className="small muted">The candidates are now at <b>Offered</b>. Mark letters accepted or declined from <b>Offer letters</b>.</p>}
      <div className="modal-foot"><Button kind="primary" onClick={onClose}>Done</Button></div>
    </Modal>);

  return (
    <Modal title={title} onClose={onClose} wide>
      <Alert>{load.error}</Alert><Alert>{a.error}</Alert>
      {!items ? <p className="small muted">Preparing…</p> : <div className="stack" style={{ gap: 10 }}>
        {items.map((it, i) => (
          <div key={it.sid ?? `p${it.pid}`} className={many ? 'kyc-item offer-card' : ''}>
            {many && <div className="spread" style={{ gap: 8, alignItems: 'flex-start' }}>
              <div><b>{it.name}</b> <span className="small muted">{it.fields.designation} · joins {longDate(it.fields.joining_date)}{it.fields.joining_type === 'actual' ? '' : ' (tentative)'} · ₹{inr(it.fields.monthly_fee)}/mo</span>
                {blocked(it) && <div className="small"><Badge tone="amber">{`Has ${it.existing[0].ref_no}`}</Badge> <span className="muted">{fmtTerm(it.existing[0]) || 'not issued again'}</span>
                  {it.renewal && <> · <a href="#" onClick={(e) => { e.preventDefault(); startRenewal(i); }}>Renew from {longDate(it.renewal.term_start)}</a></>}</div>}
                {it.renewing && <div className="small"><Badge tone="blue">Renewal</Badge> <span className="muted">{fmtTerm(it.fields)}</span></div>}</div>
              {!blocked(it) && <span className="row" style={{ gap: 6 }}>
                <select style={{ width: 'auto' }} value={it.fields.salutation ?? ''} onChange={(e) => setField(i, { salutation: e.target.value })} aria-label={`Title for ${it.name}`}><option value="">Mr./Ms.?</option>{SALUTATIONS.map((s) => <option key={s}>{s}</option>)}</select>
                <Button small kind="ghost" onClick={() => setItem(i, { open: !it.open })}>{it.open ? 'Hide details' : 'Edit details'}</Button></span>}
            </div>}
            {!many && blocked(it) && <Alert tone="warn">{it.name} already has offer letter {it.existing[0].ref_no}{fmtTerm(it.existing[0]) ? ` for ${fmtTerm(it.existing[0])}` : ''}.{' '}
              {it.renewal ? <>When that term is ending, issue a renewal: <Button small kind="primary" onClick={() => startRenewal(i)}>Renew from {longDate(it.renewal.term_start)}</Button></> : 'Revise or withdraw it from Offer letters.'}</Alert>}
            {!many && it.renewing && it.renewal?.previous && <p className="small muted" style={{ marginTop: 0 }}>Renews {it.renewal.previous.ref_no} ({fmtTerm(it.renewal.previous)}). The joining date stays the same; the letter is worded as a renewal and gets a new Ref. No.</p>}
            {it.warnings.map((w) => <div key={w} className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>{w}</div>)}
            {it.open && !blocked(it) && <div style={{ marginTop: many ? 10 : 0 }}>
              <OfferForm v={it.fields} set={(p) => setField(i, p)} />
              <div className="row small" style={{ gap: 10, marginTop: 6 }}>
                <span className="muted">Ref. No.: <span className="mono">{it.next_ref ?? 'needs a client code'}</span>{!revise && it.next_ref && ' (taken when issued)'}</span>
                <Button small kind="ghost" busy={a.busy} onClick={() => preview(it, 'pdf')}>Preview PDF</Button>
                <Button small kind="ghost" busy={a.busy} onClick={() => preview(it, 'docx')}>Preview Word</Button>
              </div>
            </div>}
          </div>))}
      </div>}
      <div className="modal-foot">
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" busy={a.busy} disabled={!items || (!revise && !ready.length)} onClick={issue}>
          {revise ? 'Save and regenerate' : ready.length > 1 ? `Issue ${ready.length} letters` : renewing ? 'Issue renewal letter' : 'Issue offer letter'}</Button>
      </div>
    </Modal>
  );
}
