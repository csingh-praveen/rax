'use client';

export interface User { id: number; email: string; name: string; role: string }

const TOKEN_KEY = 'rax_token';
const USER_KEY = 'rax_user';

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function getUser(): User | null {
  try { const u = localStorage.getItem(USER_KEY); return u ? JSON.parse(u) : null; } catch { return null; }
}
export function setSession(token: string, user: User) {
  try { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, JSON.stringify(user)); } catch { /* storage unavailable */ }
}
export function clearSession() {
  try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); } catch { /* ignore */ }
}

export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }

/** JSON API call through the Next.js /api proxy. */
export async function api<T = any>(path: string, opts: { method?: string; body?: any; form?: FormData } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
  const res = await fetch(`/api${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body });
  if (res.status === 401 && !path.startsWith('/public') && typeof window !== 'undefined' && !location.pathname.startsWith('/login')) {
    clearSession(); location.href = '/login'; throw new ApiError('Signed out', 401);
  }
  const text = await res.text();
  let data: any; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok || (data && typeof data === 'object' && !Array.isArray(data) && data.error && !data.id)) {
    const msg = data?.error ?? (res.status >= 500
      ? 'The RAX server did not answer (it may be busy or restarting). Wait a minute and try again; nothing already saved is lost.'
      : `Request failed (${res.status})`);
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

/** URL for a file endpoint that needs the token (opened in a new tab / downloaded). */
export const fileUrl = (path: string) => `/api${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(getToken() ?? '')}`;

/** Link that saves a stored document exactly as it was uploaded. */
export const downloadUrl = (docId: number) => fileUrl(`/documents/${docId}/file?download=1`);

/** The candidate's original resume: newest processed resume file, else any resume, else any file this user may open. */
export function originalResume(documents: any[] | undefined, role?: string): any | null {
  const ok = (documents ?? []).filter((d) => d.has_file && !(d.sensitive && !['admin', 'finance', 'hr_ops'].includes(role ?? '')));
  return ok.find((d) => d.doc_class === 'resume' && d.status !== 'duplicate') ?? ok.find((d) => d.doc_class === 'resume') ?? ok[0] ?? null;
}

/**
 * Fetch a file with the session token in a header (never in the address) and open it in a new tab or save it.
 * `body` makes it a POST (e.g. a preview built from a form). The file name comes from the server unless given.
 */
export async function getFile(path: string, opts: { body?: any; save?: boolean; filename?: string } = {}) {
  const win = opts.save ? null : window.open('', '_blank'); // opened now, while the click still counts, so pop-up blockers allow it
  try {
    const r = await fetch(`/api${path}`, {
      method: opts.body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${getToken() ?? ''}`, ...(opts.body ? { 'content-type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (!r.ok) { let m = `Could not get the file (${r.status})`; try { m = (await r.json()).error ?? m; } catch { /* not json */ } throw new ApiError(m, r.status); }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const cd = r.headers.get('content-disposition') ?? '';
    const name = opts.filename ?? decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(cd)?.[1] ?? /filename="([^"]+)"/.exec(cd)?.[1] ?? 'download');
    if (opts.save || !win || /wordprocessingml|spreadsheetml|zip/.test(blob.type)) {
      win?.close();
      const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    } else win.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch (e) { win?.close(); throw e; }
}
