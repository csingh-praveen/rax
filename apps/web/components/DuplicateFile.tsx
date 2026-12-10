'use client';
import { useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Badge, Button, useAction } from '@/lib/ui';
import { PersonPicker } from '@/components/ContractForm';

/** Why a file was skipped as a duplicate, where the existing profile is (even archived), and what to do instead. */
export function DuplicateFile({ documentId, dup, onDone }: { documentId: number; dup: any; onDone?: (r: any) => void }) {
  const a = useAction();
  const [other, setOther] = useState(false);
  const [done, setDone] = useState<any>(null);
  if (!dup) return null;
  const run = (mode: 'new' | 'merge', personId?: number) => a.run(async () => {
    const r = await api(`/documents/${documentId}/import-anyway`, { body: { mode, person_id: personId } });
    setDone(r); onDone?.(r);
  });
  if (done) return <div className="small"><Badge tone="green">{done.created ? 'imported as a new profile' : 'merged'}</Badge> {done.personId && <Link href={`/talent/${done.personId}`}>open profile →</Link>}</div>;
  return (
    <div className="small stack" style={{ gap: 4 }}>
      <div>
        <span className="muted">{dup.kind === 'same_text' ? 'Same resume text as an earlier file. ' : dup.kind === 'same_file' ? 'Same file as an earlier upload. ' : ''}</span>
        {dup.person_id ? <>{dup.archived ? <>{dup.explanation.split(dup.person_name)[0]}<Link href={`/talent/${dup.person_id}`}>{dup.person_name}</Link>{dup.explanation.split(dup.person_name).slice(1).join(dup.person_name)}</>
          : <>Already in the database as <Link href={`/talent/${dup.person_id}`}>{dup.person_name}</Link>{dup.person_status === 'do_not_engage' ? ' (do not engage)' : ''}.</>}</>
          : dup.explanation}
      </div>
      {a.error && <div style={{ color: 'var(--bad)' }}>{a.error}</div>}
      {dup.kind !== 'blocked' && <div className="row" style={{ gap: 6 }}>
        {dup.person_id && <Button small busy={a.busy} onClick={() => run('merge', dup.person_id)} title="Read this file and add anything new to that profile">{dup.archived ? `Restore and merge into ${dup.person_name}` : `Merge into ${dup.person_name}`}</Button>}
        <Button small busy={a.busy} onClick={() => run('new')} title="Ignore the match and create a separate profile from this file">Import as a new profile</Button>
        <Button small kind="ghost" onClick={() => setOther((o) => !o)}>Merge into someone else…</Button>
      </div>}
      {other && <div style={{ maxWidth: 420 }}><PersonPicker onPick={(p) => run('merge', p.id)} placeholder="Type the name of the profile to merge into…" /></div>}
    </div>
  );
}
