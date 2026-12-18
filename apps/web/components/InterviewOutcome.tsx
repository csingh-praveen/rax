'use client';
/**
 * Record an interview's result (when marking it done, or editing it later) and correct its status.
 * Used by the Interviews list and the candidate pop-up on a requirement's pipeline.
 */
import { useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Field, Modal, useAction } from '@/lib/ui';

export const STATUS_LABEL: Record<string, string> = { scheduled: 'Scheduled', confirmed: 'Confirmed', reschedule_requested: 'Reschedule requested', completed: 'Done', cancelled: 'Cancelled', no_show: 'No-show' };
const STAGE_LABEL: Record<string, string> = { sourced: 'Sourced', screened: 'Screened', shortlisted: 'Shortlisted', submitted: 'Submitted', client_interview: 'Client interview', selected: 'Selected', offered: 'Offered', joined: 'Joined', dropped: 'Dropped' };
const OUTCOMES: [string, string, string][] = [['pass', 'Pass', 'green'], ['fail', 'Fail', 'red'], ['hold', 'On hold', 'amber'], ['', 'Not known yet', 'gray']];

export function OutcomeBadges({ i }: { i: any }) {
  return <span className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
    <Badge tone={i.status === 'completed' ? 'green' : ['cancelled', 'no_show'].includes(i.status) ? 'gray' : 'blue'}>{STATUS_LABEL[i.status] ?? i.status}</Badge>
    {i.outcome && <Badge tone={i.outcome === 'pass' ? 'green' : i.outcome === 'fail' ? 'red' : 'amber'}>{i.outcome === 'hold' ? 'on hold' : i.outcome}</Badge>}
    {i.rating ? <span className="small" title={`Rated ${i.rating} of 5`} style={{ color: 'var(--warn)', letterSpacing: 1 }}>{'★'.repeat(i.rating)}<span className="muted">{'★'.repeat(5 - i.rating)}</span></span> : null}
  </span>;
}

/** Suggested next pipeline stage for a result. */
function suggest(outcome: string, round: string, current: string) {
  if (['offered', 'joined'].includes(current)) return 'keep';
  if (outcome === 'pass' && /final|hr|client.?final|last/i.test(round)) return 'selected';
  if (outcome === 'fail') return 'dropped';
  return 'keep';
}

/** The result form: outcome, rating, feedback and where the candidate goes next. */
export function InterviewOutcomeModal({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (r: any) => void }) {
  const current = i.submission_stage as string | undefined;
  const [outcome, setOutcome] = useState<string>(i.outcome ?? '');
  const [rating, setRating] = useState<number | null>(i.rating ?? null);
  const [feedback, setFeedback] = useState<string>(i.feedback ?? '');
  const [stage, setStage] = useState<string>(i.status === 'completed' ? 'keep' : suggest(i.outcome ?? '', i.round ?? '', current ?? ''));
  const a = useAction();
  const locked = current && ['offered', 'joined'].includes(current);
  const pick = (o: string) => { setOutcome(o); if (i.status !== 'completed' || o !== i.outcome) setStage(suggest(o, i.round ?? '', current ?? '')); };
  const save = () => a.run(async () => {
    const r = await api(`/interviews/${i.id}/result`, { body: { status: 'completed', outcome: outcome || null, rating, feedback, stage } });
    onSaved(r);
  });
  return (
    <Modal title={`${i.status === 'completed' ? 'Interview outcome' : 'Mark interview done'}: ${i.full_name ?? ''} · ${i.round ?? ''}`} onClose={onClose}>
      <Alert>{a.error}</Alert>
      <Field label="Outcome">
        <div className="seg" role="radiogroup" aria-label="Outcome">{OUTCOMES.map(([v, l]) =>
          <button key={v} type="button" role="radio" aria-checked={outcome === v} className={`seg-btn${outcome === v ? ' on' : ''}${v ? ` seg-${v}` : ''}`} onClick={() => pick(v)}>{l}</button>)}</div>
      </Field>
      <Field label="Rating" hint="Optional: how the candidate did, 1 (poor) to 5 (excellent)">
        <div className="row" style={{ gap: 2 }} role="radiogroup" aria-label="Rating">{[1, 2, 3, 4, 5].map((n) =>
          <button key={n} type="button" className={`star${rating && n <= rating ? ' on' : ''}`} aria-label={`${n} of 5`} aria-checked={rating === n} role="radio" onClick={() => setRating(rating === n ? null : n)}>★</button>)}
          {rating && <button type="button" className="link small" style={{ marginLeft: 8 }} onClick={() => setRating(null)}>clear</button>}</div>
      </Field>
      <Field label="Client feedback / notes"><textarea rows={4} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="What the panel said: strengths, gaps, next steps…" /></Field>
      <Field label="Candidate’s stage on the pipeline" hint={locked ? `${i.full_name} is already ${STAGE_LABEL[current!].toLowerCase()}; change that from the pipeline` : current ? `Now: ${STAGE_LABEL[current] ?? current}. Moving them can be undone by changing the interview’s status back.` : undefined}>
        <select value={stage} disabled={!!locked} onChange={(e) => setStage(e.target.value)}>
          <option value="keep">Keep at {STAGE_LABEL[current ?? ''] ?? 'current stage'}</option>
          {current !== 'client_interview' && <option value="client_interview">Client interview (another round)</option>}
          {current !== 'selected' && <option value="selected">Selected</option>}
          {current !== 'dropped' && <option value="dropped">Dropped</option>}
        </select>
      </Field>
      <div className="modal-foot">
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" busy={a.busy} onClick={save}>{i.status === 'completed' ? 'Save outcome' : 'Mark done'}</Button>
      </div>
    </Modal>
  );
}

/** A menu to set any status; "Done" opens the outcome form; leaving "Done" warns what is undone. */
export function InterviewStatusMenu({ i, onDone, onChanged, onError }: { i: any; onDone: () => void; onChanged: (r: any) => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const change = async (to: string) => {
    if (!to || to === i.status) return;
    if (to === 'completed') { onDone(); return; }
    if (i.status === 'completed') {
      const lost = [i.outcome && `the outcome (${i.outcome === 'hold' ? 'on hold' : i.outcome})`, i.rating && 'the rating'].filter(Boolean).join(' and ');
      const back = i.stage_set && i.stage_before ? ` ${i.full_name} goes back to ${STAGE_LABEL[i.stage_before] ?? i.stage_before} on the pipeline.` : '';
      if ((lost || back) && !confirm(`Change this interview from Done to ${STATUS_LABEL[to]}?${lost ? ` This clears ${lost}.` : ''}${back} Notes are kept.`)) return;
    }
    setBusy(true);
    try { onChanged(await api(`/interviews/${i.id}/result`, { body: { status: to } })); } catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  return (
    <select className="small" style={{ width: 132 }} value="" disabled={busy} aria-label={`Change status of ${i.full_name}'s interview`} onChange={(e) => change(e.target.value)}>
      <option value="">{busy ? 'Saving…' : 'Change status'}</option>
      {Object.entries(STATUS_LABEL).filter(([k]) => k !== i.status).map(([k, l]) => <option key={k} value={k}>{k === 'completed' ? 'Done (record outcome)…' : l}</option>)}
    </select>
  );
}
