'use client';
import { useState } from 'react';
import { api, getUser } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, Page, Stat, Tabs, date, useAction, useApi } from '@/lib/ui';
import { useTable, QuickSearch, SortSelect } from '@/lib/table';
import { Avatar } from '@/components/Profile';
import { ProfileDrawer } from '@/components/ProfileDrawer';
import { DeleteProfiles } from '@/components/DeleteProfiles';
import { TaskButton } from '@/components/TaskButton';

const TABS = [{ id: 'junk', label: 'Junk' }, { id: 'suspect', label: 'Doubtful' }, { id: 'archived', label: 'Archived' }, { id: 'verified', label: 'Confirmed real' }];
const TYPE: Record<string, string> = { job_description: 'Job description', template: 'Resume template', cover_letter: 'Cover letter', company_document: 'Company document', invoice: 'Invoice', offer_letter: 'Offer / appointment letter', policy: 'Policy or agreement', timesheet: 'Timesheet', unreadable: 'Unreadable scan', other: 'Not a resume', resume: 'Resume' };

export default function QualityPage() {
  const [tab, setTab] = useState('junk');
  const { data, error, reload } = useApi(`/quality?filter=${tab}`, [tab]);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState<number | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [del, setDel] = useState<number[] | null>(null);
  const a = useAction();
  const s = data?.stats;
  const t = useTable<any>(data?.items, { text: (x) => [x.full_name, x.email, x.phone, x.current_org, x.current_designation, x.city, x.quality_type, x.quality_reasons, x.archived_reason],
    sorts: { name: (x) => x.full_name, type: (x) => x.quality_type, added: (x) => x.created_at, checked: (x) => x.quality_checked_at } });
  const items: any[] = t.rows;
  const ids = [...sel];
  const act = (path: string, body: any, msg: (r: any) => string) => a.run(async () => { const r = await api(path, { body }); setInfo(msg(r)); setSel(new Set()); reload(); });
  const toggle = (id: number) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const isAdmin = getUser()?.role === 'admin';
  return (
    <Page title="Real candidates vs junk" subtitle="Bulk imports pick up job descriptions, templates, cover letters, company documents and unreadable scans that become fake “people”. Every profile is checked by built-in rules that recognise each kind of document and recover the real name from the resume; AI is an optional second opinion."
      actions={<>
        <TaskButton task="quality_scan" label="Check all profiles (free)" args={{ force: false }} done={() => reload()} />
        {s?.ai_enabled && <TaskButton task="quality_ai" kind="ghost" label={`AI second opinion${s.ai_pending ? ` (${s.ai_pending})` : ''}`} confirmText="Ask AI about the doubtful profiles? This uses Anthropic credits." done={() => reload()} />}
        {s?.ai_enabled && <TaskButton task="quality_ai" label="AI review every profile" args={{ all: true }} kind="ghost" confirmText={`Ask AI to look at all ${s.live} profiles? This uses your Anthropic credit (roughly one request per 6 profiles).`} done={() => reload()} />}
        <TaskButton task="quality_archive_junk" kind="primary" label={`Archive all junk${s ? ` (${s.junk})` : ''}`} confirmText="Archive every profile judged junk? Archived profiles leave search, roles and duplicate checks, and can be restored from the Archived tab." done={() => reload()} />
      </>}>
      <Alert>{error ?? a.error}</Alert><Alert tone="good">{info}</Alert>
      {s && !s.ai_enabled && <Alert tone="info">The check is running on rules only. Add ANTHROPIC_API_KEY to the .env file and restart RAX so AI reads each doubtful profile and decides whether it is a real candidate.</Alert>}
      {s && <div className="grid g4" style={{ marginBottom: 14 }}>
        <Stat label="Profiles in the database" value={s.live.toLocaleString('en-IN')} hint={s.unchecked ? `${s.unchecked} not checked yet` : 'all checked'} />
        <Stat label="Real candidates" value={(s.real + s.verified).toLocaleString('en-IN')} hint={`${s.verified} confirmed by your team`} tone="good" />
        <Stat label="Junk / doubtful" value={`${s.junk} / ${s.suspect}`} hint={s.ai_enabled ? `${s.ai_pending} waiting for AI` : 'rules only'} tone={s.junk ? 'bad' : undefined} />
        <Stat label="Archived" value={s.archived} hint="Hidden; can be restored" />
      </div>}
      <QuickSearch t={t} placeholder="Search name, email, company, reason…"><SortSelect t={t} options={[['name', 'Name'], ['type', 'Kind of junk'], ['added', 'Newest first', 'desc'], ['checked', 'Last checked', 'desc']]} /></QuickSearch>
      <Tabs value={tab} onChange={(t) => { setTab(t); setSel(new Set()); }} tabs={TABS.map((t) => ({ ...t, label: <>{t.label}{s && <span className="muted"> {t.id === 'junk' ? s.junk : t.id === 'suspect' ? s.suspect : t.id === 'archived' ? s.archived : s.verified}</span>}</> }))} />
      <Card pad={false} title={items.length ? <label className="row small" style={{ gap: 6 }}><input type="checkbox" style={{ width: 'auto' }} checked={sel.size === items.length && items.length > 0} onChange={(e) => setSel(e.target.checked ? new Set(items.map((x) => x.id)) : new Set())} />{sel.size ? `${sel.size} selected` : 'Select all'}</label> : undefined}
        actions={sel.size > 0 && <>
          {tab !== 'archived' && <Button small kind="danger" onClick={() => act('/quality/archive', { ids, reason: 'junk' }, (r) => `Archived ${r.archived}${r.skipped_on_assignment ? ` (${r.skipped_on_assignment} on assignment were kept)` : ''}.`)}>Archive</Button>}
          {tab !== 'archived' && tab !== 'verified' && <Button small onClick={() => act('/quality/keep', { ids }, (r) => `${r.verified} confirmed as real candidates.`)}>They are real</Button>}
          {s?.ai_enabled && tab !== 'archived' && <Button small kind="ghost" onClick={() => act('/ai/quality', { ids }, (r) => `AI checked ${r.reviewed ?? r.checked ?? ids.length}: ${(r.results ?? []).filter((x: any) => x.quality === 'junk').length} junk, ${(r.results ?? []).filter((x: any) => x.quality !== 'junk').length} real or doubtful.`)}>Ask AI (credits)</Button>}
          {tab === 'archived' && <Button small onClick={() => act('/quality/restore', { ids }, (r) => `Restored ${r.restored}.`)}>Restore</Button>}
          {isAdmin && <Button small kind="danger" onClick={() => setDel(ids)}>Delete permanently</Button>}
        </>}>
        {!data ? <Loading /> : !items.length ? <Empty>{tab === 'junk' ? 'No junk found. Run “Check all profiles” after big imports.' : 'Nothing here.'}</Empty> : items.map((x, i) => (
          <div key={x.id} className="li-result" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" style={{ width: 'auto', marginTop: 18 }} checked={sel.has(x.id)} onChange={() => toggle(x.id)} />
            <Avatar name={x.full_name} size={44} />
            <div className="who">
              <div className="row" style={{ gap: 6 }}>
                <button className="nm" style={{ fontSize: 15 }} onClick={() => setShown(i)}>{x.full_name || '(no name)'}</button>
                {x.quality_type && x.quality_type !== 'resume' && <Badge tone="red">{TYPE[x.quality_type] ?? x.quality_type}</Badge>}
                {x.quality_source === 'ai' && <Badge tone="violet">AI</Badge>}
                {x.quality_score != null && tab !== 'verified' && <span className="small muted">junk score {x.quality_score}</span>}
              </div>
              <div className="mt">{x.files ?? 'no source file'} · added {date(x.created_at)}{x.email ? ` · ${x.email}` : ''}{x.phone ? ` · ${x.phone}` : ''}</div>
              {(x.quality_reasons ?? []).length > 0 && <div className="cur">{x.quality_reasons.join(' · ')}</div>}
              {x.archived_at && <div className="cur">Archived {date(x.archived_at)}{x.archived_reason ? ` · ${x.archived_reason}` : ''}</div>}
              {x.preview && <div className="snip clamp2">{x.preview}</div>}
            </div>
            <div className="li-act">
              {tab === 'archived' ? <Button small onClick={() => act('/quality/restore', { ids: [x.id] }, () => 'Restored.')}>Restore</Button> : <>
                <Button small kind="danger" onClick={() => act('/quality/archive', { ids: [x.id], reason: TYPE[x.quality_type] ?? 'junk' }, () => 'Archived.')}>Archive</Button>
                {tab !== 'verified' && <Button small onClick={() => act('/quality/keep', { ids: [x.id] }, () => 'Marked as a real candidate.')}>Real</Button>}</>}
            </div>
          </div>))}
      </Card>
      {del && <DeleteProfiles ids={del} onClose={() => setDel(null)} onDone={(r) => { setDel(null); setSel(new Set()); setInfo(`Deleted ${r.deleted}.${r.kept.length ? ` ${r.kept.length} kept (assignments or payouts).` : ''}`); reload(); }} />}
      {shown !== null && items[shown] && <ProfileDrawer id={items[shown].id} onClose={() => { setShown(null); reload(); }} position={`${shown + 1} of ${items.length}`}
        onPrev={shown > 0 ? () => setShown(shown - 1) : undefined} onNext={shown < items.length - 1 ? () => setShown(shown + 1) : undefined} />}
    </Page>
  );
}
