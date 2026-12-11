/**
 * A stand-in for the GST e-invoice system (IRP) that speaks the same protocol: RSA-encrypted sign-in,
 * an AES-256-ECB session key, encrypted requests and answers, duplicate (2150) handling, cancel within 24 hours,
 * IRN by document and GSTIN lookup. Lets the connection be tested end to end without real credentials.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const aesE = (key: Buffer, s: string) => { const c = crypto.createCipheriv('aes-256-ecb', key, null); return Buffer.concat([c.update(s, 'utf8'), c.final()]).toString('base64'); };
const aesEB = (key: Buffer, b: Buffer) => { const c = crypto.createCipheriv('aes-256-ecb', key, null); return Buffer.concat([c.update(b), c.final()]).toString('base64'); };
const aesD = (key: Buffer, b64: string) => { const d = crypto.createDecipheriv('aes-256-ecb', key, null); return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]).toString('utf8'); };
const b64url = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
const istNow = () => new Date(Date.now() + 5.5 * 36e5).toISOString().replace('T', ' ').slice(0, 19);

export async function startMockIrp(opts: { clientId: string; clientSecret: string; username: string; password: string; gstin: string }) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const tokens = new Map<string, Buffer>(); // AuthToken -> SEK
  const byDoc = new Map<string, any>();      // "Typ|No|Dt" -> registration
  const byIrn = new Map<string, any>();
  const state = { calls: [] as string[], expireNextToken: false, failNext: null as null | { code: string; message: string }, ackSeq: 112610000000001, lastPayload: null as any };

  const send = (res: http.ServerResponse, body: any) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const fail = (res: http.ServerResponse, code: string, message: string, info: any = null) => send(res, { Status: 0, Data: null, ErrorDetails: [{ ErrorCode: code, ErrorMessage: message }], InfoDtls: info });

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    const url = new URL(req.url!, 'http://x');
    const h = req.headers;
    state.calls.push(`${req.method} ${url.pathname}`);
    if (h.client_id !== opts.clientId || h.client_secret !== opts.clientSecret) return fail(res, '1010', 'Invalid Client-ID/Client-Secret');
    if (String(h.gstin).toUpperCase() !== opts.gstin) return fail(res, '1011', 'GSTIN not registered for this client id');

    if (url.pathname === '/eivital/v1.04/auth') {
      const inner = JSON.parse(Buffer.from(crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(body.Data, 'base64')).toString('utf8'), 'base64').toString('utf8'));
      if (inner.UserName !== opts.username || inner.Password !== opts.password) return fail(res, '1005', 'Invalid user name or password');
      const appKey = Buffer.from(inner.AppKey, 'base64');
      const sek = crypto.randomBytes(32); const token = crypto.randomBytes(12).toString('hex');
      tokens.set(token, sek);
      return send(res, { Status: 1, Data: { ClientId: opts.clientId, UserName: opts.username, AuthToken: token, Sek: aesEB(appKey, sek), TokenExpiry: new Date(Date.now() + 5.5 * 36e5 + 60 * 60_000).toISOString().replace('T', ' ').slice(0, 19) }, ErrorDetails: null, InfoDtls: null });
    }

    const sek = tokens.get(String(h.authtoken));
    if (!sek || h.user_name !== opts.username) return fail(res, '1005', 'Invalid Token');
    if (state.expireNextToken) { state.expireNextToken = false; tokens.delete(String(h.authtoken)); return fail(res, '1005', 'Invalid Token'); }
    if (state.failNext) { const f = state.failNext; state.failNext = null; return fail(res, f.code, f.message); }
    const data = body?.Data ? JSON.parse(aesD(sek, body.Data)) : null;
    const reply = (d: any) => send(res, { Status: 1, Data: aesE(sek, JSON.stringify(d)), ErrorDetails: null, InfoDtls: null });

    if (req.method === 'POST' && url.pathname === '/eicore/v1.03/Invoice') {
      state.lastPayload = data;
      if (data.SellerDtls?.Gstin !== opts.gstin) return fail(res, '2211', 'Supplier GSTIN does not match the token');
      const key = `${data.DocDtls.Typ}|${data.DocDtls.No}|${data.DocDtls.Dt}`;
      const prev = byDoc.get(key);
      if (prev) return fail(res, '2150', 'Duplicate IRN', [{ InfCd: 'DUPIRN', Desc: { AckNo: prev.AckNo, AckDt: prev.AckDt, Irn: prev.Irn } }]);
      const Irn = crypto.createHash('sha256').update(`${opts.gstin}${data.DocDtls.Typ}${data.DocDtls.No}`).digest('hex');
      const AckDt = istNow();
      const qr = { SellerGstin: opts.gstin, BuyerGstin: data.BuyerDtls.Gstin, DocNo: data.DocDtls.No, DocTyp: data.DocDtls.Typ, DocDt: data.DocDtls.Dt, TotInvVal: data.ValDtls.TotInvVal, ItemCnt: data.ItemList.length, MainHsnCode: data.ItemList[0].HsnCd, Irn, IrnDt: AckDt };
      const r = { AckNo: state.ackSeq++, AckDt, Irn, SignedInvoice: `${b64url({ alg: 'RS256' })}.${b64url({ data: JSON.stringify(data), iss: 'NIC Sandbox' })}.sig`, SignedQRCode: `${b64url({ alg: 'RS256' })}.${b64url({ data: JSON.stringify(qr), iss: 'NIC Sandbox' })}.sig`, Status: 'ACT', EwbNo: null, EwbDt: null, EwbValidTill: null, Remarks: null };
      byDoc.set(key, r); byIrn.set(Irn, { ...r, key });
      return reply(r);
    }
    if (req.method === 'POST' && url.pathname === '/eicore/v1.03/Invoice/Cancel') {
      const r = byIrn.get(data.Irn);
      if (!r || r.Status === 'CNL') return fail(res, '9999', 'Invoice is not active');
      r.Status = 'CNL'; byDoc.delete(r.key);
      return reply({ Irn: data.Irn, CancelDate: istNow() });
    }
    if (req.method === 'GET' && url.pathname === '/eicore/v1.03/Invoice/irnbydocdetails') {
      const r = byDoc.get(`${url.searchParams.get('doctype')}|${url.searchParams.get('docnum')}|${url.searchParams.get('docdate')}`);
      return r ? reply(r) : fail(res, '2283', 'IRN details are not found');
    }
    if (req.method === 'GET' && url.pathname.startsWith('/eivital/v1.03/Master/gstin/')) {
      const g = decodeURIComponent(url.pathname.split('/').pop()!);
      if (g !== '27AAACG2222C1ZC') return fail(res, '3001', 'Requested data is not available');
      return reply({ Gstin: g, TradeName: 'GLOBEX', LegalName: 'GLOBEX RETAIL PRIVATE LIMITED', AddrBnm: 'G Block', AddrBno: 'C-66', AddrFlno: '', AddrSt: 'Bandra Kurla Complex', AddrLoc: 'Mumbai', StateCode: 27, AddrPncd: 400051, TxpType: 'REG', Status: 'ACT', BlkStatus: 'U', DtReg: '2017-07-01', DtDReg: null });
    }
    fail(res, '404', `No such API: ${req.method} ${url.pathname}`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as any).port;
  return { url: `http://127.0.0.1:${port}`, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), state, stop: () => new Promise<void>((r) => server.close(() => r())) };
}
