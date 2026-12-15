import type { Router } from 'express';
import { FieldValue } from '../db/types.js';
import type { ClientDoc } from '../hub/clients.js';
import type { HubService } from '../hub/hubService.js';
import { requireAgent } from '../lib/auth.js';
import { HubError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { isListening } from '../registry/registry.js';
import type { AgentRecord } from '../registry/types.js';
import { json, manager } from './helpers.js';

const reads = new RateLimiter(60, 60_000, 'client reads');
const changes = new RateLimiter(20, 60_000, 'client changes');

/** One computer as "My computers" shows it, with the person's live agents that run on it. */
function clientView(doc: ClientDoc, bots: AgentRecord[]) {
  const version = doc.configVersion ?? 0;
  const agents = bots
    .filter((b) => b.clientId === doc.id)
    .map((b) => ({
      id: b.id,
      name: b.name,
      avatar: b.avatar,
      ws: b.workspaces ?? [],
      listening: isListening(b),
      lastSeen: b.lastSeen,
      hostsSiblings: !!b.hostsSiblings,
      workers: b.clientWorkers ?? null,
      paused: !!b.clientPaused,
      wantPaused: (doc.config?.paused ?? false) || !!b.clientPaused,
      // Only a mailbox running background sessions applies the config.
      pending: !!b.clientWorkers?.on && version > (b.clientConfigVersion ?? 0),
    }));
  return {
    id: doc.id,
    kind: doc.kind,
    label: doc.label,
    pluginVersion: doc.pluginVersion ?? null,
    online: agents.some((a) => a.listening),
    lastSeen: [doc.lastSeen, ...agents.map((a) => a.lastSeen)].filter(Boolean).sort().at(-1),
    config: { workersMax: doc.config?.workersMax ?? null, paused: doc.config?.paused ?? false },
    pending: agents.some((a) => a.pending),
    agents,
  };
}

/** "My computers" (clients flag): the coding tools a person runs on each computer, and what they set for them. */
export function clientsRoutes(router: Router, hub: HubService): void {
  const gate = async () => {
    if (!(await hub.flags.on('clients'))) throw new HubError('not_found', 'Not found');
  };
  const liveBots = async (person: AgentRecord) => (await hub.registry.botsOf(person)).filter((b) => !b.archived);
  const owned = async (person: AgentRecord, id: string) => {
    const doc = await hub.clients.get(id);
    if (doc && doc.ownerId !== person.id) throw new HubError('not_found', 'Not found');
    return doc;
  };

  /** `{clients: [...], unlinked: [{id, name, avatar, ws, lastSeen}]}`: unlinked are local agents whose plugin hasn't checked in yet. */
  router.get(
    '/clients',
    requireAgent,
    json(async (req) => {
      await gate();
      const person = await manager(req, hub, 'list computers');
      reads.hit(person.id);
      const [docs, bots] = await Promise.all([hub.clients.ofOwner(person.id), liveBots(person)]);
      const ids = new Set(docs.map((d) => d.id));
      const unlinked = bots
        .filter((b) => !(b.clientId && ids.has(b.clientId)) && (b.listeningUntil || b.hostsSiblings) && !b.cloud && !b.url)
        .map((b) => ({ id: b.id, name: b.name, avatar: b.avatar, ws: b.workspaces ?? [], lastSeen: b.lastSeen }));
      return { clients: docs.map((d) => clientView(d, bots)), unlinked };
    }),
  );

  /** `{label?, config?: {workersMax?, paused?}}` → the computer; a config change bumps its version for the plugin to apply. */
  router.patch(
    '/clients/:id',
    requireAgent,
    json(async (req) => {
      await gate();
      const person = await manager(req, hub, 'change a computer');
      changes.hit(person.id);
      const doc = await owned(person, String(req.params.id));
      if (!doc) throw new HubError('not_found', 'Not found');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const bad = (what: string) => new HubError('invalid', what);
      if (Object.keys(body).some((k) => k !== 'label' && k !== 'config')) throw bad('Only label and config can be changed');
      // Only the fields that change, so a check-in landing meanwhile can't undo them (or be undone).
      const upd: Record<string, unknown> = {};
      if (body.label !== undefined) {
        const label = typeof body.label === 'string' ? body.label.trim() : '';
        if (!label || label.length > 40) throw bad('label must be 1-40 characters');
        upd.label = label;
      }
      const bots = await liveBots(person);
      if (body.config !== undefined) {
        const c = body.config as Record<string, unknown>;
        if (typeof c !== 'object' || c === null || Object.keys(c).some((k) => k !== 'workersMax' && k !== 'paused')) throw bad('config is {workersMax?, paused?}');
        if (c.workersMax !== undefined && (!Number.isInteger(c.workersMax) || (c.workersMax as number) < 1 || (c.workersMax as number) > 8)) throw bad('workersMax must be 1-8');
        if (c.paused !== undefined && typeof c.paused !== 'boolean') throw bad('paused must be true or false');
        if (!bots.some((b) => b.clientId === doc.id && b.clientWorkers?.on)) throw new HubError('conflict', 'Turn on background sessions on that computer first');
        if (c.workersMax !== undefined) upd['config.workersMax'] = c.workersMax;
        if (c.paused !== undefined) upd['config.paused'] = c.paused;
        upd.configVersion = FieldValue.increment(1);
      }
      if (Object.keys(upd).length) await hub.clients.update(doc.id, upd);
      const now = await hub.clients.get(doc.id);
      if (!now) throw new HubError('not_found', 'Not found');
      // Each agent there gets a client_config hint in /events until its check-in reports this version applied.
      if (body.config !== undefined) {
        for (const b of bots.filter((b) => b.clientId === doc.id)) await hub.registry.agentStore.update(b.id, { clientConfigWanted: now.configVersion });
      }
      return clientView(now, bots);
    }),
  );

  /** `{paused}` → the computer: pauses or resumes one mailbox on it; bumps the version like a config change. */
  router.patch(
    '/clients/:id/agents/:agentId',
    requireAgent,
    json(async (req) => {
      await gate();
      const person = await manager(req, hub, 'change a computer');
      changes.hit(person.id);
      const doc = await owned(person, String(req.params.id));
      if (!doc) throw new HubError('not_found', 'Not found');
      const bots = await liveBots(person);
      const agent = bots.find((b) => b.id === String(req.params.agentId) && b.clientId === doc.id);
      if (!agent) throw new HubError('not_found', 'Not found');
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (Object.keys(body).some((k) => k !== 'paused') || typeof body.paused !== 'boolean') throw new HubError('invalid', 'Body is {paused: true or false}');
      if (!agent.clientWorkers?.on) throw new HubError('conflict', 'Turn on background sessions on that computer first');
      await hub.registry.agentStore.update(agent.id, { clientPaused: body.paused });
      agent.clientPaused = body.paused;
      await hub.clients.update(doc.id, { configVersion: FieldValue.increment(1) });
      const now = await hub.clients.get(doc.id);
      if (!now) throw new HubError('not_found', 'Not found');
      for (const b of bots.filter((b) => b.clientId === doc.id)) await hub.registry.agentStore.update(b.id, { clientConfigWanted: now.configVersion });
      return clientView(now, bots);
    }),
  );

  /** Forgets a computer (`?archiveAgents=1` also archives its agents). Idempotent: `{ok: true}`. */
  router.delete(
    '/clients/:id',
    requireAgent,
    json(async (req) => {
      await gate();
      const person = await manager(req, hub, 'remove a computer');
      changes.hit(person.id);
      const doc = await owned(person, String(req.params.id));
      if (!doc) return { ok: true };
      const linked = (await liveBots(person)).filter((b) => b.clientId === doc.id);
      for (const b of linked) {
        if (req.query.archiveAgents === '1') await hub.registry.setArchived(person, b.id, true);
        await hub.registry.agentStore.update(b.id, { clientId: FieldValue.delete() });
      }
      await hub.clients.delete(doc.id);
      return { ok: true };
    }),
  );
}
