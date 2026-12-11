/**
 * Live connection to the GST e-invoice system (IRP), directly or through a GSP that passes the standard API through.
 *
 * Protocol (NIC e-invoice API):
 *  - auth: POST {base}{authPath} with headers client_id / client_secret / Gstin and body { Data }, where Data is
 *    base64( RSA-PKCS#1 v1.5( base64(JSON{ UserName, Password, AppKey, ForceRefreshAccessToken }) ) ) using the portal's public key.
 *    The answer carries AuthToken, TokenExpiry and Sek; Sek is AES-256-ECB encrypted with our 32-byte AppKey.
 *  - every later request: headers client_id / client_secret / Gstin / user_name / AuthToken, body { Data: base64(AES-256-ECB(SEK, JSON)) };
 *    answers come back as { Status: 1, Data: base64(AES-256-ECB(SEK, JSON)) } or { Status: 0, ErrorDetails: [...], InfoDtls }.
 * Base URL, paths and any provider-specific headers are settings (config.einvoice), so a GSP needs configuration, not code.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { config } from '../config.js';
import { getSettings } from './settings.js';

export class IrpError extends Error {
  constructor(message: string, public codes: string[] = [], public details: any[] = [], public info: any = null, public kind: 'irp' | 'network' | 'config' | 'auth' = 'irp') { super(message); }
}

const e = () => config.einvoice;

export function irpConfigured() {
  const c = e();
  return !!(c.mode && c.baseUrl && c.clientId && c.clientSecret && c.username && c.password && (c.publicKey || c.publicKeyFile));
}

/** The connection is used only when Settings → e-invoice method is "API"; the free portal upload is the default. */
export async function irpActive() { return irpConfigured() && (await getSettings() as any).einvoice_method === 'api'; }

/** What the Settings page shows (never the secrets). */
export async function irpStatus() {
  const c = e();
  const missing = [
    !c.mode && 'EINV_MODE', !c.baseUrl && 'EINV_BASE_URL', !c.clientId && 'EINV_CLIENT_ID', !c.clientSecret && 'EINV_CLIENT_SECRET',
    !c.username && 'EINV_USERNAME', !c.password && 'EINV_PASSWORD', !(c.publicKey || c.publicKeyFile) && 'EINV_PUBLIC_KEY_FILE',
  ].filter(Boolean) as string[];
  return { configured: missing.length === 0, active: missing.length === 0 && (await getSettings() as any).einvoice_method === 'api', missing, mode: c.mode || null, base_url: c.baseUrl || null, gstin: await gstin(), username: c.username || null,
    token_valid_until: session && session.expires > Date.now() ? new Date(session.expires).toISOString() : null };
}

async function gstin() { return e().gstin || String((await getSettings()).company_gstin ?? '').toUpperCase(); }

function publicKey() {
  const c = e();
  let pem = c.publicKey || (c.publicKeyFile ? fs.readFileSync(c.publicKeyFile, 'utf8') : '');
  pem = pem.trim().replace(/\\n/g, '\n');
  if (!pem) throw new IrpError('The e-invoice public key is missing (EINV_PUBLIC_KEY_FILE)', [], [], null, 'config');
  if (!pem.includes('-----BEGIN')) pem = `-----BEGIN PUBLIC KEY-----\n${pem.replace(/\s+/g, '').replace(/(.{64})/g, '$1\n')}\n-----END PUBLIC KEY-----`;
  return pem;
}

export const aesEncrypt = (key: Buffer, plain: Buffer | string) => {
  const c = crypto.createCipheriv('aes-256-ecb', key, null);
  return Buffer.concat([c.update(typeof plain === 'string' ? Buffer.from(plain, 'utf8') : plain), c.final()]).toString('base64');
};
export const aesDecrypt = (key: Buffer, b64: string) => {
  const d = crypto.createDecipheriv('aes-256-ecb', key, null);
  return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]);
};

let session: { token: string; sek: Buffer; expires: number; gstin: string } | null = null;
/** For tests and after a credentials change. */
export function resetIrpSession() { session = null; }

async function call(method: 'GET' | 'POST', path: string, headers: Record<string, string>, body?: any): Promise<any> {
  const c = e();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), c.timeoutMs);
  let res: Response;
  try {
    res = await fetch(c.baseUrl + path, {
      method, signal: ctl.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json', ...c.extraHeaders, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err: any) {
    throw new IrpError(err?.name === 'AbortError' ? 'The e-invoice system did not answer in time. Try again in a minute.' : `Could not reach the e-invoice system (${err?.cause?.code ?? err?.message ?? 'network error'})`, [], [], null, 'network');
  } finally { clearTimeout(timer); }
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { throw new IrpError(`The e-invoice system answered with HTTP ${res.status}: ${text.slice(0, 200) || 'no content'}`, [String(res.status)], [], null, 'network'); }
  return json;
}

/** ErrorDetails can be an array, an object, or a JSON string; normalise to [{ code, message }]. */
function errorsOf(r: any): { code: string; message: string }[] {
  let d = r?.ErrorDetails ?? r?.errorDetails ?? r?.error ?? null;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { d = [{ ErrorCode: '', ErrorMessage: d }]; } }
  const arr = Array.isArray(d) ? d : d ? [d] : [];
  return arr.map((x: any) => ({ code: String(x.ErrorCode ?? x.errorCode ?? x.code ?? ''), message: String(x.ErrorMessage ?? x.errorMessage ?? x.message ?? JSON.stringify(x)) }));
}
const infoOf = (r: any) => { let i = r?.InfoDtls ?? r?.infoDtls ?? null; if (typeof i === 'string') { try { i = JSON.parse(i); } catch { /* keep text */ } } return i; };
const ok = (r: any) => String(r?.Status ?? r?.status) === '1';
const TOKEN_ERRORS = new Set(['1005', '1004', '1007', '1008']); // invalid / expired token or SEK

async function authenticate(force = false) {
  const c = e();
  const g = await gstin();
  if (!irpConfigured()) throw new IrpError('The e-invoice connection is not set up yet. Add the EINV_… values to the .env file (see Settings → e-Invoicing).', [], [], null, 'config');
  if (!g) throw new IrpError('Add your GSTIN in Settings first', [], [], null, 'config');
  if (!force && session && session.gstin === g && session.expires - Date.now() > 2 * 60_000) return session;
  const appKey = crypto.randomBytes(32);
  const inner = Buffer.from(JSON.stringify({ UserName: c.username, Password: c.password, AppKey: appKey.toString('base64'), ForceRefreshAccessToken: force }), 'utf8').toString('base64');
  let data: string;
  try { data = crypto.publicEncrypt({ key: publicKey(), padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(inner, 'utf8')).toString('base64'); }
  catch (err: any) { throw err instanceof IrpError ? err : new IrpError(`The e-invoice public key could not be used: ${err.message}`, [], [], null, 'config'); }
  const r = await call('POST', c.authPath, { client_id: c.clientId, client_secret: c.clientSecret, Gstin: g }, { Data: data });
  if (!ok(r)) {
    const errs = errorsOf(r);
    throw new IrpError(`Sign-in to the e-invoice system failed: ${errs.map((x) => `${x.message}${x.code ? ` (${x.code})` : ''}`).join('; ') || 'no reason given'}`, errs.map((x) => x.code), errs, infoOf(r), 'auth');
  }
  const d = r.Data ?? r.data;
  const sek = aesDecrypt(appKey, d.Sek);
  const exp = Date.parse(String(d.TokenExpiry).replace(' ', 'T') + '+05:30');
  session = { token: d.AuthToken, sek, expires: Number.isFinite(exp) ? exp : Date.now() + 50 * 60_000, gstin: g };
  return session;
}

/** One authenticated, encrypted request; signs in again once if the token or SEK has gone stale. */
async function secure(method: 'GET' | 'POST', path: string, payload?: any, retried = false): Promise<any> {
  const c = e();
  const s = await authenticate();
  const headers = { client_id: c.clientId, client_secret: c.clientSecret, Gstin: s.gstin, user_name: c.username, AuthToken: s.token };
  const r = await call(method, path, headers, payload === undefined ? undefined : { Data: aesEncrypt(s.sek, JSON.stringify(payload)) });
  if (ok(r)) {
    const d = r.Data ?? r.data;
    if (d == null || d === '') return null;
    if (typeof d === 'object') return d; // some GSPs answer in clear
    const plain = aesDecrypt(s.sek, d).toString('utf8');
    try { return JSON.parse(plain); } catch { return plain; }
  }
  const errs = errorsOf(r);
  if (!retried && errs.some((x) => TOKEN_ERRORS.has(x.code))) { await authenticate(true); return secure(method, path, payload, true); }
  throw new IrpError(errs.map((x) => `${x.message}${x.code ? ` (${x.code})` : ''}`).join('; ') || 'The e-invoice system refused the request', errs.map((x) => x.code), errs, infoOf(r));
}

export interface IrnResult { Irn: string; AckNo: string | number; AckDt: string; SignedInvoice?: string; SignedQRCode?: string; Status?: string; EwbNo?: any; CancelDate?: string }

/** Test the credentials: sign in and report the token's validity. */
export async function testIrpConnection() { resetIrpSession(); const s = await authenticate(true); return { ok: true, gstin: s.gstin, token_valid_until: new Date(s.expires).toISOString() }; }

/** Register an invoice. A duplicate (2150) comes back as { duplicate: true, Irn, AckNo, AckDt } so the caller can fetch it. */
export async function generateIrn(payload: any): Promise<IrnResult & { duplicate?: boolean }> {
  try { return await secure('POST', e().invoicePath, payload); }
  catch (err) {
    if (err instanceof IrpError && err.codes.includes('2150')) {
      const info = Array.isArray(err.info) ? err.info.find((x: any) => /DUP/i.test(String(x.InfCd ?? '')))?.Desc ?? err.info[0]?.Desc : err.info?.Desc ?? err.info;
      if (info?.Irn) return { duplicate: true, Irn: info.Irn, AckNo: info.AckNo, AckDt: info.AckDt };
    }
    throw err;
  }
}
export const cancelIrn = (irn: string, reason: string, remark: string) => secure('POST', `${e().invoicePath}/Cancel`, { Irn: irn, CnlRsn: reason, CnlRem: remark }) as Promise<{ Irn: string; CancelDate: string }>;
export const irnDetails = (irn: string) => secure('GET', `${e().invoicePath}/irn/${encodeURIComponent(irn)}`) as Promise<IrnResult>;
export const irnByDocument = (docType: string, docNo: string, docDate: string) =>
  secure('GET', `${e().invoicePath}/irnbydocdetails?doctype=${encodeURIComponent(docType)}&docnum=${encodeURIComponent(docNo)}&docdate=${encodeURIComponent(docDate)}`) as Promise<IrnResult>;

/** GSTIN lookup from the GST system, mapped to the fields of a client. */
export async function gstinDetails(g: string) {
  const d: any = await secure('GET', `${e().gstinPath}/${encodeURIComponent(g.toUpperCase())}`);
  const parts = [d.AddrBno, d.AddrBnm, d.AddrFlno, d.AddrSt].map((x: any) => String(x ?? '').trim()).filter(Boolean);
  return {
    gstin: d.Gstin ?? g, legal_name: d.LegalName ?? null, trade_name: d.TradeName ?? null,
    address: [...parts, d.AddrLoc].filter(Boolean).join(', ') || null,
    city: d.AddrLoc ?? null, pincode: d.AddrPncd ? String(d.AddrPncd) : null, state_code: d.StateCode != null ? String(d.StateCode).padStart(2, '0') : null,
    status: d.Status ?? null, blocked: String(d.BlkStatus ?? '').toUpperCase() === 'B', taxpayer_type: d.TxpType ?? null,
    registered_on: d.DtReg ?? null, deregistered_on: d.DtDReg ?? null, raw: d,
  };
}
