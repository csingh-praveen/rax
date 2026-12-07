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

export async function updateInterview(id: number, patch: any, now = new Date()) {
  const before = await one('SELECT * FROM interviews WHERE id = $1', [id]);
  const after = await update('interviews', id, patch, ['round', 'panel', 'start_at', 'end_at', 'timezone', 'mode', 'link', 'location', 'status', 'feedback', 'rating', 'outcome', 'reminder_channels']);
  if (!before || !after) return after;
  const moved = patch.start_at && new Date(patch.start_at).getTime() !== new Date(before.start_at).getTime();
  if (['cancelled', 'completed', 'no_show'].includes(after.status)) await cancelJobs(`interview:${id}:`);
  else if (moved) { await update('interviews', id, { status: 'scheduled' }); await scheduleReminders(id, now); }
  if (patch.outcome === 'pass' && after.round?.toLowerCase().includes('final')) {
    await q(`UPDATE submissions SET stage = 'selected' WHERE id = $1`, [after.submission_id]);
  }
  return one('SELECT * FROM interviews WHERE id = $1', [id]);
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
