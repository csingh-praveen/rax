'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Button, ChipInput, Empty, Field, Loading, Modal, Page, useAction, useApi } from '@/lib/ui';
import { ProfileDrawer } from '@/components/ProfileDrawer';
import { ProfileCard } from '@/components/Profile';
import { TaskButton } from '@/components/TaskButton';

const PAGE = 24;

export default function RolesPage() {
  const tree = useApi('/roles/tree');
  const [role, setRole] = useState<string>('');
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [text, setText] = useState('');
  const [seniority, setSeniority] = useState('');
  const [city, setCity] = useState('');
  const [availability, setAvailability] = useState('');
  const [sort, setSort] = useState('recent');
  const [rows, setRows] = useState<any[] | null>(null);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<any>(null);
  const [addRole, setAddRole] = useState(false);
  const [shown, setShown] = useState<number | null>(null);
  const a = useAction();
  const seq = useRef(0);
  const [ready, setReady] = useState(false);

  useEffect(() => { setReady(true); const r = new URLSearchParams(location.search).get('role'); if (r) setRole(r); }, []);
  // open the category of the selected role
  useEffect(() => {
    if (!role || !tree.data) return;
    const c = tree.data.categories.find((x: any) => x.roles.some((r: any) => r.name === role));
    if (c) setOpen((o) => ({ ...o, [c.category]: true }));
  }, [role, tree.data]);

  const body = (offset: number) => ({ role: role || undefined, text: text || undefined, seniorities: seniority ? [seniority] : undefined, cities: city ? [city] : undefined,
    availability: availability ? [availability] : undefined, sort, limit: PAGE, offset });
  const load = (more = false) => a.run(async () => {
    const mine = ++seq.current;
    const r = await api('/roles/people', { body: body(more ? rows?.length ?? 0 : 0) });
    if (mine !== seq.current) return; // a newer request superseded this one
    setRows(more ? [...(rows ?? []), ...r.results] : r.results); setTotal(r.total); if (!more) setFacets(r.facets);
  });
  useEffect(() => { if (!ready) return; const t = setTimeout(() => load(), text ? 300 : 0); return () => clearTimeout(t); }, [ready, role, text, seniority, city, availability, sort]); // eslint-disable-line

  const cats = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (tree.data?.categories ?? []).map((c: any) => ({ ...c, roles: c.roles.filter((r: any) => !f || r.name.toLowerCase().includes(f) || c.category.toLowerCase().includes(f)) }))
      .filter((c: any) => c.roles.length);
  }, [tree.data, filter]);
  const facet = (k: string) => (facets?.[k] ?? []).filter((x: any) => x.value);

  return (
    <Page title="Browse by role" subtitle="Every profile is placed under the technical roles it fits, from job titles and hands-on skills. Pick a role to see its people."
      actions={<>
        <TaskButton task="roles_reclassify" label="Re-run placement" done={() => tree.reload()} />
        <TaskButton task="roles_place_rules" label={`Place unplaced (${tree.data?.unplaced ?? 0}, free)`} done={() => tree.reload()} />
        {tree.data?.ai_enabled && <TaskButton task="roles_ai" kind="ghost" label="AI placement (credits)" confirmText="Ask AI to place the people the rules could not? This uses Anthropic credits." done={() => tree.reload()} />}
        <Button onClick={() => setAddRole(true)}>Add a role</Button>
      </>}>
      <Alert>{a.error ?? tree.error}</Alert>
      <div className="nav-layout">
        <div className="card nav-side" style={{ padding: 10 }}>
          <input placeholder="Find a role, e.g. data engineer" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ marginBottom: 8 }} />
          {!tree.data ? <Loading /> : <div className="nav-tree">
            <div className={`role ${role === '' ? 'on' : ''}`} style={{ paddingLeft: 10 }} onClick={() => setRole('')}><span>All profiles</span></div>
            {cats.map((c: any) => (
              <div key={c.category}>
                <div className="cat" onClick={() => setOpen({ ...open, [c.category]: !(open[c.category] ?? !!filter) })}>
                  <span>{(open[c.category] ?? !!filter) ? '▾' : '▸'} {c.category}</span><span className="n">{c.total}</span></div>
                {(open[c.category] ?? !!filter) && c.roles.map((r: any) => (
                  <div key={r.name} className={`role ${role === r.name ? 'on' : ''} ${r.count ? '' : 'empty'}`} onClick={() => setRole(r.name)}>
                    <span>{r.name}{r.custom && <span className="small muted"> · custom</span>}</span><span className="n">{r.count}</span></div>))}
              </div>))}
            <div className={`role ${role === '__unplaced' ? 'on' : ''}`} style={{ paddingLeft: 10, marginTop: 6 }} onClick={() => setRole('__unplaced')}>
              <span>Not placed yet</span><span className="n">{tree.data.unplaced}</span></div>
          </div>}
        </div>
        <div>
          <div className="card" style={{ padding: '12px 14px', marginBottom: 12 }}>
            <div className="spread" style={{ marginBottom: 10 }}>
              <h2 style={{ fontSize: 18 }}>{role === '__unplaced' ? 'Not placed yet' : role || 'All profiles'} <span className="muted" style={{ fontWeight: 400, fontSize: 14 }}>· {total.toLocaleString('en-IN')} {total === 1 ? 'person' : 'people'}</span></h2>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <input placeholder="Search name, skill or company within this role" value={text} onChange={(e) => setText(e.target.value)} style={{ flex: '2 1 260px' }} />
              <select value={seniority} onChange={(e) => setSeniority(e.target.value)} style={{ flex: '1 1 130px' }}><option value="">Any seniority</option>{facet('seniority').map((f: any) => <option key={f.value} value={f.value}>{f.value} ({f.n})</option>)}</select>
              <select value={city} onChange={(e) => setCity(e.target.value)} style={{ flex: '1 1 130px' }}><option value="">Any city</option>{facet('city').map((f: any) => <option key={f.value} value={f.value}>{f.value} ({f.n})</option>)}</select>
              <select value={availability} onChange={(e) => setAvailability(e.target.value)} style={{ flex: '1 1 140px' }}><option value="">Any availability</option>{facet('availability').map((f: any) => <option key={f.value} value={f.value}>{f.value.replace(/_/g, ' ')} ({f.n})</option>)}</select>
              <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ flex: '1 1 140px' }}><option value="recent">Newest resume</option><option value="experience">Most experience</option><option value="name">Name</option></select>
            </div>
          </div>
          {!rows ? <Loading /> : !rows.length ? <Empty>{role === '__unplaced' ? 'Everyone is placed under a role.' : 'Nobody here yet. Import resumes or add skills to profiles.'}</Empty> : <>
            <div className="pcard-grid">{rows.map((p, i) => <ProfileCard key={p.id} p={p} onOpen={() => setShown(i)} />)}</div>
            {rows.length < total && <div style={{ textAlign: 'center', marginTop: 14 }}><Button busy={a.busy} onClick={() => load(true)}>Show more ({total - rows.length} left)</Button></div>}
          </>}
        </div>
      </div>
      {shown !== null && rows?.[shown] && <ProfileDrawer id={rows[shown].id} onDeleted={() => load()} onClose={() => setShown(null)} position={`${shown + 1} of ${total}`}
        onPrev={shown > 0 ? () => setShown(shown - 1) : undefined} onNext={shown < rows.length - 1 ? () => setShown(shown + 1) : undefined} />}
      {addRole && <CustomRoles categories={(tree.data?.categories ?? []).map((c: any) => c.category)} onClose={() => setAddRole(false)} onSaved={() => { setAddRole(false); setTimeout(() => tree.reload(), 1500); }} />}
    </Page>
  );
}

function CustomRoles({ categories, onClose, onSaved }: { categories: string[]; onClose: () => void; onSaved: () => void }) {
  const defs = useApi('/roles/definitions');
  const [list, setList] = useState<any[] | null>(null);
  const a = useAction();
  useEffect(() => { if (defs.data && !list) setList(defs.data.custom.length ? defs.data.custom : [blank()]); }, [defs.data]); // eslint-disable-line
  const blank = () => ({ name: '', category: 'Custom', title_keywords: [], skills: [[], []] });
  const upd = (i: number, k: string, v: any) => setList((l) => l!.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <Modal title="Your own roles" onClose={onClose} wide>
      <Alert>{a.error}</Alert>
      <p className="small muted">Add roles your clients ask for that aren&apos;t in the built-in list. A profile is placed under a role when its title contains one of the title words, or when it has a skill from every skill group (group 1 is the core skill).</p>
      {!list ? <Loading /> : list.map((r, i) => (
        <div key={i} className="card" style={{ padding: 12, marginBottom: 10 }}>
          <div className="form">
            <Field label="Role name"><input value={r.name} onChange={(e) => upd(i, 'name', e.target.value)} placeholder="e.g. Guidewire Developer" /></Field>
            <Field label="Category"><input list="role-cats" value={r.category} onChange={(e) => upd(i, 'category', e.target.value)} /></Field>
            <Field label="Title words" span={2}><ChipInput value={r.title_keywords} onChange={(v) => upd(i, 'title_keywords', v)} placeholder="guidewire, policycenter" /></Field>
            {[0, 1].map((g) => <Field key={g} label={`Skill group ${g + 1}${g ? ' (optional)' : ' (core)'}`}><ChipInput value={r.skills[g] ?? []} onChange={(v) => { const s = [...(r.skills ?? [])]; s[g] = v; upd(i, 'skills', s); }} placeholder="Type a skill, press Enter" /></Field>)}
          </div>
          <Button small kind="ghost" onClick={() => setList(list.filter((_, j) => j !== i))}>Remove</Button>
        </div>))}
      <datalist id="role-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="modal-foot"><Button onClick={() => setList([...(list ?? []), blank()])}>Add another</Button><span style={{ flex: 1 }} /><Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { await api('/roles/custom', { method: 'PUT', body: { roles: list } }); onSaved(); })}>Save and re-place profiles</Button></div>
    </Modal>
  );
}
