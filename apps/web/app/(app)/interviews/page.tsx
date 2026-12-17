'use client';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, Page, useAction, useApi } from '@/lib/ui';
import { useTable, QuickSearch, SortSelect } from '@/lib/table';

const dayKey = (d: string) => new Date(d).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

export default function InterviewsPage() {
  const { data, error, reload } = useApi<any[]>('/interviews');
  const a = useAction();
  const t = useTable(data, { text: (i) => [i.full_name, i.phone, i.title, i.client, i.panel, i.round, i.mode, i.status, i.outcome],
    persist: 'interviews',
    sorts: { when: (i) => i.start_at, name: (i) => i.full_name, client: (i) => i.client, status: (i) => i.status }, initial: ['when', 'asc'] });
  const groups = new Map<string, any[]>();
  for (const i of t.rows) groups.set(dayKey(i.start_at), [...(groups.get(dayKey(i.start_at)) ?? []), i]);
  const patch = (id: number, body: any) => a.run(async () => { await api(`/interviews/${id}`, { method: 'PATCH', body }); reload(); });
  return (
    <Page title="Interviews" subtitle="Client interviews with automatic WhatsApp, SMS and email reminders. Schedule new ones from a requirement's pipeline.">
      <Alert>{error ?? a.error}</Alert>
      <QuickSearch t={t} placeholder="Search candidate, requirement, client, panel…"><SortSelect t={t} options={[['when', 'Date: earliest first'], ['when', 'Date: latest first', 'desc'], ['name', 'Candidate name'], ['client', 'Client'], ['status', 'Status']]} /></QuickSearch>
      {!data ? <Loading /> : data.length > 0 && !t.rows.length ? <Card><Empty>No interview matches “{t.q}”</Empty></Card> : !data.length ? <Card><Empty>No interviews in the last 30 or next 60 days</Empty></Card> : (
        <div className="stack">{[...groups.entries()].map(([day, items]) => (
          <Card key={day} title={day} pad={false}>
            <table className="t"><tbody>{items.map((i) => (
              <tr key={i.id}>
                <td style={{ width: 90 }}><b>{new Date(i.start_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</b><div className="small muted">{i.round}</div></td>
                <td><Link href={`/talent/${i.person_id}`}><b>{i.full_name}</b></Link><div className="small muted">{i.phone}</div></td>
                <td><Link href={`/requirements/${i.requirement_id}`}>{i.title}</Link><div className="small muted">{i.client} {i.panel && `· ${i.panel}`}</div></td>
                <td className="small">{i.mode}{i.link && <> · <a href={i.link} target="_blank" rel="noreferrer">join</a></>}<div className="muted">reminders: {i.reminder_channels.join(', ')}</div></td>
                <td><Badge>{i.status}</Badge>{i.outcome && <Badge tone={i.outcome === 'pass' ? 'green' : i.outcome === 'fail' ? 'red' : 'amber'}>{i.outcome}</Badge>}</td>
                <td className="n">{!['cancelled', 'completed'].includes(i.status) && <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <Button small onClick={() => patch(i.id, { status: 'completed' })}>Done</Button>
                  <Button small onClick={() => patch(i.id, { status: 'no_show' })}>No-show</Button>
                  <Button small kind="danger" onClick={() => patch(i.id, { status: 'cancelled' })}>Cancel</Button></div>}</td>
              </tr>))}</tbody></table>
          </Card>))}</div>
      )}
    </Page>
  );
}
