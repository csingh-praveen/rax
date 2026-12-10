'use client';
import { useAiAvailable } from '@/lib/ai';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Button, ChipInput, Field, Modal, useAction, useApi, useForm } from '@/lib/ui';

export function RequirementForm({ initial, clientId, onClose, onSaved }: { initial?: any; clientId?: number; onClose: () => void; onSaved: (r: any) => void }) {
  const clients = useApi<any[]>('/clients');
  const users = useApi<any[]>('/users');
  const f = useForm({
    client_id: clientId ? String(clientId) : '', contact_id: '', contract_id: '', title: '', jd_text: '', positions: '1',
    must_skills: [] as string[], nice_skills: [] as string[], exp_min: '', exp_max: '', work_mode: 'any', locations: [] as string[],
    bill_rate: '', rate_unit: 'month', start_date: '', duration_months: '', priority: 'medium', recruiter_id: '',
    work_shift: '', work_start: '', work_end: '', work_timezone: 'IST', work_days: 'Mon-Fri', work_timing_notes: '',
    ...(initial ? { ...initial, client_id: String(initial.client_id), contact_id: initial.contact_id ? String(initial.contact_id) : '', contract_id: initial.contract_id ? String(initial.contract_id) : '',
      locations: (initial.locations ?? []).map((l: any) => l.city ?? l.state ?? l.country), recruiter_id: initial.recruiter_id ? String(initial.recruiter_id) : '' } : {}),
  });
  const client = useApi(f.v.client_id ? `/clients/${f.v.client_id}` : null, [f.v.client_id]);
  const a = useAction();
  const parse = useAction();

  useEffect(() => { if (!initial && client.data?.contracts?.length === 1 && !f.v.contract_id) f.patch({ contract_id: String(client.data.contracts[0].id) }); }, [client.data]); // eslint-disable-line

  const aiOn = useAiAvailable();
  const [aiNote, setAiNote] = useState<string | null>(null);
  const parseJd = (withAi = false) => parse.run(async () => {
    const p = await api(withAi ? '/ai/parse-jd' : '/requirements/parse-jd', { body: { jd_text: f.v.jd_text, requirement_id: initial?.id } });
    setAiNote(withAi ? (p.ai_added?.length ? `AI added: ${p.ai_added.join(', ')}` : 'AI found nothing the rules had missed.') : null);
    f.patch({
      title: f.v.title || p.title || '', must_skills: p.must_skills, nice_skills: p.nice_skills,
      exp_min: p.exp_min != null ? String(p.exp_min) : f.v.exp_min, exp_max: p.exp_max != null ? String(p.exp_max) : f.v.exp_max,
      work_mode: p.work_mode ?? f.v.work_mode, locations: p.locations.map((l: any) => l.city),
      work_shift: p.work_shift ?? f.v.work_shift, work_start: p.work_start ?? f.v.work_start, work_end: p.work_end ?? f.v.work_end,
      work_timezone: p.work_timezone ?? f.v.work_timezone, work_days: p.work_days ?? f.v.work_days, work_timing_notes: p.work_timing_notes ?? f.v.work_timing_notes,
    });
  });

  const save = () => a.run(async () => {
    const n = (v: string) => (v === '' ? null : Number(v));
    const body = {
      ...f.v, client_id: Number(f.v.client_id), contact_id: n(f.v.contact_id), contract_id: n(f.v.contract_id), positions: Number(f.v.positions || 1),
      exp_min: n(f.v.exp_min), exp_max: n(f.v.exp_max), bill_rate: n(f.v.bill_rate), duration_months: n(f.v.duration_months), recruiter_id: n(f.v.recruiter_id),
      start_date: f.v.start_date || null, locations: f.v.locations.map((c: string) => ({ city: c })),
    };
    onSaved(initial?.id ? await api(`/requirements/${initial.id}`, { method: 'PATCH', body }) : await api('/requirements', { body }));
  });

  return (
    <Modal title={initial?.id ? 'Edit requirement' : 'New requirement'} onClose={onClose} wide>
      <Alert>{a.error ?? parse.error}</Alert>
      <div className="grid g2">
        <div className="stack">
          <Field label="Job description" hint="Paste the JD, then extract skills, experience, work mode and location"><textarea style={{ minHeight: 300 }} value={f.v.jd_text ?? ''} onChange={f.set('jd_text')} /></Field>
          <div className="row"><Button onClick={() => parseJd(false)} busy={parse.busy} disabled={!f.v.jd_text}>Extract from JD</Button>
            {aiOn && <Button kind="ghost" onClick={() => parseJd(true)} busy={parse.busy} disabled={!f.v.jd_text}>Extract with AI (credits)</Button>}
            {aiNote && <span className="small muted">{aiNote}</span>}</div>
        </div>
        <div className="form">
          <Field label="Client"><select value={f.v.client_id} onChange={f.set('client_id')}><option value="">Select…</option>{(clients.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Client SPOC"><select value={f.v.contact_id} onChange={f.set('contact_id')}><option value="">—</option>{(client.data?.contacts ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.role})</option>)}</select></Field>
          <Field label="Role title" span={2}><input value={f.v.title} onChange={f.set('title')} /></Field>
          <Field label="Must-have skills" span={2}><ChipInput value={f.v.must_skills} onChange={(v) => f.patch({ must_skills: v })} placeholder="Type and press Enter" /></Field>
          <Field label="Nice-to-have skills" span={2}><ChipInput value={f.v.nice_skills} onChange={(v) => f.patch({ nice_skills: v })} /></Field>
          <Field label="Experience min (yrs)"><input type="number" value={f.v.exp_min ?? ''} onChange={f.set('exp_min')} /></Field>
          <Field label="Experience max (yrs)"><input type="number" value={f.v.exp_max ?? ''} onChange={f.set('exp_max')} /></Field>
          <Field label="Work mode"><select value={f.v.work_mode} onChange={f.set('work_mode')}><option value="any">Any</option><option value="remote">Remote</option><option value="hybrid">Hybrid</option><option value="onsite">Work from office</option></select></Field>
          <Field label="Positions"><input type="number" value={f.v.positions} onChange={f.set('positions')} /></Field>
          <Field label="Locations (cities)" span={2}><ChipInput value={f.v.locations} onChange={(v) => f.patch({ locations: v })} /></Field>
          <Field label="Work timings" span={2} hint="Shift, hours and days the contractor must work (filled from the JD when it mentions them)">
            <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
              <select style={{ width: 170 }} value={f.v.work_shift ?? ''} onChange={f.set('work_shift')}>
                <option value="">Shift…</option><option value="general">General (India day)</option><option value="uk">UK shift</option><option value="us">US shift</option>
                <option value="apac">APAC shift</option><option value="night">Night shift</option><option value="rotational">Rotational</option><option value="flexible">Flexible hours</option></select>
              <input type="time" style={{ width: 120 }} value={f.v.work_start ?? ''} onChange={f.set('work_start')} title="Start time" />
              <span className="small muted" style={{ alignSelf: 'center' }}>to</span>
              <input type="time" style={{ width: 120 }} value={f.v.work_end ?? ''} onChange={f.set('work_end')} title="End time" />
              <select style={{ width: 90 }} value={f.v.work_timezone ?? 'IST'} onChange={f.set('work_timezone')}>{['IST', 'GMT', 'BST', 'CET', 'EST', 'CST', 'PST', 'SGT', 'AEST', 'GST', 'UTC'].map((z) => <option key={z}>{z}</option>)}</select>
              <select style={{ width: 120 }} value={f.v.work_days ?? 'Mon-Fri'} onChange={f.set('work_days')}>{['Mon-Fri', 'Mon-Sat', 'Sun-Thu', 'Rotational'].map((d) => <option key={d}>{d}</option>)}</select>
            </div>
            <input style={{ marginTop: 6 }} placeholder="Notes, e.g. 4 hours overlap with EST, weekend support on rotation" value={f.v.work_timing_notes ?? ''} onChange={f.set('work_timing_notes')} />
          </Field>
          <Field label="Contract"><select value={f.v.contract_id} onChange={f.set('contract_id')}><option value="">—</option>{(client.data?.contracts ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Bill rate (₹)"><div className="row" style={{ flexWrap: 'nowrap' }}><input type="number" value={f.v.bill_rate ?? ''} onChange={f.set('bill_rate')} /><select style={{ width: 110 }} value={f.v.rate_unit ?? 'month'} onChange={f.set('rate_unit')}><option value="month">/ month</option><option value="hour">/ hour</option></select></div></Field>
          <Field label="Start date"><input type="date" value={f.v.start_date ?? ''} onChange={f.set('start_date')} /></Field>
          <Field label="Duration (months)"><input type="number" value={f.v.duration_months ?? ''} onChange={f.set('duration_months')} /></Field>
          <Field label="Priority"><select value={f.v.priority} onChange={f.set('priority')}>{['low', 'medium', 'high', 'critical'].map((p) => <option key={p}>{p}</option>)}</select></Field>
          <Field label="Recruiter"><select value={f.v.recruiter_id} onChange={f.set('recruiter_id')}><option value="">Me</option>{(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        </div>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} disabled={!f.v.client_id} onClick={save}>Save requirement</Button></div>
    </Modal>
  );
}
