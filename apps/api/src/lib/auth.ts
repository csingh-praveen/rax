import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';

export type Role = 'admin' | 'account_manager' | 'recruiter' | 'hr_ops' | 'finance';
export interface AuthUser { id: number; email: string; name: string; role: Role }

declare module 'fastify' {
  interface FastifyRequest { user?: AuthUser }
}

export const hashPassword = (p: string) => bcrypt.hash(p, 10);
export const checkPassword = (p: string, h: string) => bcrypt.compare(p, h);

export function signUser(u: AuthUser) {
  return jwt.sign({ sub: u.id, email: u.email, name: u.name, role: u.role }, config.jwtSecret, { expiresIn: '12h' });
}

/** Signed, scoped tokens for magic links (contractor timesheet submission, client approval). */
export function signLink(purpose: string, id: number, days = 30) {
  return jwt.sign({ p: purpose, id }, config.jwtSecret, { expiresIn: `${days}d` });
}
export function verifyLink(token: string, purpose: string): number {
  const data = jwt.verify(token, config.jwtSecret) as { p: string; id: number };
  if (data.p !== purpose) throw new Error('wrong link type');
  return data.id;
}

const PUBLIC_PREFIXES = ['/health', '/auth/login', '/public/', '/webhooks/'];

export async function authHook(req: FastifyRequest, reply: FastifyReply) {
  const url = req.url.split('?')[0];
  if (PUBLIC_PREFIXES.some((p) => url === p || url.startsWith(p))) return;
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query as any)?.token;
  if (!token) return reply.code(401).send({ error: 'Not signed in' });
  try {
    const d = jwt.verify(token, config.jwtSecret) as any;
    if (!d.sub) throw new Error('bad token');
    req.user = { id: Number(d.sub), email: d.email, name: d.name, role: d.role };
  } catch {
    return reply.code(401).send({ error: 'Session expired' });
  }
}

/** preHandler that allows only the listed roles (admin always allowed). */
export const roles = (...allowed: Role[]) => async (req: FastifyRequest, reply: FastifyReply) => {
  const r = req.user?.role;
  if (r === 'admin' || (r && allowed.includes(r))) return;
  return reply.code(403).send({ error: 'Your role cannot do this' });
};

export const FINANCE: Role[] = ['finance', 'account_manager'];
export const DELIVERY: Role[] = ['hr_ops', 'account_manager', 'finance', 'recruiter'];
export const RECRUITING: Role[] = ['recruiter', 'account_manager', 'hr_ops'];
