'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Loading, Page, Stat, Tabs, date, useAction, useApi } from '@/lib/ui';
import { Avatar, LinkedInLink } from '@/components/Profile';
import { ProfileDrawer } from '@/components/ProfileDrawer';
import { TaskButton } from '@/components/TaskButton';

const slug = (u: string) => u.replace(/^https?:\/\/(www\.)?/, '');
const COST = 0.015; // US$ per web-search lookup, roughly

export default function LinkedInPage() {
  const [tab, setTab] = useState('missing');
  const [imp, setImp] = useState('');
  const [ready, setReady] = useState(false);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [find, setFind] = useState('');   // what the list is filtered by (typed text, after a short pause)
  const [sort, setSort] = useState('smart');
  useEffect(() => { const sp = new URLSearchParams(location.search); setImp(sp.get('import') ?? ''); if (sp.get('filter')) setTab(sp.get('filter')!); if (sp.get('q')) { setSearch(sp.get('q')!); setFind(sp.get('q')!); } if (sp.get('sort')) setSort(sp.get('sort')!); setReady(true); }, []);
  useEffect(() => { const t = setTimeout(() => { setFind(search.trim()); setOffset(0); }, 300); return () => clearTimeout(t); }, [search]);
  const { data, error, reload } = useApi(ready ? `/linkedin?filter=${tab}&offset=${offset}&sort=${sort}${find ? `&q=${encodeURIComponent(find)}` : ''}${imp ? `&import=${imp}` : ''}` : null, [tab, imp, ready, offset, find, sort]);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState<number | null>(null);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const a = useAction();
  const s = data?.summary;
  const items: any[] = data?.items ?? [];
  const total = Number(items[0]?.total ?? 0);
  const ai = !!s?.enabled;
  const save = (id: number, body: any, msg: string) => a.run(async () => { await api(`/persons/${id}/linkedin`, { body }); setInfo(msg); setTyped((t) => ({ ...t, [id]: '' })); setEditing(null); reload(); });
  const toggle = (id: number) => setSel((x) => { const n = new Set(x); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const lookupable = items.filter((x) => !x.linkedin_url);
  const t = data?.task;
  const TABS = [
    { id: 'all', label: <>All {s && <span className="muted">{s.people}</span>}</> },
    { id: 'missing', label: <>No LinkedIn {s && <span className="muted">{s.without_linkedin}</span>}</> },
    { id: 'has', label: <>Have LinkedIn {s && <span className="muted">{s.with_linkedin}</span>}</> },
    { id: 'suggested', label: <>Possible match to confirm {s && <span className="muted">{s.suggested}</span>}</> },
    { id: 'not_found', label: <>Searched, not found {s && <span className="muted">{s.not_found}</span>}</> },
  ];
  return (
    <Page title="LinkedIn profiles" subtitle="Links come from the resumes themselves (text and clickable links in the files) at no cost. For people without one, add the link yourself or ask AI to look it up on linkedin.com; lookups only run when you ask."
      actions={<>
        <TaskButton task="linkedin_scan_files" label="Scan resumes for links (free)" done={() => reload()} />
      </>}>
      <Alert>{error ?? a.error}</Alert><Alert tone="good">{info}</Alert>
      {t?.status === 'done' && t.result?.stopped && <Alert tone="warn">The last lookup stopped early: {t.result.stopped}</Alert>}
      {t?.status === 'running' && t.progress && <Alert tone="info">Looking up: {t.progress.done} of {t.progress.total} · {t.progress.found ?? 0} found · {t.progress.suggested ?? 0} to confirm · {t.progress.not_found ?? 0} not found.</Alert>}
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="small">Show</span>
        <select style={{ width: 360 }} value={imp} onChange={(e) => { setImp(e.target.value); setSel(new Set()); setOffset(0); history.replaceState(null, '', e.target.value ? `?import=${e.target.value}` : location.pathname); }}>
          <option value="">All candidates</option>
          {(data?.imports ?? []).map((j: any) => <option key={j.id} value={j.id}>Import #{j.id}{j.folder_ref ? ` · ${j.folder_ref}` : ''} · {date(j.created_at)}</option>)}
        </select>
      </div>
      {s && <div className="grid g4" style={{ marginBottom: 14 }}>
        <Stat label={imp ? 'People in this import' : 'Candidates'} value={s.people.toLocaleString('en-IN')} />
        <Stat label="Have a LinkedIn link" value={s.with_linkedin.toLocaleString('en-IN')} hint={`${s.from_resume} from resumes · ${s.confirmed} added or confirmed · ${s.found} found by lookup`} tone="good" />
        <Stat label="No LinkedIn link" value={s.without_linkedin.toLocaleString('en-IN')} hint={`${s.not_checked} not looked up · ${s.not_found} not found`} tone={s.without_linkedin ? 'warn' : undefined} />
        <Stat label="Possible matches to confirm" value={s.suggested} />
      </div>}
      <Tabs value={tab} onChange={(x) => { setTab(x); setSel(new Set()); setOffset(0); }} tabs={TABS} />
      <div className="row" style={{ margin: '10px 0', gap: 10, flexWrap: 'wrap' }}>
        <input type="search" style={{ flex: '1 1 320px', maxWidth: 520 }} placeholder="Search by name, email, phone, company, title, city, role or LinkedIn link" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="row small" style={{ gap: 6 }}>Sort
          <select style={{ width: 230 }} value={sort} onChange={(e) => { setSort(e.target.value); setOffset(0); }}>
            <option value="smart">Matches to confirm first</option>
            <option value="name">Name, A to Z</option><option value="name_desc">Name, Z to A</option>
            <option value="newest">Newest imports first</option><option value="oldest">Oldest imports first</option>
            <option value="updated">Recently updated</option><option value="checked">Recently looked up</option>
            <option value="confidence">Look-up confidence, highest first</option>
            <option value="company">Company</option><option value="city">City</option><option value="experience">Most experienced first</option>
          </select></label>
        {find && <span className="small muted">{total.toLocaleString('en-IN')} match{total === 1 ? '' : 'es'} for “{find}” <button className="linklike" onClick={() => setSearch('')}>clear</button></span>}
      </div>
      <Card pad={false}
        title={tab !== 'has' && lookupable.length > 0 ? <label className="row small" style={{ gap: 6 }}><input type="checkbox" style={{ width: 'auto' }} checked={sel.size > 0 && sel.size === lookupable.length} onChange={(e) => setSel(e.target.checked ? new Set(lookupable.map((x) => x.id)) : new Set())} />{sel.size ? `${sel.size} selected` : 'Select all on this page'}</label> : undefined}
        actions={tab !== 'has' && <>
          {ai ? <>
            {sel.size > 0 && <TaskButton task="linkedin_find" kind="primary" label={`Look up selected (${sel.size})`} args={{ ids: [...sel] }} confirmText={`Look up LinkedIn for ${sel.size} people? About US$${Math.max(0.01, sel.size * COST).toFixed(2)} of Anthropic credit.`} done={() => { setSel(new Set()); reload(); }} />}
            {tab === 'missing' && s?.not_checked > 0 && <TaskButton task="linkedin_find" label={`Look up all ${s.not_checked} not yet searched${imp ? ' in this import' : ''}`} args={imp ? { importJobId: Number(imp) } : {}} confirmText={`Look up LinkedIn for ${s.not_checked} people? About US$${Math.max(1, Math.round(s.not_checked * COST))} of Anthropic credit. People who already have a link are skipped.`} done={() => reload()} />}
          </> : <span className="small muted">Lookups need the Anthropic key in .env</span>}
        </>}>
        {!data ? <Loading /> : !items.length ? <Empty>{tab === 'missing' ? 'Everyone here has a LinkedIn link.' : 'Nobody here.'}</Empty> : items.map((x, i) => (
          <div key={x.id} className="li-result">
            {tab !== 'has' && !x.linkedin_url ? <input type="checkbox" style={{ width: 'auto', marginTop: 16 }} checked={sel.has(x.id)} onChange={() => toggle(x.id)} /> : <span style={{ width: 13 }} />}
            <Avatar name={x.full_name} size={44} />
            <div className="who">
              <button className="nm" style={{ fontSize: 15 }} onClick={() => setShown(i)}>{x.full_name}</button>
              <div className="mt">{[x.current_designation, x.current_org, x.city].filter(Boolean).join(' · ') || x.email || '—'}</div>
              {x.linkedin_url && <div className="cur"><LinkedInLink url={x.linkedin_url} /> <a href={x.linkedin_url} target="_blank" rel="noreferrer">{slug(x.linkedin_url)}</a>{' '}
                <Badge tone={x.linkedin_status === 'from_resume' ? 'green' : x.linkedin_status === 'found' ? 'blue' : 'gray'}>{x.linkedin_status === 'from_resume' ? 'in resume' : x.linkedin_status === 'found' ? 'found by lookup' : 'added / confirmed'}</Badge></div>}
              {x.linkedin_url && (editing === x.id
                ? <div className="row" style={{ marginTop: 6, gap: 6 }}>
                    <input style={{ maxWidth: 380 }} autoFocus value={typed[x.id] ?? x.linkedin_url} onChange={(e) => setTyped({ ...typed, [x.id]: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter') save(x.id, { url: typed[x.id] ?? x.linkedin_url }, `Updated LinkedIn for ${x.full_name}.`); if (e.key === 'Escape') setEditing(null); }} />
                    <Button small onClick={() => save(x.id, { url: typed[x.id] ?? x.linkedin_url }, `Updated LinkedIn for ${x.full_name}.`)}>Save</Button>
                    <Button small kind="ghost" onClick={() => setEditing(null)}>Cancel</Button></div>
                : <div className="small" style={{ marginTop: 4 }}><button className="linklike" onClick={() => { setEditing(x.id); setTyped({ ...typed, [x.id]: x.linkedin_url }); }}>Change link</button> · <button className="linklike" onClick={() => confirm(`Remove the LinkedIn link from ${x.full_name}?`) && save(x.id, { remove: true }, `Removed the LinkedIn link from ${x.full_name}.`)}>Remove</button> · <a href={`/talent/${x.id}/edit`}>Edit profile</a></div>)}
              {!x.linkedin_url && x.linkedin_status && <div className="cur small">{x.linkedin_status === 'suggested' ? 'Possible match' : x.linkedin_status === 'rejected' ? 'Marked: no match' : 'Searched, no confident match'}{x.linkedin_checked_at ? ` · ${date(x.linkedin_checked_at)}` : ''}{x.linkedin_evidence ? ` · ${x.linkedin_evidence}` : ''}</div>}
              {!x.linkedin_url && (x.linkedin_candidates ?? []).length > 0 && <div className="snip">
                {x.linkedin_candidates.map((c: any) => (
                  <div key={c.url} className="spread" style={{ padding: '3px 0' }}>
                    <span>{c.picked && <b>Best match: </b>}<a href={c.url} target="_blank" rel="noreferrer">{c.title ?? slug(c.url)}</a> <span className="muted">{slug(c.url)}</span></span>
                    <Button small onClick={() => save(x.id, { url: c.url }, `Saved LinkedIn for ${x.full_name}.`)}>This is them</Button>
                  </div>))}
              </div>}
              {!x.linkedin_url && <div className="row" style={{ marginTop: 8, gap: 6 }}>
                <input style={{ maxWidth: 380 }} placeholder="Paste their linkedin.com/in/… link" value={typed[x.id] ?? ''} onChange={(e) => setTyped({ ...typed, [x.id]: e.target.value })}
                  onKeyDown={(e) => e.key === 'Enter' && typed[x.id] && save(x.id, { url: typed[x.id] }, `Saved LinkedIn for ${x.full_name}.`)} />
                <Button small disabled={!typed[x.id]} onClick={() => save(x.id, { url: typed[x.id] }, `Saved LinkedIn for ${x.full_name}.`)}>Save</Button>
                <a className="btn small ghost" target="_blank" rel="noreferrer" href={liSearch(x)}>Search on LinkedIn (free)</a>
                <a className="btn small ghost" target="_blank" rel="noreferrer" href={googleSearch(x)}>Google</a>
              </div>}
            </div>
            <div className="li-act">
              {!x.linkedin_url && ai && <Button small kind="ghost" onClick={() => a.run(async () => { const r = await api(`/persons/${x.id}/linkedin/find`, { body: {} }); setInfo(`${x.full_name}: ${r.status === 'from_resume' ? 'link found in their resume (no lookup needed)' : r.status === 'found' ? 'LinkedIn found and saved' : r.status === 'suggested' ? 'possible match, please confirm' : 'no confident match'}`); reload(); })}>AI look-up (credits)</Button>}
              {!x.linkedin_url && x.linkedin_status === 'suggested' && <Button small kind="ghost" onClick={() => save(x.id, { reject: true }, `Marked: no LinkedIn match for ${x.full_name}.`)}>None of these</Button>}
              {x.linkedin_url && x.linkedin_status === 'found' && <Button small kind="ghost" onClick={() => save(x.id, { reject: true }, `Removed the looked-up link for ${x.full_name}.`)}>Wrong person</Button>}
              {x.linkedin_url && <Button small kind="ghost" onClick={() => { const u = prompt('Correct LinkedIn link (linkedin.com/in/…)', x.linkedin_url); if (u) save(x.id, { url: u }, 'Link updated.'); }}>Edit</Button>}
            </div>
          </div>))}
        {total > items.length && <div className="row" style={{ padding: '10px 18px' }}>
          <span className="small muted">Showing {offset + 1}–{offset + items.length} of {total}</span>
          <Button small disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - 200)); setSel(new Set()); }}>Previous 200</Button>
          <Button small disabled={offset + items.length >= total} onClick={() => { setOffset(offset + 200); setSel(new Set()); }}>Next 200</Button></div>}
      </Card>
      {shown !== null && items[shown] && <ProfileDrawer id={items[shown].id} onClose={() => { setShown(null); reload(); }} position={`${shown + 1} of ${items.length}`}
        onPrev={shown > 0 ? () => setShown(shown - 1) : undefined} onNext={shown < items.length - 1 ? () => setShown(shown + 1) : undefined} />}
    </Page>
  );
}

/** Free alternative to the AI look-up: open LinkedIn's own people search (or Google) with the name and current company filled in. */
const liSearch = (x: any) => `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent([x.full_name, x.current_org].filter(Boolean).join(' '))}&origin=GLOBAL_SEARCH_HEADER`;
const googleSearch = (x: any) => `https://www.google.com/search?q=${encodeURIComponent(`site:linkedin.com/in "${x.full_name}" ${[x.current_org, x.city].filter(Boolean).map((v: string) => `"${v}"`).join(' ')}`)}`;
