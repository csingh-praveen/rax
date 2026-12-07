'use client';
import Link from 'next/link';
import { Alert, Badge, Card, Empty, Loading, Page, dateTime, useApi } from '@/lib/ui';

export default function MessagesPage() {
  const { data, error } = useApi<any[]>('/messages');
  return (
    <Page title="Message log" subtitle="Every WhatsApp, SMS and email RAX sent, with delivery status and candidate replies. “Simulated” means the channel is not configured yet.">
      <Alert>{error}</Alert>
      <Card pad={false}>{!data ? <Loading /> : !data.length ? <Empty>No messages yet</Empty> : (
        <div className="table-wrap"><table className="t"><thead><tr><th>When</th><th>Channel</th><th>To</th><th>Template</th><th>Message</th><th>Status</th></tr></thead><tbody>
          {data.map((m) => <tr key={m.id}><td className="small">{dateTime(m.created_at)}</td><td><Badge tone={m.channel === 'whatsapp' ? 'green' : m.channel === 'sms' ? 'violet' : 'blue'}>{m.channel}</Badge></td>
            <td className="small">{m.person_id ? <Link href={`/talent/${m.person_id}`}>{m.full_name}</Link> : null}<div className="muted">{m.recipient}</div></td>
            <td className="small mono">{m.template}</td><td className="small" style={{ maxWidth: 480 }}>{m.body}{m.reply && <div><b>Reply:</b> {m.reply}</div>}{m.error && <div style={{ color: 'var(--bad)' }}>{m.error}</div>}</td><td><Badge>{m.status}</Badge></td></tr>)}
        </tbody></table></div>)}</Card>
    </Page>
  );
}
