'use client';
import Link from 'next/link';
import { Alert, Badge, Card, Empty, Loading, Page, dateTime, useApi } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';

export default function MessagesPage() {
  const { data, error } = useApi<any[]>('/messages');
  const t = useTable(data, { text: (m) => [m.full_name, m.recipient, m.channel, m.template, m.body, m.reply, m.status],
    sorts: { when: (m) => m.created_at, channel: (m) => m.channel, to: (m) => m.full_name ?? m.recipient, template: (m) => m.template, status: (m) => m.status }, initial: ['when', 'desc'] });
  return (
    <Page title="Message log" subtitle="Every WhatsApp, SMS and email RAX sent, with delivery status and candidate replies. “Simulated” means the channel is not configured yet.">
      <Alert>{error}</Alert>
      <QuickSearch t={t} placeholder="Search name, number, email, template, text…" />
      <Card pad={false}>{!data ? <Loading /> : !data.length ? <Empty>No messages yet</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><t.Th k="when">When</t.Th><t.Th k="channel">Channel</t.Th><t.Th k="to">To</t.Th><t.Th k="template">Template</t.Th><th>Message</th><t.Th k="status">Status</t.Th></tr></thead><tbody>
          {t.rows.map((m) => <tr key={m.id}><td className="small">{dateTime(m.created_at)}</td><td><Badge tone={m.channel === 'whatsapp' ? 'green' : m.channel === 'sms' ? 'violet' : 'blue'}>{m.channel}</Badge></td>
            <td className="small">{m.person_id ? <Link href={`/talent/${m.person_id}`}>{m.full_name}</Link> : null}<div className="muted">{m.recipient}</div></td>
            <td className="small mono">{m.template}</td><td className="small" style={{ maxWidth: 480 }}>{m.body}{m.reply && <div><b>Reply:</b> {m.reply}</div>}{m.error && <div style={{ color: 'var(--bad)' }}>{m.error}</div>}</td><td><Badge>{m.status}</Badge></td></tr>)}
        </tbody></table></div>)}</Card>
    </Page>
  );
}
