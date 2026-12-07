'use client';
import { api } from '@/lib/api';
import { Alert, Button, Field, Modal, useAction, useApi, useForm } from '@/lib/ui';

export function ClientForm({ initial, onSaved, onClose }: { initial?: any; onSaved: (c: any) => void; onClose: () => void }) {
  const users = useApi('/users');
  const templates = useApi('/invoice-templates');
  const f = useForm({ name: '', legal_name: '', gstin: '', pan: '', billing_address: '', payment_terms_days: 30, stage: 'active', account_manager_id: '', notes: '', ...initial });
  const a = useAction();
  const save = () => a.run(async () => {
    const body = { ...f.v, payment_terms_days: Number(f.v.payment_terms_days), account_manager_id: f.v.account_manager_id ? Number(f.v.account_manager_id) : null,
      invoice_template_id: f.v.invoice_template_id ? Number(f.v.invoice_template_id) : null, invoice_grouping: f.v.invoice_grouping || null };
    onSaved(initial?.id ? await api(`/clients/${initial.id}`, { method: 'PATCH', body }) : await api('/clients', { body }));
  });
  return (
    <Modal title={initial?.id ? 'Edit client' : 'New client'} onClose={onClose}>
      <Alert>{a.error}</Alert>
      <div className="form">
        <Field label="Client name"><input value={f.v.name} onChange={f.set('name')} /></Field>
        <Field label="Legal entity"><input value={f.v.legal_name ?? ''} onChange={f.set('legal_name')} /></Field>
        <Field label="GSTIN" hint="State code is taken from the first two digits"><input value={f.v.gstin ?? ''} onChange={f.set('gstin')} /></Field>
        <Field label="PAN"><input value={f.v.pan ?? ''} onChange={f.set('pan')} /></Field>
        <Field label="Payment terms (days)"><input type="number" value={f.v.payment_terms_days} onChange={f.set('payment_terms_days')} /></Field>
        <Field label="Stage"><select value={f.v.stage} onChange={f.set('stage')}>{['lead', 'qualified', 'msa_signed', 'active', 'dormant'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></Field>
        <Field label="Account manager"><select value={f.v.account_manager_id ?? ''} onChange={f.set('account_manager_id')}><option value="">—</option>{(users.data ?? []).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Invoice template" hint="Overrides the master template for this client">
          <select value={f.v.invoice_template_id ?? ''} onChange={f.set('invoice_template_id')}>
            <option value="">Master template{templates.data ? ` (${templates.data.templates.find((t: any) => t.is_master)?.name ?? ''})` : ''}</option>
            {(templates.data?.templates ?? []).filter((t: any) => !t.is_master).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select></Field>
        <Field label="Invoices">
          <select value={f.v.invoice_grouping ?? ''} onChange={f.set('invoice_grouping')}>
            <option value="">Company default (Settings)</option><option value="per_contractor">One invoice per contractor</option><option value="per_po">One invoice per PO, all contractors</option>
          </select></Field>
        <Field label="Billing address" span={2} hint="One line per row as it should print on the invoice"><textarea style={{ minHeight: 60 }} value={f.v.billing_address ?? ''} onChange={f.set('billing_address')} /></Field>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={save} disabled={!f.v.name}>Save</Button></div>
    </Modal>
  );
}

