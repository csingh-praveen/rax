'use client';
import Link from 'next/link';
import { useState } from 'react';
import { InterviewOutcomeModal, InterviewStatusMenu, OutcomeBadges, STATUS_LABEL } from '@/components/InterviewOutcome';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, Page, useAction, useApi } from '@/lib/ui';
import { useTable, QuickSearch, SortSelect } from '@/lib/table';

const ACTIVE = ['scheduled', 'confirmed', 'reschedule_requested'];
const dayKey = (d: string) => new Date(d).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

export default function InterviewsPage() {
  const { data, error, reload } = useApi<any[]>('/interviews');
  const a = useAction();
  const t = useTable(data, { text: (i) => [i.full_name, i.phone, i.title, i.client, i.panel, i.round, i.mode, i.status, i.outcome],
    persist: 'interviews',
    sorts: { when: (i) => i.start_at, name: (i) => i.full_name, client: (i) => i.client, status: (i) => i.status }, initial: ['when', 'asc'] });
  const groups = new Map<string, any[]>();
  for (const i of t.rows) groups.set(dayKey(i.start_at), [...(groups.get(dayKey(i.start_at)) ?? []), i]);
  const [done, setDone] = useState<any>(null);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const result = (i: any, status: string) => a.run(async () => { setErr(null); const r = await api(`/interviews/${i.id}/result`, { body: { status } }); setNote(r.stage_note ? `${i.full_name}: ${r.stage_note.replace('_', ' ')}.` : null); reload(); });
  return (
    <Page title="Interviews" subtitle="Client interviews with automatic WhatsApp, SMS and email reminders. Schedule new ones from a requirement's pipeline.">
      <Alert>{error ?? a.error ?? err}</Alert><Alert tone="good">{note}</Alert>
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
                <td style={{ maxWidth: 300 }}><OutcomeBadges i={i} />
                  {i.feedback && <div className="small muted clamp-2" title={i.feedback}>{i.feedback}</div>}
                  {i.status === 'completed' && i.outcome_by_name && <div className="small muted">by {i.outcome_by_name}{i.stage_set ? ` · moved to ${i.stage_set.replace('_', ' ')}` : ''}</div>}</td>
                <td className="n"><div className="row" style={{ justifyContent: 'flex-end', gap: 4, flexWrap: 'nowrap' }}>
                  {ACTIVE.includes(i.status) && <>
                    <Button small kind="primary" onClick={() => setDone(i)}>Done…</Button>
                    <Button small onClick={() => result(i, 'no_show')}>No-show</Button>
                    <Button small kind="danger" onClick={() => { if (confirm(`Cancel ${i.full_name}'s ${i.round} interview? Reminders stop.`)) result(i, 'cancelled'); }}>Cancel</Button></>}
                  {i.status === 'completed' && <Button small onClick={() => setDone(i)}>{i.outcome ? 'Edit outcome' : 'Record outcome'}</Button>}
                  <InterviewStatusMenu i={i} onDone={() => setDone(i)} onChanged={(r) => { setNote(r.stage_note ? `${i.full_name}: ${STATUS_LABEL[r.status]}; ${r.stage_note.replace('_', ' ')}.` : null); reload(); }} onError={(m) => setErr(m)} />
                </div></td>
              </tr>))}</tbody></table>
          </Card>))}</div>
      )}
      {done && <InterviewOutcomeModal i={done} onClose={() => setDone(null)} onSaved={(r) => { setDone(null); setNote(`${done.full_name}: interview marked done${r.outcome ? ` (${r.outcome === 'hold' ? 'on hold' : r.outcome})` : ''}${r.stage_note ? `; ${r.stage_note.replace('_', ' ')}` : ''}.`); reload(); }} />}
    </Page>
  );
}
