'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, setSession } from '@/lib/api';
import { Alert, Button, Field } from '@/lib/ui';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      const r = await api('/auth/login', { body: { email, password } });
      setSession(r.token, r.user); router.replace('/');
    } catch (err: any) { setError(err.message); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <form className="card" onSubmit={submit}>
        <div className="card-body stack">
          <div className="brand-link" style={{ marginBottom: 6 }}><span className="brand-mark">RX</span>RAX</div>
          <div><h1 style={{ fontSize: 22 }}>Welcome back</h1><p className="muted" style={{ marginTop: 4 }}>Sign in to manage clients, talent, contractors and billing.</p></div>
          <Alert>{error}</Alert>
          <Field label="Email"><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></Field>
          <Field label="Password"><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <Button type="submit" kind="primary" busy={busy}>Sign in</Button>
        </div>
      </form>
    </div>
  );
}
