'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Alert, Button, Field, Modal, useAction, useApi, useForm } from '@/lib/ui';

const fyShort = () => { const d = new Date(); const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; return `${String(y).slice(2)}-${String(y + 1).slice(2)}`; };

export function ClientForm({ initial, onSaved, onClose }: { initial?: any; onSaved: (c: any) => void; onClose: () => void }) {
  const users = useApi('/users');
  const templates = useApi('/invoice-templates');
  const f = useForm({ name: '', legal_name: '', gstin: '', pan: '', billing_address: '', payment_terms_days: 30, stage: 'active', account_manager_id: '', notes: '', ...initial });
  const a = useAction();
  const settings = useApi<any>('/settings');
  const canLookup = !!settings.data?.integrations?.einvoiceApi;
  const look = useAction();
  const [found, setFound] = useState<string | null>(null);
  const lookup = () => look.run(async () => {
    setFound(null);
    const d = await api(`/gstin/${encodeURIComponent(String(f.v.gstin ?? '').trim().toUpperCase())}`);
    f.patch({ gstin: d.gstin, legal_name: d.legal_name ?? f.v.legal_name, name: f.v.name || d.trade_name || d.legal_name,
      billing_address: d.address ? `${d.address}${d.pincode ? ` - ${d.pincode}` : ''}` : f.v.billing_address, billing_city: d.city ?? f.v.billing_city, billing_pincode: d.pincode ?? f.v.billing_pincode });
    const status = d.status && d.status !== 'ACT' ? ` Status on the GST system: ${d.status === 'CNL' ? 'cancelled' : d.status === 'SUS' ? 'suspended' : d.status}${d.deregistered_on ? ` since ${d.deregistered_on}` : ''}: check before invoicing.` : '';
    setFound(`Filled in from the GST system: ${d.legal_name}${d.city ? `, ${d.city}` : ''}.${status}${d.blocked ? ' This GSTIN is blocked for e-invoicing.' : ''}`);
  });
  const save = () => a.run(async () => {
    const body = { ...f.v, code: f.v.code ? String(f.v.code).trim().toUpperCase() : null, invoice_start_seq: f.v.invoice_start_seq === '' || f.v.invoice_start_seq == null ? null : Number(f.v.invoice_start_seq), offer_start_seq: f.v.offer_start_seq === '' || f.v.offer_start_seq == null ? null : Number(f.v.offer_start_seq), payment_terms_days: Number(f.v.payment_terms_days), account_manager_id: f.v.account_manager_id ? Number(f.v.account_manager_id) : null,
      invoice_template_id: f.v.invoice_template_id ? Number(f.v.invoice_template_id) : null, invoice_grouping: f.v.invoice_grouping || null };
    onSaved(initial?.id ? await api(`/clients/${initial.id}`, { method: 'PATCH', body }) : await api('/clients', { body }));
  });
  return (
    <Modal title={initial?.id ? 'Edit client' : 'New client'} onClose={onClose}>
      <Alert>{a.error}</Alert><Alert>{look.error}</Alert><Alert tone={found?.includes('check before') || found?.includes('blocked') ? 'warn' : 'good'}>{found}</Alert>
      <div className="form">
        <Field label="Client name"><input value={f.v.name} onChange={f.set('name')} /></Field>
        <Field label="Legal entity"><input value={f.v.legal_name ?? ''} onChange={f.set('legal_name')} /></Field>
        <Field label="Client code" hint={String(f.v.code ?? '').length > 6 ? `Long codes can push invoice numbers past 16 characters, which GST e-invoicing does not allow (${String(f.v.code).toUpperCase()}/${fyShort()}/${f.v.invoice_start_seq || 1} is ${`${f.v.code}/${fyShort()}/${f.v.invoice_start_seq || 1}`.length})` : '2 or more letters, starts the invoice number: IBS/26-27/221'}><input value={f.v.code ?? ''} maxLength={10} style={{ textTransform: 'uppercase' }} onChange={(e) => f.patch({ code: e.target.value.replace(/[^a-z]/gi, '').toUpperCase() })} placeholder="e.g. IBS" /></Field>
        <Field label="Invoice starting number" hint={`Next number this financial year${f.v.code ? `: ${String(f.v.code).toUpperCase()}/${fyShort()}/${f.v.invoice_start_seq || 1}` : ''} (if higher than the last one used). Each new financial year starts again at 1.`}><input type="number" min={1} step={1} value={f.v.invoice_start_seq ?? ''} onChange={f.set('invoice_start_seq')} placeholder="e.g. 221" /></Field>
        <Field label="Offer letter starting number" hint={`Next offer letter this financial year${f.v.code ? `: OFFER/${String(f.v.code).toUpperCase()}/BLR/${fyShort()}/${f.v.offer_start_seq || 1}` : ''} (if higher than the last one used). Each new financial year starts again at 1.`}><input type="number" min={1} step={1} value={f.v.offer_start_seq ?? ''} onChange={f.set('offer_start_seq')} placeholder="e.g. 41" /></Field>
        <Field label="GSTIN" hint={canLookup ? 'Look up fills in the legal name and address as registered for GST' : 'State code is taken from the first two digits'}>
          <div className="row" style={{ gap: 6 }}><input value={f.v.gstin ?? ''} onChange={f.set('gstin')} style={{ flex: 1, textTransform: 'uppercase' }} />
            {canLookup && <Button small busy={look.busy} disabled={String(f.v.gstin ?? '').trim().length !== 15} onClick={lookup}>Look up</Button>}</div></Field>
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
        <Field label="Billing city" hint="For GST e-invoices"><input value={f.v.billing_city ?? ''} onChange={f.set('billing_city')} placeholder="Taken from the address if empty" /></Field>
        <Field label="Billing PIN code" hint="Must be in the client's GST state"><input inputMode="numeric" maxLength={6} value={f.v.billing_pincode ?? ''} onChange={f.set('billing_pincode')} placeholder="Taken from the address if empty" /></Field>
        <Field label="GST supply type" span={2} hint="Decides the tax on invoices and the e-invoice type. SEZ and exports are always IGST; under LUT they carry no GST.">
          <select value={f.v.gst_supply_type ?? 'B2B'} onChange={f.set('gst_supply_type')}>
            <option value="B2B">Registered business in India (B2B)</option><option value="SEZWP">SEZ unit, with IGST</option><option value="SEZWOP">SEZ unit, without IGST (LUT)</option>
            <option value="EXPWP">Export, with IGST</option><option value="EXPWOP">Export, without IGST (LUT)</option><option value="DEXP">Deemed export</option>
          </select></Field>
      </div>
      <div className="modal-foot"><Button onClick={onClose}>Cancel</Button><Button kind="primary" busy={a.busy} onClick={save} disabled={!f.v.name}>Save</Button></div>
    </Modal>
  );
}

