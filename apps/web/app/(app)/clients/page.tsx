'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, Badge, Button, Card, Empty, Loading, Page, inr, useApi, useOpenFromUrl } from '@/lib/ui';
import { ClientForm } from '@/components/ClientForm';
import { useTable, QuickSearch } from '@/lib/table';

export default function ClientsPage() {
  const router = useRouter();
  const { data, error, reload } = useApi<any[]>('/clients');
  const [open, setOpen] = useState(false);
  useOpenFromUrl('new', () => setOpen(true));
  const t = useTable(data, { text: (c) => [c.name, c.code, c.legal_name, c.gstin, c.stage, c.account_manager, c.billing_city],
    persist: 'clients',
    sorts: { name: (c) => c.name, stage: (c) => c.stage, gstin: (c) => c.gstin, am: (c) => c.account_manager, reqs: (c) => Number(c.open_requirements), contractors: (c) => Number(c.active_contractors), outstanding: (c) => Number(c.outstanding) } });
  return (
    <Page title="Clients & contracts" subtitle="Accounts, SPOCs, MSAs and rate cards" actions={<Button kind="primary" onClick={() => setOpen(true)}>New client</Button>}>
      <Alert>{error}</Alert>
      <QuickSearch t={t} placeholder="Search clients by name, GSTIN, account manager…" />
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No clients yet</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><t.Th k="name">Client</t.Th><t.Th k="stage">Stage</t.Th><t.Th k="gstin">GSTIN</t.Th><t.Th k="am">Account manager</t.Th><t.Th k="reqs" className="n">Open reqs</t.Th><t.Th k="contractors" className="n">Active contractors</t.Th><t.Th k="outstanding" className="n">Outstanding</t.Th></tr></thead>
            <tbody>{t.rows.map((c) => (
              <tr key={c.id} className="click" onClick={() => router.push(`/clients/${c.id}`)}>
                <td><b>{c.name}</b>{c.code && <span className="mono small muted"> · {c.code}</span>}<div className="small muted">{c.legal_name}</div></td><td><Badge>{c.stage}</Badge></td><td className="mono">{c.gstin ?? '—'}</td>
                <td>{c.account_manager ?? '—'}</td><td className="n">{c.open_requirements}</td><td className="n">{c.active_contractors}</td><td className="n">{inr(c.outstanding)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {open && <ClientForm onClose={() => setOpen(false)} onSaved={(c) => { setOpen(false); reload(); router.push(`/clients/${c.id}`); }} />}
    </Page>
  );
}
