'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '@/lib/ui';

const summary = (r: any) => !r ? '' : Object.entries(r).filter(([, v]) => typeof v === 'number' || typeof v === 'string').map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ');

/** Starts a background task on the server and follows it until it finishes. */
export function TaskButton({ task, label, args, kind = 'secondary', done, confirmText }: { task: string; label: string; args?: any; kind?: 'primary' | 'secondary' | 'ghost' | 'danger'; done?: (result: any) => void; confirmText?: string }) {
  const [state, setState] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<any>(null);
  const poll = async () => {
    const s = await api(`/tasks/${task}`).catch(() => null);
    setState(s);
    if (s && (s.status === 'queued' || s.status === 'running')) timer.current = setTimeout(poll, 2000);
    else if (s?.status === 'done') done?.(s.result);
  };
  useEffect(() => { api(`/tasks/${task}`).then((s) => { setState(s); if (s.status === 'queued' || s.status === 'running') timer.current = setTimeout(poll, 2000); }).catch(() => undefined); return () => clearTimeout(timer.current); }, [task]); // eslint-disable-line
  const busy = state?.status === 'queued' || state?.status === 'running';
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end' }}>
      <Button kind={kind} busy={busy} onClick={async () => {
        if (confirmText && !confirm(confirmText)) return;
        setErr(null);
        try { setState(await api(`/tasks/${task}`, { body: args ?? {} })); timer.current = setTimeout(poll, 1200); } catch (e: any) { setErr(e.message); }
      }}>{busy ? `${label}…` : label}</Button>
      {busy && state?.progress?.total > 0 && <span className="small muted">{state.progress.done} / {state.progress.total} done</span>}
      {(err || state?.status === 'failed') && <span className="small" style={{ color: 'var(--bad)', maxWidth: 280 }}>{err ?? state.error}</span>}
      {!err && state?.status === 'done' && state.finished && Date.now() - new Date(state.finished).getTime() < 10 * 60e3 && <span className="small muted" style={{ maxWidth: 320, textAlign: 'right' }}>Done · {summary(state.result)}</span>}
    </span>
  );
}
