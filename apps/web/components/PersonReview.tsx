'use client';
import { useEffect } from 'react';
import { api, fileUrl } from '@/lib/api';
import { Alert, Button, ChipInput, Field, Loading, Modal, useAction, useApi, useForm } from '@/lib/ui';

/** Side-by-side review: source document on the left, extracted fields on the right. */
export function PersonReview({ personId, onClose }: { personId: number; onClose: () => void }) {
  const { data } = useApi(`/persons/${personId}`);
  const f = useForm<any>({});
  const a = useAction();
  useEffect(() => {
    if (!data) return;
    const p = data.person;
    f.setV({ full_name: p.full_name, email: p.email ?? '', phone: p.phone ?? '', linkedin_url: p.linkedin_url ?? '', city: p.city ?? '', state: p.state ?? '', country: p.country ?? '',
      headline: p.headline ?? '', current_org: p.current_org ?? '', current_designation: p.current_designation ?? '', current_start: p.current_start ?? '',
      employment_type: p.employment_type ?? '', work_mode: p.work_mode ?? '', total_exp_years: p.total_exp_months != null ? (p.total_exp_months / 12).toFixed(1) : '',
      notice_days: p.notice_days ?? '', status: p.status, primary_stack: p.primary_stack ?? [] });
  }, [data]); // eslint-disable-line
  const doc = data?.documents?.find((d: any) => d.doc_class === 'resume') ?? data?.documents?.[0];
  const save = (approve: boolean) => a.run(async () => {
    const v = f.v;
    await api(`/persons/${personId}`, { method: 'PATCH', body: { ...v, total_exp_months: v.total_exp_years === '' ? null : Math.round(Number(v.total_exp_years) * 12), notice_days: v.notice_days === '' ? null : Number(v.notice_days),
      current_start: v.current_start || null, employment_type: v.employment_type || null, work_mode: v.work_mode || null, work_mode_verified: !!v.work_mode } });
    if (approve) await api(`/persons/${personId}/approve-review`, { body: {} });
    onClose();
  });
  return (
    <Modal title="Review extracted profile" onClose={onClose} wide>
      {!data ? <Loading /> : (
        <div className="grid g2">
          <div>
            {doc && /\.(pdf|png|jpe?g)$/i.test(doc.filename)
              ? <iframe title="Source document" src={fileUrl(`/documents/${doc.id}/file`)} style={{ width: '100%', height: 560, border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }} />
              : data.person.resume_text
                ? <pre className="card card-body small" style={{ height: 560, overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0, fontFamily: 'inherit' }}>{data.person.resume_text}</pre>
                : <Alert tone="info">No source document</Alert>}
            {doc && <a className="small" href={fileUrl(`/documents/${doc.id}/file`)} target="_blank" rel="noreferrer">Open original ({doc.filename})</a>}
            {doc?.error && <Alert tone="warn">{doc.error}</Alert>}
          </div>
          <div className="stack">
            <Alert>{a.error}</Alert>
            <div className="small muted">Extraction confidence: {data.person.extraction_confidence != null ? `${Math.round(data.person.extraction_confidence * 100)}%` : '—'}. Fields left empty were not found in the document.</div>
            <div className="form">
              <Field label="Full name"><input value={f.v.full_name ?? ''} onChange={f.set('full_name')} /></Field>
              <Field label="Headline / title"><input value={f.v.headline ?? ''} onChange={f.set('headline')} /></Field>
              <Field label="Email"><input value={f.v.email ?? ''} onChange={f.set('email')} style={!f.v.email ? { borderColor: 'var(--warn)' } : undefined} /></Field>
              <Field label="Phone"><input value={f.v.phone ?? ''} onChange={f.set('phone')} style={!f.v.phone ? { borderColor: 'var(--warn)' } : undefined} /></Field>
              <Field label="Current organisation"><input value={f.v.current_org ?? ''} onChange={f.set('current_org')} /></Field>
              <Field label="Current designation"><input value={f.v.current_designation ?? ''} onChange={f.set('current_designation')} /></Field>
              <Field label="In current role since"><input type="date" value={f.v.current_start ?? ''} onChange={f.set('current_start')} /></Field>
              <Field label="Total experience (yrs)"><input type="number" step="0.1" value={f.v.total_exp_years ?? ''} onChange={f.set('total_exp_years')} /></Field>
              <Field label="Employment type"><select value={f.v.employment_type ?? ''} onChange={f.set('employment_type')}><option value="">Not stated</option><option value="full_time">Full-time</option><option value="contract">Contract</option><option value="freelance">Freelance</option><option value="part_time">Part-time</option></select></Field>
              <Field label="Current work mode" hint="Saving marks it verified"><select value={f.v.work_mode ?? ''} onChange={f.set('work_mode')}><option value="">Not stated</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">Work from office</option></select></Field>
              <Field label="City"><input value={f.v.city ?? ''} onChange={f.set('city')} /></Field>
              <Field label="State"><input value={f.v.state ?? ''} onChange={f.set('state')} /></Field>
              <Field label="Country"><input value={f.v.country ?? ''} onChange={f.set('country')} /></Field>
              <Field label="Notice (days)"><input type="number" value={f.v.notice_days ?? ''} onChange={f.set('notice_days')} /></Field>
              <Field label="Primary tech stack" span={2}><ChipInput value={f.v.primary_stack ?? []} onChange={(v) => f.patch({ primary_stack: v })} /></Field>
            </div>
            <div className="small"><b>Skills found:</b> {data.skills.map((s: any) => `${s.skill}${s.months ? ` (${(s.months / 12).toFixed(1)}y)` : ''}`).join(', ') || '—'}</div>
            <div className="modal-foot"><Button onClick={() => save(false)} busy={a.busy}>Save</Button><Button kind="primary" onClick={() => save(true)} busy={a.busy}>Save & approve</Button></div>
          </div>
        </div>
      )}
    </Modal>
  );
}
