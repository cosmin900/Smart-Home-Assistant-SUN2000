import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db/index.js';
import { sessions, users } from './db/schema.js';

export const SESSION_COOKIE = 'hub_session';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export interface AuthedUser {
  id: number;
  username: string;
  role: 'admin' | 'viewer';
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthedUser;
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(db: Db, userId: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  return token;
}

export async function destroySession(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function userForToken(db: Db, token: string | undefined): Promise<AuthedUser | null> {
  if (!token) return null;
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      role: users.role,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, Date.now())))
    .limit(1);
  if (rows.length === 0) return null;
  const u = rows[0];
  return { id: u.id, username: u.username, role: u.role === 'admin' ? 'admin' : 'viewer' };
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS / 1000,
    // LAN-first deployment (plain HTTP). If the hub is put behind a TLS
    // reverse proxy, flip this via a future config flag.
    secure: false,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

/** preHandler factory: resolves the session cookie into req.user (never rejects). */
export function attachUser(db: Db) {
  return async (req: FastifyRequest): Promise<void> => {
    const token = (req.cookies as Record<string, string | undefined>)[SESSION_COOKIE];
    req.user = (await userForToken(db, token)) ?? undefined;
  };
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) {
    await reply.status(401).send({ error: 'unauthorized' });
  }
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) {
    await reply.status(401).send({ error: 'unauthorized' });
    return;
  }
  if (req.user.role !== 'admin') {
    await reply.status(403).send({ error: 'admin required' });
  }
}
