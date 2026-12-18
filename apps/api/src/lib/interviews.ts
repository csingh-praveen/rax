import { q, one, insert, update } from '../db/index.js';
import { enqueue, cancelJobs, registerHandler } from './jobs.js';
import { notifyPerson, buildIcs, type Channel } from './messaging.js';
import { config } from '../config.js';
import { signLink } from './auth.js';
import { getSettings } from './settings.js';

/** Reminder slots relative to the interview start. */
export const REMINDER_SLOTS = [
  { key: 't-24h', minutes: 24 * 60, lead: 'in 24 hours' },
  { key: 't-2h', minutes: 120, lead: 'in 2 hours' },
  { key: 't-15m', minutes: 15, lead: 'in 15 minutes' },
];

export async function interviewContext(id: number) {
  return one(
    `SELECT i.*, s.person_id, s.requirement_id, p.full_name, p.phone, p.email, p.whatsapp_opt_in, p.id AS pid,
            r.title AS role, c.name AS client
     FROM interviews i JOIN submissions s ON s.id = i.submission_id JOIN persons p ON p.id = s.person_id
     JOIN requirements r ON r.id = s.requirement_id JOIN clients c ON c.id = r.client_id WHERE i.id = $1`, [id]);
}

const fmtWhen = (d: Date, tz: string) => d.toLocaleString('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' });

export async function scheduleReminders(interviewId: number, now = new Date()) {
  await cancelJobs(`interview:${interviewId}:`);
  const i = await one('SELECT * FROM interviews WHERE id = $1', [interviewId]);
  if (!i || ['cancelled', 'completed', 'no_show'].includes(i.status)) return [];
  const start = new Date(i.start_at);
  const jobs = [await enqueue('interview_message', { interviewId, kind: 'confirmation' }, now, `interview:${interviewId}:confirmation:${start.getTime()}`)];
  for (const s of REMINDER_SLOTS) {
    const at = new Date(start.getTime() - s.minutes * 60e3);
    if (at > now) jobs.push(await enqueue('interview_message', { interviewId, kind: 'reminder', lead: s.lead }, at, `interview:${interviewId}:${s.key}:${start.getTime()}`));
  }
  // follow-up for feedback 1 hour after the end
  jobs.push(await enqueue('interview_feedback_nudge', { interviewId }, new Date(new Date(i.end_at).getTime() + 60 * 60e3), `interview:${interviewId}:feedback:${start.getTime()}`));
  return jobs;
}

export async function createInterview(data: any, now = new Date()) {
  const i = await insert('interviews', data);
  await q(`UPDATE submissions SET stage = 'client_interview' WHERE id = $1 AND stage IN ('sourced','screened','shortlisted','submitted')`, [i.submission_id]);
  await q(`UPDATE requirements SET status = 'interviewing' WHERE id = (SELECT requirement_id FROM submissions WHERE id = $1) AND status IN ('open','sourcing','submitted')`, [i.submission_id]);
  await scheduleReminders(i.id, now);
  return i;
}

export const INTERVIEW_STATUSES = ['scheduled', 'confirmed', 'reschedule_requested', 'completed', 'cancelled', 'no_show'];
const ACTIVE = ['scheduled', 'confirmed', 'reschedule_requested'];
const PIPELINE_STAGES = ['sourced', 'screened', 'shortlisted', 'submitted', 'client_interview', 'selected', 'offered', 'joined', 'dropped'];

async function logInterview(id: number, userId: number | null | undefined, action: string, diff: any) {
  await q(`INSERT INTO audit_log (user_id, entity, entity_id, action, diff) VALUES ($1, 'interview', $2, $3, $4)`, [userId ?? null, id, action, JSON.stringify(diff)]);
}

/**
 * Edit an interview's details. Status and outcome go through setInterviewResult, so stage moves can be undone.
 */
export async function updateInterview(id: number, patch: any, now = new Date(), userId?: number) {
  const before = await one('SELECT * FROM interviews WHERE id = $1', [id]);
  if (!before) return null;
  const { status, outcome, rating, feedback, ...details } = patch ?? {};
  let after: any = Object.keys(details).length ? await update('interviews', id, details, ['round', 'panel', 'start_at', 'end_at', 'timezone', 'mode', 'link', 'location', 'reminder_channels']) : before;
  if (status !== undefined || outcome !== undefined || rating !== undefined || feedback !== undefined) {
    // old behaviour for callers that only send an outcome: a pass in a final round selects the candidate
    const st = status ?? (outcome ? 'completed' : before.status);
    const stage = outcome === 'pass' && String(after.round ?? '').toLowerCase().includes('final') ? 'selected' : undefined;
    await setInterviewResult(id, { status: st, outcome: outcome === undefined ? before.outcome : outcome, rating: rating === undefined ? before.rating : rating, feedback: feedback === undefined ? before.feedback : feedback, stage }, userId, now);
  }
  after = await one('SELECT * FROM interviews WHERE id = $1', [id]);
  const moved = details.start_at && new Date(details.start_at).getTime() !== new Date(before.start_at).getTime();
  if (moved && ACTIVE.includes(after.status)) { await update('interviews', id, { status: 'scheduled' }); await scheduleReminders(id, now); }
  return one('SELECT * FROM interviews WHERE id = $1', [id]);
}

/**
 * Set an interview's status and, for a completed one, its outcome, rating and feedback; optionally move the candidate
 * on the pipeline (`stage`, or 'keep'). Leaving "completed" clears the outcome and rating and, if this interview moved
 * the candidate and they are still there, puts them back. Going back to scheduled brings back the reminders.
 */
export async function setInterviewResult(id: number, b: { status: string; outcome?: string | null; rating?: number | null; feedback?: string | null; stage?: string | null }, userId?: number, now = new Date()) {
  const i = await one(`SELECT i.*, s.stage AS sub_stage FROM interviews i JOIN submissions s ON s.id = i.submission_id WHERE i.id = $1`, [id]);
  if (!i) throw new Error('Interview not found');
  const status = String(b.status ?? i.status);
  if (!INTERVIEW_STATUSES.includes(status)) throw new Error('Unknown status');
  const done = status === 'completed';
  const outcome = done ? (b.outcome || null) : null;
  if (outcome && !['pass', 'fail', 'hold'].includes(outcome)) throw new Error('Outcome is pass, fail or hold');
  const rating = done && b.rating != null && b.rating !== ('' as any) ? Number(b.rating) : null;
  if (rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) throw new Error('Rating is 1 to 5');
  const feedback = b.feedback === undefined ? i.feedback : (String(b.feedback ?? '').trim().slice(0, 4000) || null);
  if (b.stage && b.stage !== 'keep' && !PIPELINE_STAGES.includes(b.stage)) throw new Error('Unknown pipeline stage');

  let stageBefore = i.stage_before, stageSet = i.stage_set, stageNote: string | null = null;
  // leaving "completed": undo the stage move this interview made, if the candidate hasn't been moved since
  if (!done && i.stage_set) {
    if (i.sub_stage === i.stage_set && i.stage_before) {
      await q('UPDATE submissions SET stage = $2 WHERE id = $1', [i.submission_id, i.stage_before]);
      stageNote = `moved back to ${i.stage_before}`;
    } else stageNote = `left at ${i.sub_stage} (changed since)`;
    stageBefore = null; stageSet = null;
  }
  // a completed interview can move the candidate
  if (done && b.stage && b.stage !== 'keep' && b.stage !== i.sub_stage) {
    if (['offered', 'joined'].includes(i.sub_stage)) throw new Error(`The candidate is already ${i.sub_stage}; change their stage from the pipeline`);
    if (!stageSet) stageBefore = i.sub_stage; // remember where they were before the first move
    await q('UPDATE submissions SET stage = $2 WHERE id = $1', [i.submission_id, b.stage]);
    stageSet = b.stage; stageNote = `moved to ${b.stage}`;
  }
  const statusChanged = status !== i.status;
  const outcomeChanged = outcome !== i.outcome || rating !== i.rating || feedback !== i.feedback;
  await q(`UPDATE interviews SET status = $2, outcome = $3, rating = $4, feedback = $5, stage_before = $6, stage_set = $7,
      status_at = CASE WHEN $8 THEN now() ELSE status_at END, status_by = CASE WHEN $8 THEN $10 ELSE status_by END,
      outcome_at = CASE WHEN $9 THEN now() ELSE outcome_at END, outcome_by = CASE WHEN $9 THEN $10 ELSE outcome_by END
    WHERE id = $1`, [id, status, outcome, rating, feedback, stageBefore, stageSet, statusChanged, outcomeChanged && done, userId ?? null]);

  if (['cancelled', 'completed', 'no_show'].includes(status)) await cancelJobs(`interview:${id}:`);
  else if (statusChanged && !ACTIVE.includes(i.status) && new Date(i.start_at) > now) await scheduleReminders(id, now); // reopened: reminders again
  if (statusChanged || outcomeChanged || stageNote) await logInterview(id, userId, statusChanged ? 'status' : 'outcome', { from: { status: i.status, outcome: i.outcome }, to: { status, outcome, rating }, stage: stageNote });
  return { ...(await one('SELECT * FROM interviews WHERE id = $1', [id])), stage_note: stageNote };
}

/** What happened to an interview, newest first. */
export async function interviewHistory(id: number) {
  return q(`SELECT a.action, a.diff, a.created_at, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.entity = 'interview' AND a.entity_id = $1 ORDER BY a.created_at DESC LIMIT 50`, [id]);
}

registerHandler('interview_message', async ({ interviewId, kind, lead }) => {
  const c = await interviewContext(interviewId);
  if (!c || ['cancelled', 'completed', 'no_show'].includes(c.status)) return;
  const start = new Date(c.start_at);
  const vars = {
    name: c.full_name.split(' ')[0], round: c.round, role: c.role, client: c.client, when: fmtWhen(start, c.timezone),
    mode: c.mode.replace('_', ' '), link: c.link || c.location || 'shared separately', lead,
  };
  const person = { id: c.pid, phone: c.phone, email: c.email, whatsapp_opt_in: c.whatsapp_opt_in };
  const attachments = kind === 'confirmation' ? [{
    filename: 'interview.ics', contentType: 'text/calendar',
    content: buildIcs({ uid: `rax-interview-${c.id}@rax`, start, end: new Date(c.end_at), summary: `${c.round} interview: ${c.role} (${c.client})`, description: `Join: ${vars.link}`, location: c.link || c.location }),
  }] : undefined;
  await notifyPerson(person, kind === 'confirmation' ? 'interview_confirmation' : 'interview_reminder', vars, { type: 'interview', id: c.id }, c.reminder_channels as Channel[], attachments);
});

registerHandler('interview_feedback_nudge', async ({ interviewId }) => {
  const c = await interviewContext(interviewId);
  if (!c || c.feedback || c.status === 'cancelled') return;
  await q(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('interview', $1, 'feedback_pending', '{}')`, [interviewId]);
});

registerHandler('consent_request', async ({ personId }) => {
  const p = await one('SELECT * FROM persons WHERE id = $1', [personId]);
  if (!p || p.consent_status !== 'pending') return;
  const s = await getSettings();
  const link = `${config.publicWebUrl}/p/consent/${signLink('consent', personId, 120)}`;
  await notifyPerson(p, 'consent_request', { name: p.full_name.split(' ')[0], company: s.company_name, link }, { type: 'person', id: personId }, ['sms', 'email']);
});

/** Apply an inbound WhatsApp/SMS reply (CONFIRM / RESCHEDULE / STOP) from a phone number. */
export async function applyReply(phone: string, text: string) {
  const norm = phone.startsWith('+') ? phone : `+${phone}`;
  const person = await one('SELECT * FROM persons WHERE phone = $1', [norm]);
  if (!person) return { matched: false };
  const t = text.trim().toUpperCase();
  await q(`UPDATE message_logs SET reply = $2, status = 'replied' WHERE id = (SELECT id FROM message_logs WHERE recipient = $1 ORDER BY id DESC LIMIT 1)`, [norm, text.slice(0, 500)]);
  if (t.startsWith('STOP')) {
    await update('persons', person.id, { consent_status: 'withdrawn', whatsapp_opt_in: false, status: 'do_not_engage' });
    await cancelJobs(`consent:${person.id}`);
    return { matched: true, action: 'opted_out' };
  }
  const next = await one(
    `SELECT i.* FROM interviews i JOIN submissions s ON s.id = i.submission_id WHERE s.person_id = $1 AND i.start_at > now() - interval '1 hour'
     AND i.status IN ('scheduled','confirmed','reschedule_requested') ORDER BY i.start_at LIMIT 1`, [person.id]);
  if (next && /^(CONFIRM|YES|OK)/.test(t)) { await update('interviews', next.id, { status: 'confirmed' }); return { matched: true, action: 'confirmed', interviewId: next.id }; }
  if (next && /^(RESCHEDULE|NO|CHANGE)/.test(t)) { await update('interviews', next.id, { status: 'reschedule_requested' }); return { matched: true, action: 'reschedule_requested', interviewId: next.id }; }
  if (/^(YES|CONFIRM|AGREE)/.test(t) && person.consent_status === 'pending') {
    await update('persons', person.id, { consent_status: 'given', consent_at: new Date(), whatsapp_opt_in: true });
    return { matched: true, action: 'consent_given' };
  }
  return { matched: true, action: 'logged' };
}
