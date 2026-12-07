'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, Page, Stat, Tabs, useAction, useApi } from '@/lib/ui';
import { Avatar } from '@/components/Profile';
import { ProfileDrawer } from '@/components/ProfileDrawer';
import { TaskButton } from '@/components/TaskButton';

const TABS = [{ id: 'suggested', label: 'Needs your confirmation' }, { id: 'found', label: 'Found by search' }, { id: 'not_found', label: 'Not found' }, { id: 'confirmed', label: 'From resume / confirmed' }];
const slug = (u: string) => u.replace(/^https?:\/\/(www\.)?/, '');

export default function LinkedInPage() {
  const [tab, setTab] = useState('suggested');
  const { data, error, reload } = useApi(`/linkedin?filter=${tab}`, [tab]);
  const [shown, setShown] = useState<number | null>(null);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const s = data?.summary;
  const items: any[] = data?.items ?? [];
  const decide = (id: number, body: any, msg: string) => a.run(async () => { await api(`/persons/${id}/linkedin`, { body }); setInfo(msg); reload(); });
  const t = data?.task;
  return (
    <Page title="LinkedIn matching" subtitle="Each candidate's public LinkedIn profile link: taken from the resume when it is there, otherwise found by AI web search on linkedin.com using name, employers, title and city. Only the link and the search result title are used; LinkedIn pages are never opened or copied."
      actions={s?.enabled && <>
        <TaskButton task="linkedin_find" kind="primary" label={`Find for everyone not checked (${s.not_checked})`} confirmText={`Search LinkedIn for ${s.not_checked} candidate(s)? Each lookup costs roughly US$0.01–0.02 of Anthropic credit (about US$${Math.max(1, Math.round(s.not_checked * 0.015))} in total). It runs in the background and stops by itself if credit runs out.`} done={() => reload()} />
        <TaskButton task="linkedin_find" label="Try the not-found again" args={{ retryNotFound: true }} confirmText="Search again for everyone marked not found?" done={() => reload()} />
      </>}>
      <Alert>{error ?? a.error}</Alert><Alert tone="good">{info}</Alert>
      {s && !s.enabled && <Alert tone="info">Finding LinkedIn profiles needs AI: add ANTHROPIC_API_KEY to the .env file and restart RAX. Links already in resumes are picked up without it.</Alert>}
      {t?.status === 'done' && t.result?.stopped && <Alert tone="warn">The last pass stopped early: {t.result.stopped}</Alert>}
      {t?.status === 'running' && t.progress && <Alert tone="info">Searching LinkedIn: {t.progress.done} of {t.progress.total} done · {t.progress.found ?? 0} found · {t.progress.suggested ?? 0} to confirm · {t.progress.not_found ?? 0} not found. You can keep working.</Alert>}
      {s && <div className="grid g4" style={{ marginBottom: 14 }}>
        <Stat label="Candidates with a LinkedIn link" value={`${s.with_linkedin} / ${s.people}`} hint={`${s.from_resume} from resumes · ${s.found} found · ${s.confirmed} confirmed`} tone="good" />
        <Stat label="Need your confirmation" value={s.suggested} hint="Likely match, not certain" tone={s.suggested ? 'warn' : undefined} />
        <Stat label="Not found" value={s.not_found + s.errors} hint="No confident match on LinkedIn" />
        <Stat label="Not checked yet" value={s.not_checked} hint={s.enabled ? 'Checked automatically after each import' : 'Needs the AI key'} />
      </div>}
      <Tabs value={tab} onChange={setTab} tabs={TABS} />
      <Card pad={false}>
        {!data ? <Loading /> : !items.length ? <Empty>{tab === 'suggested' ? 'Nothing waiting for confirmation.' : 'Nothing here yet.'}</Empty> : items.map((x, i) => (
          <div key={x.id} className="li-result">
            <Avatar name={x.full_name} size={44} />
            <div className="who">
              <button className="nm" style={{ fontSize: 15 }} onClick={() => setShown(i)}>{x.full_name}</button>
              <div className="mt">{[x.current_designation, x.current_org, x.city].filter(Boolean).join(' · ') || '—'}</div>
              {x.linkedin_url && <div className="cur"><a href={x.linkedin_url} target="_blank" rel="noreferrer">{slug(x.linkedin_url)}</a> <Badge tone={x.linkedin_status === 'found' ? 'blue' : 'green'}>{x.linkedin_status.replace('_', ' ')}</Badge></div>}
              {x.linkedin_evidence && <div className="cur small">{x.linkedin_confidence ? `${Math.round(x.linkedin_confidence * 100)}% · ` : ''}{x.linkedin_evidence}</div>}
              {(x.linkedin_candidates ?? []).length > 0 && tab !== 'confirmed' && <div className="snip">
                {x.linkedin_candidates.map((c: any) => (
                  <div key={c.url} className="spread" style={{ padding: '3px 0' }}>
                    <span>{c.picked && <b>Best match: </b>}<a href={c.url} target="_blank" rel="noreferrer">{c.title ?? slug(c.url)}</a> <span className="muted">{slug(c.url)}</span></span>
                    {c.url !== x.linkedin_url && <Button small onClick={() => decide(x.id, { url: c.url }, `Saved LinkedIn for ${x.full_name}.`)}>This is them</Button>}
                  </div>))}
              </div>}
              {tab !== 'confirmed' && <div className="row" style={{ marginTop: 8, gap: 6 }}>
                <input style={{ maxWidth: 360 }} placeholder="Or paste their linkedin.com/in/… link" value={typed[x.id] ?? ''} onChange={(e) => setTyped({ ...typed, [x.id]: e.target.value })} />
                <Button small disabled={!typed[x.id]} onClick={() => decide(x.id, { url: typed[x.id] }, `Saved LinkedIn for ${x.full_name}.`)}>Save link</Button>
              </div>}
            </div>
            <div className="li-act">
              {x.linkedin_status === 'found' && <Button small onClick={() => decide(x.id, { url: x.linkedin_url }, 'Confirmed.')}>Confirm</Button>}
              {tab !== 'confirmed' && <Button small kind="ghost" onClick={() => decide(x.id, { reject: true }, `Marked: no LinkedIn match for ${x.full_name}.`)}>{x.linkedin_status === 'found' ? 'Wrong person' : 'None of these'}</Button>}
              {data?.summary?.enabled && <Button small kind="ghost" onClick={() => a.run(async () => { const r = await api(`/persons/${x.id}/linkedin/find`, { body: {} }); setInfo(`${x.full_name}: ${r.status.replace('_', ' ')}`); reload(); })}>Search again</Button>}
            </div>
          </div>))}
      </Card>
      <p className="small muted">Links are matched on name plus at least one more fact (employer, title, location or education). A link found by search is used to spot duplicates only when the match is confident or you confirmed it. <Link href="/duplicates">Duplicates</Link></p>
      {shown !== null && items[shown] && <ProfileDrawer id={items[shown].id} onClose={() => { setShown(null); reload(); }} position={`${shown + 1} of ${items.length}`}
        onPrev={shown > 0 ? () => setShown(shown - 1) : undefined} onNext={shown < items.length - 1 ? () => setShown(shown + 1) : undefined} />}
    </Page>
  );
}
