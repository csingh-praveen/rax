import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { insert, update, one } from '../db/index.js';

export type Channel = 'whatsapp' | 'sms' | 'email';

/**
 * Message templates. `text` is used for email/SMS bodies and the simulated log;
 * `wa` is the approved WhatsApp *utility* template name and its ordered body parameters.
 * Register the same templates in Meta Business Manager and (for SMS) on your DLT portal.
 */
export const TEMPLATES: Record<string, { subject: string; text: string; wa: string; params: string[] }> = {
  interview_confirmation: {
    subject: 'Interview scheduled: {{role}} with {{client}}',
    text: 'Hi {{name}}, your {{round}} interview for {{role}} with {{client}} is on {{when}} ({{mode}}). Link/venue: {{link}}. Reply CONFIRM to confirm or RESCHEDULE if you need another slot.',
    wa: 'rax_interview_confirmation', params: ['name', 'round', 'role', 'client', 'when', 'link'],
  },
  interview_reminder: {
    subject: 'Reminder: {{role}} interview {{lead}}',
    text: 'Hi {{name}}, reminder: your {{round}} interview for {{role}} with {{client}} starts {{lead}} ({{when}}). Join: {{link}}. Reply RESCHEDULE if you cannot make it.',
    wa: 'rax_interview_reminder', params: ['name', 'round', 'role', 'lead', 'when', 'link'],
  },
  consent_request: {
    subject: 'Please confirm your profile with {{company}}',
    text: 'Hi {{name}}, {{company}} holds your profile for IT contract opportunities. Please confirm your details and consent here: {{link}}. Reply STOP to opt out and have your data removed.',
    wa: 'rax_consent_request', params: ['name', 'company', 'link'],
  },
  timesheet_reminder: {
    subject: 'Timesheet due for {{period}}',
    text: 'Hi {{name}}, please submit your timesheet for {{period}} ({{client}}) by {{due}}: {{link}}',
    wa: 'rax_timesheet_reminder', params: ['name', 'period', 'client', 'due', 'link'],
  },
  timesheet_escalation: {
    subject: 'Overdue timesheet: {{contractor}} ({{client}})',
    text: 'Timesheet for {{contractor}} at {{client}} for {{period}} is still not submitted ({{days}} days overdue).',
    wa: 'rax_timesheet_escalation', params: ['contractor', 'client', 'period', 'days'],
  },
  timesheet_approval_request: {
    subject: 'Approve timesheet: {{contractor}} - {{period}}',
    text: 'Hi {{name}}, {{contractor}} submitted {{quantity}} for {{period}}. Approve or reject here: {{link}}',
    wa: 'rax_timesheet_approval', params: ['name', 'contractor', 'quantity', 'period', 'link'],
  },
  contract_end_alert: {
    subject: 'Contract ending in {{days}} days: {{contractor}} at {{client}}',
    text: '{{contractor}}\'s assignment at {{client}} ends on {{end}} ({{days}} days). Plan an extension or redeployment.',
    wa: 'rax_contract_end_alert', params: ['contractor', 'client', 'end', 'days'],
  },
  payout_remittance: {
    subject: 'Payment sent: {{amount}}',
    text: 'Hi {{name}}, we have paid {{amount}} (gross {{gross}}, TDS {{tds}}) for {{period}}. Reference: {{reference}}.',
    wa: 'rax_payout_remittance', params: ['name', 'amount', 'period', 'reference'],
  },
  invoice_reminder: {
    subject: 'Payment reminder: invoice {{number}}',
    text: 'Dear {{name}}, invoice {{number}} for {{amount}} was due on {{due}}. Kindly arrange payment or let us know the expected date.',
    wa: 'rax_invoice_reminder', params: ['name', 'number', 'amount', 'due'],
  },
};

/** True if a message with this dedupe key (any channel) was already logged. */
export async function alreadySent(key: string) {
  return !!(await one(`SELECT 1 FROM message_logs WHERE dedupe_key LIKE $1 LIMIT 1`, [`${key}%`]));
}

export const render = (tpl: string, vars: Record<string, any>) => tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));

export interface SendOptions {
  channel: Channel; template: keyof typeof TEMPLATES | string; to: string;
  vars: Record<string, any>; personId?: number; refType?: string; refId?: number;
  attachments?: { filename: string; content: string | Buffer; contentType?: string }[];
  dedupeKey?: string;
}

let mailer: ReturnType<typeof nodemailer.createTransport> | undefined;

export async function sendMessage(o: SendOptions) {
  const t = TEMPLATES[o.template];
  if (!t) throw new Error(`unknown template ${o.template}`);
  const body = render(t.text, o.vars);
  const log = await insert('message_logs', {
    channel: o.channel, template: o.template, recipient: o.to, person_id: o.personId, ref_type: o.refType, ref_id: o.refId, body, status: 'queued', dedupe_key: o.dedupeKey,
  });
  try {
    let provider = 'simulated', providerId: string | undefined, status = 'simulated';
    if (o.channel === 'whatsapp' && config.whatsapp.token && config.whatsapp.phoneNumberId) {
      const res = await fetch(`https://graph.facebook.com/${config.whatsapp.apiVersion}/${config.whatsapp.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.whatsapp.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp', to: o.to.replace(/^\+/, ''), type: 'template',
          template: { name: t.wa, language: { code: config.whatsapp.lang }, components: [{ type: 'body', parameters: t.params.map((p) => ({ type: 'text', text: String(o.vars[p] ?? '-') })) }] },
        }),
      });
      const data: any = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? `WhatsApp ${res.status}`);
      provider = 'whatsapp_cloud'; providerId = data.messages?.[0]?.id; status = 'sent';
    } else if (o.channel === 'sms' && config.sms.msg91AuthKey && config.sms.flows[o.template]) {
      const res = await fetch('https://control.msg91.com/api/v5/flow', {
        method: 'POST',
        headers: { authkey: config.sms.msg91AuthKey, 'content-type': 'application/json' },
        body: JSON.stringify({ template_id: config.sms.flows[o.template], recipients: [{ mobiles: o.to.replace(/^\+/, ''), ...o.vars }] }),
      });
      if (!res.ok) throw new Error(`MSG91 ${res.status}`);
      provider = 'msg91'; status = 'sent';
    } else if (o.channel === 'email' && config.smtp.host) {
      mailer ??= nodemailer.createTransport({ host: config.smtp.host, port: config.smtp.port, secure: config.smtp.port === 465, auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined });
      const info = await mailer.sendMail({ from: config.smtp.from, to: o.to, subject: render(t.subject, o.vars), text: body, attachments: o.attachments });
      provider = 'smtp'; providerId = info.messageId; status = 'sent';
    }
    return await update('message_logs', log.id, { status, provider, provider_id: providerId });
  } catch (e: any) {
    return await update('message_logs', log.id, { status: 'failed', error: String(e?.message ?? e).slice(0, 500) });
  }
}

/** Send on every channel the person can receive, honouring WhatsApp opt-in. */
export async function notifyPerson(person: any, template: string, vars: Record<string, any>, ref: { type: string; id: number }, channels: Channel[] = ['whatsapp', 'sms', 'email'], attachments?: SendOptions['attachments'], dedupeKey?: string) {
  const out = [];
  for (const ch of channels) {
    if (ch === 'whatsapp' && (!person.phone || !person.whatsapp_opt_in)) continue;
    if (ch === 'sms' && !person.phone) continue;
    if (ch === 'email' && !person.email) continue;
    out.push(await sendMessage({ channel: ch, template, to: ch === 'email' ? person.email : person.phone, vars, personId: person.id, refType: ref.type, refId: ref.id, attachments: ch === 'email' ? attachments : undefined, dedupeKey: dedupeKey ? `${dedupeKey}:${ch}` : undefined }));
  }
  return out;
}

/** Build an .ics invite for an interview. */
export function buildIcs(o: { uid: string; start: Date; end: Date; summary: string; description: string; location?: string }) {
  const f = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RAX//Interviews//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
    `UID:${o.uid}`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(o.start)}`, `DTEND:${f(o.end)}`,
    `SUMMARY:${o.summary}`, `DESCRIPTION:${o.description.replace(/\n/g, '\\n')}`, o.location ? `LOCATION:${o.location}` : '',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).join('\r\n');
}
