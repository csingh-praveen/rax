'use client';
import { useEffect, useMemo, useState } from 'react';
import { api, fileUrl } from '@/lib/api';
import { Alert, Button, Modal, useAction, useApi } from '@/lib/ui';

const STAGE_LABEL: Record<string, string> = { sourced: 'Sourced', screened: 'Screened', shortlisted: 'Shortlisted', submitted: 'Submitted', client_interview: 'Client interview',
  selected: 'Selected', offered: 'Offered', joined: 'Joined', dropped: 'Dropped' };
const KEY = 'rax.resumeExport';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };

/** Export JD-aligned, detailed Word resumes of shortlisted (or chosen) candidates of a requirement. */
export function ExportResumes({ requirement, pipeline, onClose, onDone }: { requirement: any; pipeline: any[]; onClose: () => void; onDone: () => void }) {
  const templates = useApi<any[]>('/resume-templates');
  const saved = useMemo(load, []);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(pipeline.filter((s) => s.stage === 'shortlisted').map((s) => s.id)));
  const [contact, setContact] = useState<{ phone: boolean; email: boolean; linkedin: boolean }>(saved.contact ?? { phone: false, email: false, linkedin: false });
  const [template, setTemplate] = useState<string>(saved.template ?? 'standard');
  const [combine, setCombine] = useState<boolean>(saved.combine ?? false);
  const [useAi, setUseAi] = useState(false);
  const [out, setOut] = useState<any>(null);
  const a = useAction();
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify({ contact, template, combine })); } catch { /* private mode */ } }, [contact, template, combine]);
  const stages = [...new Set(pipeline.map((s) => s.stage))];
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const pickStage = (st: string) => setPicked((p) => { const n = new Set(p); const ids = pipeline.filter((s) => s.stage === st).map((s) => s.id); const all = ids.every((i) => n.has(i)); ids.forEach((i) => (all ? n.delete(i) : n.add(i))); return n; });
  const run = () => a.run(async () => {
    const res = await api(`/requirements/${requirement.id}/export-resumes`, { body: { submission_ids: [...picked], contact, template, combine, use_ai: useAi } });
    setOut(res); onDone();
    window.location.href = fileUrl(`/resume-exports/${res.id}/file`);
  });
  const flagged = (out?.items ?? []).filter((i: any) => i.changes?.length);
  return (
    <Modal title={`Export resumes — ${requirement.title}`} onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      {!out ? <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>A detailed Word resume for each candidate, aligned with this JD: summary, technical skills, the full employment history with the projects done under each employer, certifications and education.
          Where a role has no project in the source resume, a generic project is written from the skills used in that role and flagged for you to review.</p>
        <div>
          <div className="spread"><b>Candidates ({picked.size} selected)</b>
            <span className="row small">{stages.map((st) => <button key={st} className="linklike small" onClick={() => pickStage(st)}>{STAGE_LABEL[st] ?? st}</button>)}</span></div>
          {!pipeline.length ? <div className="muted small">No candidates in the pipeline yet. Shortlist people from Suggested candidates first.</div> :
            <div className="export-list">{pipeline.map((s) => <label key={s.id} className="export-row">
              <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
              <span><b>{s.full_name}</b> <span className="small muted">{s.headline ? `· ${String(s.headline).split('|')[0]}` : ''}</span></span>
              <span className="small muted">{STAGE_LABEL[s.stage] ?? s.stage}{s.match_score != null ? ` · ${Math.round(s.match_score)}%` : ''}</span>
            </label>)}</div>}
        </div>
        <div className="grid g2">
          <div>
            <b>Contact details in the file</b>
            <label className="row small"><input type="checkbox" checked={contact.phone} disabled={template === 'anonymised'} onChange={(e) => setContact({ ...contact, phone: e.target.checked })} /> Phone number</label>
            <label className="row small"><input type="checkbox" checked={contact.email} disabled={template === 'anonymised'} onChange={(e) => setContact({ ...contact, email: e.target.checked })} /> Email ID</label>
            <label className="row small"><input type="checkbox" checked={contact.linkedin} disabled={template === 'anonymised'} onChange={(e) => setContact({ ...contact, linkedin: e.target.checked })} /> LinkedIn profile</label>
          </div>
          <div className="stack" style={{ gap: 6 }}>
            <label className="small"><b>Layout</b><select value={template} onChange={(e) => setTemplate(e.target.value)}>{(templates.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
            <label className="small"><b>Files</b><select value={combine ? 'one' : 'each'} onChange={(e) => setCombine(e.target.value === 'one')}>
              <option value="each">One Word file per candidate (zip)</option><option value="one">All candidates in one Word file</option></select></label>
            <label className="row small"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> Polish the wording with AI (uses Anthropic credits; nothing new is added)</label>
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" busy={a.busy} disabled={!picked.size} onClick={run}>Export {picked.size || ''} resume{picked.size === 1 ? '' : 's'}</Button>
        </div>
      </div> : <div className="stack">
        <Alert tone="good">{out.items.length} resume{out.items.length === 1 ? '' : 's'} exported to <b>{out.filename}</b>. The download should start by itself.</Alert>
        <div className="row"><a className="btn primary" href={fileUrl(`/resume-exports/${out.id}/file`)}>Download {out.filename}</a><Button onClick={() => setOut(null)}>Export again</Button></div>
        {flagged.length > 0 && <div>
          <b>Check before sending</b>
          <ul className="small">{flagged.map((i: any) => <li key={i.person_id}><b>{i.name}:</b> {i.changes.map((c: any) => c.change).join(' ')}</li>)}</ul>
        </div>}
      </div>}
    </Modal>
  );
}
