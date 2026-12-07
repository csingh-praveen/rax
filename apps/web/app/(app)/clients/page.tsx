'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, Badge, Button, Card, Empty, Loading, Page, inr, useApi } from '@/lib/ui';
import { ClientForm } from '@/components/ClientForm';

export default function ClientsPage() {
  const router = useRouter();
  const { data, error, reload } = useApi<any[]>('/clients');
  const [open, setOpen] = useState(false);
  return (
    <Page title="Clients & contracts" subtitle="Accounts, SPOCs, MSAs and rate cards" actions={<Button kind="primary" onClick={() => setOpen(true)}>New client</Button>}>
      <Alert>{error}</Alert>
      <Card pad={false}>
        {!data ? <Loading /> : !data.length ? <Empty>No clients yet</Empty> : (
          <div className="table-wrap"><table className="t">
            <thead><tr><th>Client</th><th>Stage</th><th>GSTIN</th><th>Account manager</th><th className="n">Open reqs</th><th className="n">Active contractors</th><th className="n">Outstanding</th></tr></thead>
            <tbody>{data.map((c) => (
              <tr key={c.id} className="click" onClick={() => router.push(`/clients/${c.id}`)}>
                <td><b>{c.name}</b><div className="small muted">{c.legal_name}</div></td><td><Badge>{c.stage}</Badge></td><td className="mono">{c.gstin ?? '—'}</td>
                <td>{c.account_manager ?? '—'}</td><td className="n">{c.open_requirements}</td><td className="n">{c.active_contractors}</td><td className="n">{inr(c.outstanding)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {open && <ClientForm onClose={() => setOpen(false)} onSaved={(c) => { setOpen(false); reload(); router.push(`/clients/${c.id}`); }} />}
    </Page>
  );
}
