'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { fileUrl } from '@/lib/api';
import { Alert, Loading, Modal } from '@/lib/ui';

/** The invoice exactly as it will be sent: the PDF made from the client's template, shown in a window. */
export function InvoicePreview({ id, number, onClose }: { id: number; number: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null, stop = false;
    fetch(fileUrl(`/invoices/${id}/pdf`)).then(async (r) => {
      if (!r.ok) { const j = await r.json().catch(() => null); throw new Error(j?.error ?? `Preview failed (${r.status})`); }
      u = URL.createObjectURL(await r.blob()); if (!stop) setUrl(u);
    }).catch((e) => !stop && setErr(e.message));
    return () => { stop = true; if (u) URL.revokeObjectURL(u); };
  }, [id]);
  return (
    <Modal title={`Preview ${number}`} onClose={onClose} wide>
      <Alert>{err}</Alert>
      {err && <p className="small">You can still check it on the <Link href={`/invoices/${id}/edit`}>invoice page</Link>, which is laid out like the PDF, or download the <a href={fileUrl(`/invoices/${id}/xlsx`)}>Excel file</a>.</p>}
      {!url && !err && <div style={{ height: 300, display: 'grid', placeItems: 'center' }}><Loading /><span className="small muted">Making the PDF from the template…</span></div>}
      {url && <iframe title={`Invoice ${number}`} src={url} style={{ width: '100%', height: '75vh', border: '1px solid var(--line)', borderRadius: 8 }} />}
      <div className="modal-foot">
        <Link className="btn" href={`/invoices/${id}/edit`}>Open on screen</Link>
        <a className="btn" href={fileUrl(`/invoices/${id}/xlsx`)}>Excel</a>
        {url && <a className="btn" href={url} download={`Invoice ${number.replace(/[/\\]/g, '-')}.pdf`}>Download PDF</a>}
      </div>
    </Modal>
  );
}
