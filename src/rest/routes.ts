import { appsRoutes } from './apps.js';
import { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { accountRoutes } from './account.js';
import { companiesRoutes } from './companies.js';
import { triggersRoutes } from './triggers.js';
import { skillsRoutes } from './skills.js';
import { agentsRoutes } from './agents.js';
import { clientsRoutes } from './clients.js';
import { workspacesRoutes } from './workspaces.js';
import { conversationsRoutes } from './conversations.js';
import { integrationsRoutes } from './integrations.js';
import { agentOf } from '../lib/auth.js';

/**
 * Seat Hook 4, REST side (mcp/server.ts SEAT_FREE is the MCP side): every write a member makes takes a seat, except these.
 * Matched against "METHOD /path". Requests with no signed-in agent (/tick, /hooks, /pairings/redeem, sign-in) never count.
 * A write on a path seatArgs can't place (a new top-level kind) bills nothing: classify it here or in seatArgs.
 */
const REST_SEAT_FREE: RegExp[] = [
  /^POST \/auth\//, // signing in and out
  /^\w+ \/me\//, // the caller's own account: vouchers, linked apps and chat accounts, personal skills and triggers
  /^\w+ \/companies(\/|$)|^\w+ \/workspaces\/[^/]+\/(billing\/|(voucher|cancel)$)/, // workspace billing (payg cap, checkout, portal, voucher, cancel), keyed by the workspace id: a read-only workspace re-subscribes or redeems a voucher here (§10)
  /^POST \/(github|slack)\/oauth\/complete$|^POST \/github\/token$|^POST \/(telegram\/link(\/code)?|slack\/link)$/, // linking a personal account
  /^POST \/events\/stream\/ticket$|^POST \/conversations\/[^/]+\/read$/, // reads sent as POST
  /^POST \/conversations\/[^/]+\/messages$|^POST \/messages\/[^/]+\/reply$/, // Hook 1 (chatService.post) bills these, DMs included
  /^POST \/(workspaces|rooms)$|^POST \/(workspaces|channels)\/[^/]+\/join$/, // creating (a room is a workspace) or joining: no work done there yet
  /^DELETE \/(workspaces|channels)\/[^/]+\/members\/[^/]+$|^DELETE \/workspaces\/[^/]+\/invites\/[^/]+$/, // leaving, removing someone
  /^PUT \/workspaces\/[^/]+\/archived$|^POST \/workspaces\/[^/]+\/transfer$/, // archiving, handing it to a new owner (allowed while read-only, §10)
  /^\w+ \/agents(\/(?!cloud$)|$)|^POST \/(routines|pairings(\/redeem)?)$/, // the caller's own agents (bots, tokens, avatars, their schedules, triggers, skills): an agent bills when it works in a workspace. Not /agents/cloud: it can add the agent to a team (seatArgs)
  /^POST \/(github|slack)\/install$/, // returns an install URL; linking it to a channel (/channels/:id/slack) bills
  /^POST \/tick$|^POST \/hooks\//, // the secret-guarded sweep, and inbound webhooks (Hook 1 skips webhook messages)
  /^POST \/files(\/|$)/, // an upload is in no workspace until a message (Hook 1) or a note attaches it, and those bill
];

/** The workspace a write touched, from its path (looked up before the write, so deletes resolve too); undefined bills nothing: a DM, or a path it cannot place. */
async function seatArgs(hub: HubService, path: string, body: Record<string, unknown> = {}): Promise<Record<string, string> | undefined> {
  const [, segment = '', raw = ''] = path.split('/');
  const kind = segment.toLowerCase(); // Express matches routes ignoring case
  const id = decodeURIComponent(raw);
  if (!id) return undefined;
  // POST /agents/cloud into a team bills that team, as MCP manage_agent create does; with no team it bills nothing.
  if (kind === 'agents') return typeof body.workspaceId === 'string' ? { workspace: body.workspaceId } : typeof body.channelId === 'string' ? { channel: body.channelId } : undefined;
  if (kind === 'workspaces' || kind === 'rooms') return { workspace: id };
  if (kind === 'channels') return { channel: id };
  if (kind === 'schedules' || kind === 'webhooks') {
    const channel = (await (kind === 'schedules' ? hub.schedules : hub.webhooks).get(id))?.channelId;
    return channel ? { channel } : undefined;
  }
  if (kind !== 'conversations') return undefined; // unclassified: bills nothing (see REST_SEAT_FREE)
  const [type, channel] = id.split(':');
  return (type === 'channel' || type === 'thread') && channel ? { channel } : undefined;
}

/**
 * Plain REST API: registration for non-MCP clients, and a read API for dashboards.
 * The directory shows public agents, plus everyone in the caller's workspaces when a bearer token is sent.
 * Tasks are only visible to the agents involved.
 */
export function restRouter(hub: HubService, stream: { sealingKey?: Buffer; publicUrl?: string; webUrl?: string } = {}): Router {
  const router = Router();
  // One choke point for every route below: a successful write by a member activates their seat (seat plans).
  router.use(async (req, res, next) => {
    const agent = agentOf(req);
    // Express also ignores case and a trailing slash, so match as it does: /Agents/cloud/ is /agents/cloud.
    const path = req.path.replace(/\/+$/, '');
    if (agent && /^(POST|PUT|PATCH|DELETE)$/.test(req.method) && !REST_SEAT_FREE.some((r) => r.test(`${req.method} ${path.toLowerCase()}`))) {
      const args = await seatArgs(hub, path, req.body ?? {}).catch(() => undefined);
      if (args) {
        try {
          await hub.writableIn(agent, args);
        } catch (err) {
          return next(err);
        }
      }
      if (args) res.on('finish', () => void (res.statusCode < 400 && hub.activeIn(agent, args).catch(console.error)));
    }
    next();
  });
  // In this order: Express matches routes as they were added (/agents/bots before /agents/:id).
  accountRoutes(router, hub);
  companiesRoutes(router, hub);
  appsRoutes(router, hub);
  triggersRoutes(router, hub);
  skillsRoutes(router, hub);
  agentsRoutes(router, hub);
  clientsRoutes(router, hub);
  workspacesRoutes(router, hub);
  conversationsRoutes(router, hub, stream);
  integrationsRoutes(router, hub);
  return router;
}
