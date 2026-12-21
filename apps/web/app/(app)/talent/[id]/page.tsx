'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import { KycDocuments } from '@/components/KycDocuments';
import { OfferLetterModal, OfferDownloads } from '@/components/OfferLetterModal';
import { useRouter } from 'next/navigation';
import { api, fileUrl, getUser, downloadUrl, originalResume } from '@/lib/api';
import { Alert, Badge, Button, Card, Empty, Field, Loading, Modal, Page, Tabs, date, dateTime, rate, useAction, useApi, useForm } from '@/lib/ui';
import { PersonReview } from '@/components/PersonReview';
import { LinkedInProfile } from '@/components/LinkedInProfile';
import { DeleteProfiles } from '@/components/DeleteProfiles';

export default function PersonDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, error, reload } = useApi(`/persons/${id}`);
  const msgs = useApi<any[]>(`/messages?person_id=${id}`);
  const reqs = useApi<any[]>('/requirements');
  const [tab, setTab] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab')) || 'profile');
  const [review, setReview] = useState(false);
  const [bank, setBank] = useState(false);
  const [del, setDel] = useState(false);
  const a = useAction();
  const user = getUser();
  if (error) return <Page title="Profile"><Alert>{error}</Alert></Page>;
  if (!data) return <Page title="Profile"><Loading /></Page>;
  const p = data.person;
  const original = originalResume(data.documents, user?.role);
  const download = (d: any) => downloadUrl(d.id);
  const set = (body: any) => a.run(async () => { await api(`/persons/${id}`, { method: 'PATCH', body }); reload(); });
  return (
    <Page title={p.full_name}
      actions={<>
        <select style={{ width: 150 }} value={p.status} onChange={(e) => set({ status: e.target.value })}>{['candidate', 'active', 'bench', 'alumni', 'do_not_engage'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select>
        <select style={{ width: 230 }} value="" onChange={(e) => e.target.value && a.run(async () => { await api('/submissions', { body: { requirement_id: Number(e.target.value), person_id: Number(id) } }); router.push(`/requirements/${e.target.value}`); })}>
          <option value="">Add to requirement…</option>{(reqs.data ?? []).filter((r) => !['filled', 'cancelled'].includes(r.status)).map((r) => <option key={r.id} value={r.id}>{r.client}: {r.title}</option>)}</select>
        {original && <a className="btn" href={download(original)} download={original.filename} title={`Download ${original.filename} exactly as it was uploaded`}>Download resume</a>}
        {p.needs_review && <Button onClick={() => setReview(true)}>Review & approve</Button>}
        {user?.role !== 'finance' && <Button kind="primary" onClick={() => router.push(`/talent/${id}/edit`)}>Edit profile</Button>}
        {user?.role === 'admin' && <Button kind="danger" onClick={() => setDel(true)}>Delete</Button>}</>}>
      {del && <DeleteProfiles ids={[Number(id)]} onClose={() => setDel(false)} onDone={(r) => { setDel(false); if (r.deleted) router.push('/talent'); }} />}
      <Alert>{a.error}</Alert>
      {p.needs_review && <Alert tone="warn">This profile was created automatically and needs a quick check. {data.documents.find((d: any) => d.error)?.error}</Alert>}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'profile', label: 'Profile' }, { id: 'docs', label: `Documents (${data.documents.length})` }, { id: 'work', label: `Submissions & assignments` },
        ...(['admin', 'hr_ops', 'account_manager', 'finance'].includes(user?.role ?? '') ? [{ id: 'kyc', label: 'ID & certificates' }] : []), { id: 'msgs', label: 'Messages' }]} />
      {tab === 'profile' && <LinkedInProfile data={data} onChanged={reload} canEdit={user?.role !== 'finance'}
        finance={['admin', 'finance', 'hr_ops'].includes(user?.role ?? '') && <div style={{ marginTop: 12 }}>
          <b className="small">Bank details</b><div className="small">{data.bank ? `${data.bank.account_name} · ${data.bank.account} · ${data.bank.ifsc}` : 'Not added'}</div>
          <Button small onClick={() => setBank(true)}>{data.bank ? 'Update' : 'Add'} bank details</Button></div>} />}
      {tab === 'docs' && (
        <div className="grid g2">
          <Card title="Source documents" pad={false}>
            {data.documents.length ? <table className="t"><tbody>{data.documents.map((d: any) => (
              <tr key={d.id}><td><a href={fileUrl(`/documents/${d.id}/file`)} target="_blank" rel="noreferrer">{d.filename}</a>{d.variant && <> <Badge tone={d.variant === 'original' ? 'green' : 'violet'}>{d.variant === 'original' ? 'original resume' : `repurposed for ${d.role_name}`}</Badge></>}<div className="small muted">{d.source}{d.source_path ? ` · ${d.source_path}` : ''} · {date(d.created_at)}</div></td>
                <td><Badge tone={d.sensitive ? 'red' : 'blue'}>{d.doc_class ?? 'unclassified'}</Badge></td><td><Badge>{d.status}</Badge></td>
                <td style={{ textAlign: 'right' }}>{d.has_file && <a href={download(d)} download={d.filename}>Download</a>}</td></tr>))}</tbody></table> : <Empty>No documents</Empty>}
          </Card>
          <Card title="Generated resumes" pad={false}>
            {data.resumes.length ? <table className="t"><tbody>{data.resumes.map((r: any) => (
              <tr key={r.id}><td><a href={fileUrl(`/resumes/${r.id}/file`)}>Version {r.id}</a><div className="small muted">{r.template} · {dateTime(r.created_at)}</div></td><td>{r.approved_at ? <Badge tone="green">approved</Badge> : <Badge>draft</Badge>}</td></tr>))}</tbody></table>
              : <Empty>Generate a JD-aligned resume from a requirement&apos;s pipeline</Empty>}
          </Card>
        </div>
      )}
      {tab === 'work' && (
        <div className="grid g2">
          <Card title="Submissions" pad={false}>{data.submissions.length ? <table className="t"><tbody>{data.submissions.map((s: any) => (
            <tr key={s.id}><td><Link href={`/requirements/${s.requirement_id}`}>{s.title}</Link><div className="small muted">{s.client}</div></td><td><span className={`score ${s.match_score >= 75 ? 'hi' : 'mid'}`}>{s.match_score}</span></td><td><Badge>{s.stage}</Badge></td></tr>))}</tbody></table> : <Empty>Not submitted anywhere</Empty>}</Card>
          <ContractsAndOffers placements={data.placements} offers={data.offers} name={p.full_name} onChanged={reload} />
        </div>
      )}
      {tab === 'kyc' && <Card title={<span>ID, address &amp; education documents <span className="small muted" style={{ fontWeight: 400 }}>Aadhaar, PAN, passport, address proof, degree and experience certificates</span></span>}><KycDocuments personId={Number(id)} name={p.full_name} /></Card>}
      {tab === 'msgs' && <Card pad={false}>{(msgs.data ?? []).length ? <table className="t"><tbody>{msgs.data!.map((m) => (
        <tr key={m.id}><td className="small">{dateTime(m.created_at)}</td><td><Badge tone="blue">{m.channel}</Badge></td><td className="small">{m.body}{m.reply && <div><b>Reply:</b> {m.reply}</div>}</td><td><Badge>{m.status}</Badge></td></tr>))}</tbody></table> : <Empty>No messages</Empty>}</Card>}
      {user?.role === 'admin' && <div style={{ marginTop: 24 }}><Button kind="danger" small onClick={() => confirm(`Erase ${p.full_name} and all their documents? This cannot be undone.`) && a.run(async () => { const r = await api(`/persons/${id}`, { method: 'DELETE' }); if (r.ok) router.push('/talent'); else throw new Error(r.error); })}>Erase person (data deletion request)</Button></div>}
      {review && <PersonReview personId={Number(id)} onClose={() => { setReview(false); reload(); }} />}
      {bank && <BankForm personId={Number(id)} onClose={() => { setBank(false); reload(); }} />}
    </Page>
  );
}

function BankForm({ personId, onClose }: { personId: number; onClose: () => void }) {
  const f = useForm({ account_name: '', account_number: '', ifsc: '', bank_name: '' }); const a = useAction();
  return <Modal title="Bank details (stored encrypted)" onClose={onClose}><Alert>{a.error}</Alert><div className="form">
    <Field label="Account holder"><input value={f.v.account_name} onChange={f.set('account_name')} /></Field>
    <Field label="Bank"><input value={f.v.bank_name} onChange={f.set('bank_name')} /></Field>
    <Field label="Account number"><input value={f.v.account_number} onChange={f.set('account_number')} /></Field>
    <Field label="IFSC"><input value={f.v.ifsc} onChange={f.set('ifsc')} /></Field>
  </div><div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={() => a.run(async () => { const r = await api(`/persons/${personId}/bank`, { method: 'PUT', body: f.v }); if (!r.ok) throw new Error(r.error); onClose(); })}>Save</Button></div></Modal>;
}

/** The contracts this person works (or worked) on, with their rate changes and offer letters, current ones first. */
function ContractsAndOffers({ placements, offers, name, onChanged }: { placements: any[]; offers: any[] | null; name: string; onChanged: () => void }) {
  const [offerFor, setOfferFor] = useState<{ pid: number; renew?: boolean } | null>(null);
  const canOffer = ['admin', 'recruiter', 'account_manager', 'hr_ops'].includes(getUser()?.role ?? '');
  const offersFor = (pl: any) => (offers ?? []).filter((o) => o.placement_id === pl.id || (pl.submission_id && o.submission_id === pl.submission_id));
  const linked = new Set(placements.flatMap((pl) => offersFor(pl).map((o: any) => o.id)));
  const loose = (offers ?? []).filter((o) => !linked.has(o.id));
  const current = placements.filter((pl) => pl.status !== 'ended'), past = placements.filter((pl) => pl.status === 'ended');
  const money = (n: any, u: string) => `₹${new Intl.NumberFormat('en-IN').format(Number(n))}/${u === 'hour' ? 'hr' : 'mo'}`;
  const tone = (st: string) => (st === 'accepted' ? 'green' : st === 'issued' ? 'blue' : 'gray');
  const block = (pl: any) => {
    const os = offersFor(pl);
    const live = os.find((o: any) => ['issued', 'accepted'].includes(o.status));
    return (
      <div key={pl.id} className="kyc-item">
        <div className="spread" style={{ alignItems: 'flex-start', gap: 8 }}>
          <div><b>{pl.role_title}</b> <span className="muted">at</span> <Link href={`/clients/${pl.client_id}`}>{pl.client}</Link>
            <div className="small muted">{pl.contract_name ? <>Contract <b>{pl.contract_name}</b>{pl.po_number ? ` · PO ${pl.po_number}` : ''} · </> : 'No contract yet · '}
              Joined <b>{date(pl.start_date)}</b> · at the client until {pl.end_date ? date(pl.end_date) : pl.contract_end ? `${date(pl.contract_end)} (contract end)` : 'open-ended'}{pl.client_employee_ref ? ` · Emp ID ${pl.client_employee_ref}` : ''}</div></div>
          <Badge tone={pl.status === 'active' ? 'green' : pl.status === 'upcoming' ? 'blue' : 'gray'}>{pl.status}</Badge>
        </div>
        <div className="small" style={{ marginTop: 6 }}>Bill <b>{money(pl.bill_rate, pl.rate_unit)}</b> · Pay <b>{money(pl.pay_rate, pl.rate_unit)}</b>
          {Number(pl.bill_rate) > 0 && <span className="muted"> · margin {Math.round(((pl.bill_rate - pl.pay_rate) / pl.bill_rate) * 1000) / 10}%</span>}</div>
        {pl.rate_changes?.length > 0 && <div className="small muted" style={{ marginTop: 2 }}>{pl.rate_changes.map((c: any) => `From ${new Date(c.effective_from).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}: bill ${money(c.old_bill_rate, c.rate_unit)} → ${money(c.new_bill_rate, c.rate_unit)}, pay ${money(c.old_pay_rate, c.rate_unit)} → ${money(c.new_pay_rate, c.rate_unit)}`).join(' · ')}</div>}
        {offers && <div className="small" style={{ marginTop: 6 }}>
          {os.length ? os.map((o: any) => <div key={o.id} className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="muted" style={{ minWidth: 92 }}>{o.renewal ? 'Renewal letter' : 'Offer letter'}</span> <span className="mono">{o.ref_no}</span> <Badge tone={tone(o.status) as any}>{o.status}</Badge>
              {o.term_start && o.term_end ? <span>term <b>{date(o.term_start)} – {date(o.term_end)}</b></span> : <span className="muted">issued {date(o.issued_at)}</span>}
              <OfferDownloads id={o.id} /></div>)
            : <span className="muted">No offer letter</span>}
          {canOffer && pl.status !== 'ended' && <div style={{ marginTop: 4 }}>{live
            ? <Button small kind="ghost" onClick={() => setOfferFor({ pid: pl.id, renew: true })}>Renew engagement</Button>
            : <Button small kind="ghost" onClick={() => setOfferFor({ pid: pl.id })}>Issue offer letter</Button>}</div>}
        </div>}
      </div>);
  };
  return <>
    <Card title="Contracts & offer letters" pad={false}>
      {!placements.length && !loose.length ? <Empty>Not on any contract yet</Empty> : <div className="stack" style={{ gap: 0 }}>
        {current.length > 0 && <div className="kyc-list" style={{ border: 0, borderRadius: 0 }}>{current.map(block)}</div>}
        {past.length > 0 && <><div className="small muted" style={{ padding: '10px 12px 4px', textTransform: 'uppercase', letterSpacing: '.06em' }}>Past contracts</div>
          <div className="kyc-list" style={{ border: 0, borderRadius: 0 }}>{past.map(block)}</div></>}
        {loose.length > 0 && <><div className="small muted" style={{ padding: '10px 12px 4px', textTransform: 'uppercase', letterSpacing: '.06em' }}>Other offer letters</div>
          <div className="kyc-list" style={{ border: 0, borderRadius: 0 }}>{loose.map((o: any) => <div key={o.id} className="kyc-item spread"><div><span className="mono small">{o.ref_no}</span> <Badge tone={tone(o.status) as any}>{o.status}</Badge>
            <div className="small muted">{o.designation} · {o.client}{o.requirement_id ? <> · <Link href={`/requirements/${o.requirement_id}`}>requirement</Link></> : ''} · issued {date(o.issued_at)}</div></div><OfferDownloads id={o.id} /></div>)}</div></>}
      </div>}
    </Card>
    {offerFor && <OfferLetterModal placementIds={[offerFor.pid]} renew={offerFor.renew} onClose={() => setOfferFor(null)} onDone={onChanged} />}
  </>;
}
