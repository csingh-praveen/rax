'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api, getFile } from '@/lib/api';
import { Alert, Badge, Card, Empty, Loading, Page, inr, useAction, useApi } from '@/lib/ui';
import { useTable, QuickSearch } from '@/lib/table';
import { OfferLetterModal } from '@/components/OfferLetterModal';

const TONE: Record<string, string> = { issued: 'blue', accepted: 'green', declined: 'gray', withdrawn: 'gray' };
const d = (v?: string) => (v ? new Date(String(v).slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');

export default function OffersPage() {
  const { data, error, reload } = useApi<any[]>('/offers');
  const [revise, setRevise] = useState<number | null>(null);
  const a = useAction();
  const t = useTable(data, { persist: 'offers', text: (o) => [o.ref_no, o.full_name, o.client, o.designation, o.requirement, o.status, o.issued_by_name],
    sorts: { ref: (o) => o.ref_no, name: (o) => o.full_name, client: (o) => o.client, designation: (o) => o.designation, joining: (o) => o.joining_date, fee: (o) => Number(o.monthly_fee), issued: (o) => o.issued_at?.slice(0, 10), status: (o) => o.status },
    filters: { ref: { get: (o) => o.ref_no, kind: 'text' } }, initial: ['issued', 'desc'] });
  const setStatus = (o: any, status: string) => a.run(async () => {
    const note = status === 'issued' ? undefined : prompt(status === 'accepted' ? `Note for ${o.full_name}'s acceptance (optional)` : `Why was it ${status}? (optional)`) ?? undefined;
    await api(`/offers/${o.id}/status`, { body: { status, note } }); reload();
  });
  return (
    <Page title="Offer letters" subtitle="Issued from a requirement’s pipeline for candidates at Selected. Ref. No.: OFFER/<client code>/BLR/<FY>/<n>, numbered per client.">
      <Alert>{error ?? a.error}</Alert>
      {!data ? <Loading /> : !data.length ? <Card><Empty>No offer letters yet. Open a requirement, move candidates to <b>Selected</b>, then choose <b>Issue offer letter</b>.</Empty></Card> : <>
        <QuickSearch t={t} placeholder="Search Ref. No., candidate, client, designation…" />
        <Card pad={false}><div className="table-wrap"><table className="t">
          <thead><tr><t.Th k="ref">Ref. No.</t.Th><t.Th k="name">Candidate</t.Th><t.Th k="client">Client</t.Th><t.Th k="designation">Role</t.Th><t.Th k="joining">Joining · term</t.Th><t.Th k="fee" className="n">Fee / month</t.Th><t.Th k="issued">Issued</t.Th><t.Th k="status">Status</t.Th><th></th></tr></thead>
          <tbody>{t.rows.map((o) => (
            <tr key={o.id}>
              <td className="mono nowrap" style={{ fontSize: 12 }}>{o.ref_no}</td>
              <td><Link href={`/talent/${o.person_id}`}>{o.full_name}</Link></td>
              <td>{o.client}</td>
              <td>{o.requirement_id ? <Link href={`/requirements/${o.requirement_id}`}>{o.designation}</Link> : o.designation}</td>
              <td className="small nowrap">{d(o.joining_date)}{o.joining_type !== 'actual' && !o.renewal && <span className="muted"> tentative</span>}
                {o.term_start && o.term_end && <div className="muted" title="The term this letter covers">{o.renewal ? 'Renewal ' : 'Term '}{d(o.term_start)} – {d(o.term_end)}</div>}</td>
              <td className="n nowrap">{inr(o.monthly_fee)}</td>
              <td className="small nowrap">{d(o.issued_at)}<div className="muted">{o.issued_by_name ?? ''}{o.revised_at ? ' · revised' : ''}</div></td>
              <td><Badge tone={TONE[o.status] as any}>{o.status}</Badge>{o.status_note && <div className="small muted" style={{ maxWidth: 180 }}>{o.status_note}</div>}</td>
              <td><div className="row" style={{ gap: 4, flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                <select className="small" style={{ width: 104 }} value="" aria-label={`Actions for ${o.ref_no}`} onChange={(e) => { const v = e.target.value; if (v === 'revise') setRevise(o.id); else if (v === 'docx' || v === 'pdf') a.run(() => getFile(`/offers/${o.id}/${v}?download=1`, { save: true })); else if (v) setStatus(o, v); }}>
                  <option value="">Actions</option>
                  <option value="docx">Download Word (.docx)</option>
                  <option value="pdf">Download PDF</option>
                  {o.status === 'issued' && <option value="revise">Revise letter</option>}
                  {o.status !== 'accepted' && <option value="accepted">Mark accepted</option>}
                  {o.status !== 'declined' && <option value="declined">Mark declined</option>}
                  {o.status !== 'withdrawn' && <option value="withdrawn">Withdraw</option>}
                  {o.status !== 'issued' && <option value="issued">Back to issued</option>}
                </select></div></td>
            </tr>))}</tbody>
        </table></div></Card>
      </>}
      {revise && <OfferLetterModal offerId={revise} onClose={() => setRevise(null)} onDone={reload} />}
    </Page>
  );
}
