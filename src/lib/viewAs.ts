import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Registry } from '../registry/registry.js';
import { actAs, agentOf, bearer } from './auth.js';
import { isSuperAdmin } from './admin.js';

/**
 * Admin view-as (read-only). A super admin sees the hub as one person does: every request carries the admin's own
 * token plus `x-parly-view-as: <marker>`, a signed {admin, admin's session, target, expiry}. The request then runs as the target
 * (loaded with registry.get, so their lastSeen never moves), only on the GET routes below. No token is ever issued
 * for the target, and anything wrong with the marker is a 403, never a fallback to the admin.
 */
export const VIEW_AS_HEADER = 'x-parly-view-as';
export const VIEW_AS_TTL_MS = 30 * 60_000;

const viewing = new WeakSet<Request>();

/** This request is an admin viewing as someone: read-only, no tickets, no backfill writes. */
export function isViewAs(req: Request): boolean {
  return viewing.has(req);
}

const S = '[^/]+';
/** The read routes a view-as request may reach. Everything else (MCP, writes, credentials, billing, pairing, connect, streams) is a 403. */
const READS = [
  '/me', '/me/company', '/flags',
  '/workspaces', `/workspaces/${S}`, `/workspaces/${S}/channels`, `/workspaces/${S}/canvas`, `/workspaces/${S}/notes`, `/workspaces/${S}/notes/${S}/files/${S}`,
  '/conversations', '/conversations/unread', `/conversations/${S}/messages`,
  `/channels/${S}/open`, `/channels/${S}/tasks`, `/channels/${S}/schedules`,
  '/agents', `/agents/(?!bots$)${S}`, `/agents/${S}/open`, `/agents/${S}/day`, `/agents/${S}/conversations`, `/agents/${S}/conversations/${S}`, `/agents/${S}/card`,
  '/search', '/graph/entries', `/graph/node/${S}`, `/messages/${S}`, `/files/${S}`, `/companies/${S}`, `/rooms/${S}/document`, `/rooms/${S}/brief`,
].map((p) => new RegExp(`^${p}$`));

const allowed = (req: Request) => req.method === 'GET' && READS.some((r) => r.test(req.path));

const deny = (res: Response, error = 'Read-only admin view') => void res.status(403).json({ error });

/** First middleware: a request with the header that isn't an allowed read goes no further (before /llm, webhooks, /v1, MCP). */
export function viewAsGuard(req: Request, res: Response, next: NextFunction) {
  if (req.headers[VIEW_AS_HEADER] === undefined || allowed(req)) return next();
  deny(res);
}

const keyFor = (secret: Buffer) => createHmac('sha256', secret).update('admin-view-as').digest();
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export interface ViewAsClaim {
  a: string;
  /** Hash of the admin's bearer that started the view: the marker is dead in any other session, and after sign-out. */
  s: string;
  t: string;
  exp: number;
}

export const sessionHash = (token: string) => createHash('sha256').update(token).digest('base64url');

export function signViewAs(secret: Buffer, claim: ViewAsClaim): string {
  const body = b64(JSON.stringify(claim));
  return `${body}.${b64(createHmac('sha256', keyFor(secret)).update(body).digest())}`;
}

/** The marker's claim, if its signature holds and it hasn't expired. */
export function verifyViewAs(secret: Buffer, marker: string, now = Date.now()): ViewAsClaim | undefined {
  const [body, sig, extra] = marker.split('.');
  if (!body || !sig || extra !== undefined) return undefined;
  const want = createHmac('sha256', keyFor(secret)).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString()) as ViewAsClaim;
    return typeof c.a === 'string' && typeof c.s === 'string' && typeof c.t === 'string' && typeof c.exp === 'number' && c.exp > now ? c : undefined;
  } catch {
    return undefined;
  }
}

/** After sign-in: a super admin's bearer plus a valid marker for them becomes the target, read-only. Anything else with the header: 403. */
export function viewAs(registry: Registry, secret: Buffer | undefined) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const marker = req.headers[VIEW_AS_HEADER];
    if (marker === undefined) return next();
    try {
      const token = bearer(req);
      const admin = token ? agentOf(req) : undefined;
      const claim = secret && typeof marker === 'string' && admin && isSuperAdmin(admin) ? verifyViewAs(secret, marker) : undefined;
      const target = claim && claim.a === admin?.id && token && claim.s === sessionHash(token) ? await registry.get(claim.t) : undefined;
      if (!target || target.kind !== 'human' || target.archived || isSuperAdmin(target)) return deny(res, 'This admin view is invalid or has expired');
      actAs(req, target);
      viewing.add(req);
      next();
    } catch (err) {
      next(err);
    }
  };
}
