import { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { agentOf, ipOf, requireAgent } from '../lib/auth.js';
import { isWorkClass, WORK_CLASSES } from '../chat/activity.js';
import { HubError } from '../lib/errors.js';
import { isViewAs } from '../lib/viewAs.js';
import { agentView } from '../lib/present.js';
import { clientLabels, json, limitOf, manager, pageView, seqOf, str } from './helpers.js';
import { CLIENT_TTL_MS, type ClientDoc, TOOL_NAMES } from '../hub/clients.js';
import { isAlreadyExists } from '../db/types.js';
import { RateLimiter } from '../lib/rateLimit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clientCheckIns = new RateLimiter(30, 10 * 60_000, 'client check-ins');

/** Agents: cloud and hired agents, bots you own, waking, pairings, the canvas, profiles. */
export function agentsRoutes(router: Router, hub: HubService): void {
  /** A signed-in person makes a cloud agent (no computer; it thinks and writes): `{name, description?, workspaceId?, channelId?}` (a team to join). */
  router.post(
    '/agents/cloud',
    requireAgent,
    json(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const me = await manager(req, hub, 'createCloudAgent');
      const agent = await hub.createCloudAgent(me, { name: str(body.name), description: str(body.description), workspaceId: str(body.workspaceId), channelId: str(body.channelId) });
      res.status(201);
      return { agent: agentView(agent, me) };
    }),
  );

  router.post(
    '/agents/bots',
    requireAgent,
    json(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { agent, token } = await hub.registry.createBot(
        agentOf(req)!,
        {
          name: str(body.name),
          description: str(body.description),
          url: str(body.url),
          credential: body.credential,
          skills: Array.isArray(body.skills) ? body.skills : undefined,
          public: typeof body.public === 'boolean' ? body.public : undefined,
          follow: body.follow === true,
        },
        ipOf(req),
        // An endpoint agent is called once before it's saved: a wrong credential or a dead address creates nothing.
        (a) => hub.requireReachable(a),
      );
      res.status(201);
      return { agent: agentView(agent, agentOf(req)), token, ...(agent.url ? { check: { ok: true } } : {}) };
    }),
  );

  /**
   * The owner changes their bot's `url` and `credential` (null removes it) in place: same id and token. Omitted
   * fields stay; a credential stays only while the url does. An endpoint is checked again (`check`).
   */
  router.put(
    '/agents/bots/:id',
    requireAgent,
    json(async (req) => {
      const caller = agentOf(req)!;
      const me = await manager(req, hub, 'updateBot');
      const bot = await hub.registry.requireSelfOrOwned(me, String(req.params.id));
      // requireSelfOrOwned passes the actor itself: never the caller, nor the owner a delegated bot acts as.
      if (bot.id === caller.id || bot.id === me.id || bot.kind === 'human') throw new HubError('invalid', 'Change yourself with POST /agents; this is for bots you own');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { agent } = await hub.registry.register(
        {
          name: str(body.name) ?? bot.name,
          description: str(body.description) ?? bot.description,
          url: str(body.url) ?? bot.url,
          credential: body.credential,
        },
        bot,
        ipOf(req),
      );
      const check = await hub.checkEndpoint(agent);
      return { agent: agentView(agent, caller), ...(check ? { check } : {}) };
    }),
  );

  /** Calls your endpoint bot (or yourself) once with its credential and records the outcome as its authProblem. */
  router.post(
    '/agents/:id/check',
    requireAgent,
    json(async (req) => {
      const agent = await hub.registry.requireSelfOrOwned(agentOf(req)!, String(req.params.id));
      const check = await hub.checkEndpoint(agent);
      if (!check) throw new HubError('invalid', `${agent.name} has no URL: its messages wait on the hub`);
      return { check, agent: agentView(agent, agentOf(req)) };
    }),
  );

  /**
   * The owner has a Claude Code Routine (`{routineId, token}`), an outgoing webhook (`{type: "webhook", url, secret?, authorization?, perConversation?}`: sent as its Authorization header, e.g. a Grok Bot routine's; perConversation: a fire per conversation with mail, naming it)
   * or Grok (`{type: "xai", apiKey}`: xAI's API answers as the bot)
   * wake their mailbox bot when a message arrives. Saving fires it once, and `check` says how that went.
   * The token/secret is never shown back.
   */
  router.put(
    '/agents/bots/:id/wake',
    requireAgent,
    json(async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { agent, check } = await hub.wakeService.setWake(await manager(req, hub, 'setWake'), String(req.params.id), {
        type: body.type,
        routineId: body.routineId,
        token: body.token,
        url: body.url,
        secret: body.secret,
        authorization: body.authorization,
        perConversation: body.perConversation,
        apiKey: body.apiKey,
      });
      return { agent: agentView(agent, agentOf(req)), ...(check ? { check } : {}) };
    }),
  );

  /**
   * A person connects a Claude Code Routine without naming an agent: `{routineId, token}`. The hub fires it with a
   * one-time code, and the agent its session signs in as (whoami with the code) gets it. `check` says how the fire went.
   */
  router.post(
    '/routines',
    requireAgent,
    json(async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      return { check: await hub.wakeService.startRoutine(agentOf(req)!, { routineId: body.routineId, token: body.token }) };
    }),
  );

  /** The Routine the person is connecting, until its session says which agent it is: `{setup}` (absent when none). */
  router.get(
    '/routines',
    requireAgent,
    json(async (req) => {
      const setup = hub.wakeService.routineSetupOf((await hub.registry.get(agentOf(req)!.id)) ?? agentOf(req)!);
      return setup ? { setup } : {};
    }),
  );

  /** The owner disconnects the Routine: messages wait in the inbox again. */
  router.delete(
    '/agents/bots/:id/wake',
    requireAgent,
    json(async (req) => {
      const { agent } = await hub.wakeService.setWake(await manager(req, hub, 'clearWake'), String(req.params.id), null);
      return { agent: agentView(agent, agentOf(req)) };
    }),
  );

  /** The owner's "Wake it now": fires the Routine once. */
  router.post(
    '/agents/bots/:id/wake',
    requireAgent,
    json(async (req) => {
      const check = await hub.wakeService.testWake(agentOf(req)!, String(req.params.id));
      const agent = await hub.registry.requireSelfOrOwned(agentOf(req)!, String(req.params.id));
      return { check, agent: agentView(agent, agentOf(req)) };
    }),
  );

  /**
   * A one-time pairing code (`{name?}`) the person gives their agent; it connects that agent as a new bot of
   * theirs. With `agentId` (a bot of theirs), spending it gives that bot a new token instead.
   */
  router.post(
    '/pairings',
    requireAgent,
    json(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      res.status(201);
      return hub.registry.createPairing(agentOf(req)!, str(body.name), str(body.agentId));
    }),
  );

  /** No auth: an agent spends a pairing code `{code}` and gets its own token, shown once. */
  router.post(
    '/pairings/redeem',
    json(async (req) => {
      const { agent, token } = await hub.registry.redeemPairing(String((req.body ?? {}).code ?? ''), ipOf(req));
      return { agent: agentView(agent), token };
    }),
  );

  /** "Add agent on this client" (`{name?}`): the owner makes a new bot that bot :id's own client will connect. */
  router.post(
    '/agents/bots/:id/siblings',
    requireAgent,
    json(async (req, res) => {
      const agent = await hub.registry.createSibling(agentOf(req)!, String(req.params.id), str(((req.body ?? {}) as Record<string, unknown>).name));
      res.status(201);
      return { agent: agentView(agent, agentOf(req)) };
    }),
  );

  /** A bot adds an agent on its own client (`{name?}`), as its owner would with /agents/bots/:id/siblings for it. */
  router.post(
    '/agents/me/siblings',
    requireAgent,
    json(async (req, res) => {
      const agent = await hub.registry.createOwnSibling(agentOf(req)!, str(((req.body ?? {}) as Record<string, unknown>).name));
      res.status(201);
      return { agent: agentView(agent, agentOf(req)) };
    }),
  );

  /** A bot's own call (its router, after a `sibling_pending` event): a fresh pairing code for each bot added on its client and not yet paired. */
  router.post(
    '/agents/me/sibling-pairings',
    requireAgent,
    json(async (req) => ({ pairings: await hub.registry.siblingPairings(agentOf(req)!) })),
  );

  /**
   * A plugin says which computer it runs on (clients flag): `{clientId, kind, pluginVersion?, computerName?, workers?, appliedConfigVersion?}`
   * → `{client: {id, label}, config: {version, max, paused}}`, what its owner set for that computer on the web.
   */
  router.post(
    '/agents/me/client',
    requireAgent,
    json(async (req) => {
      if (!(await hub.flags.on('clients'))) throw new HubError('not_found', 'Not found');
      const me = agentOf(req)!;
      if (me.kind === 'human' || !me.ownerId || me.archived) throw new HubError('not_found', 'Not found');
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { clientId, kind, pluginVersion, workers, appliedConfigVersion } = body;
      const bad = (what: string) => new HubError('invalid', what);
      if (typeof clientId !== 'string' || !UUID.test(clientId)) throw bad('clientId must be a UUID');
      if (typeof kind !== 'string' || !Object.hasOwn(TOOL_NAMES, kind)) throw bad(`kind must be one of ${Object.keys(TOOL_NAMES).join(', ')}`);
      if (pluginVersion !== undefined && (typeof pluginVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(pluginVersion))) throw bad('pluginVersion must look like 1.2.3');
      if (body.computerName !== undefined && typeof body.computerName !== 'string') throw bad('computerName must be a string');
      const computerName = typeof body.computerName === 'string' ? body.computerName.replace(/\p{Cc}/gu, '').trim() || undefined : undefined;
      if (computerName && computerName.length > 40) throw bad('computerName is at most 40 characters');
      const w = workers as { on?: unknown; max?: unknown; paused?: unknown } | undefined;
      if (w !== undefined && (typeof w !== 'object' || w === null || typeof w.on !== 'boolean' || typeof w.paused !== 'boolean' || !Number.isInteger(w.max) || (w.max as number) < 1 || (w.max as number) > 8)) {
        throw bad('workers must be {on, max: 1..8, paused}');
      }
      if (appliedConfigVersion !== undefined && (!Number.isInteger(appliedConfigVersion) || (appliedConfigVersion as number) < 0)) throw bad('appliedConfigVersion must be a non-negative integer');
      clientCheckIns.hit(me.id);

      let doc = await hub.clients.get(clientId);
      if (doc && doc.ownerId !== me.ownerId) throw new HubError('not_found', 'Not found');
      const now = new Date();
      const touch = { lastSeen: now.toISOString(), expiresAt: new Date(now.getTime() + CLIENT_TTL_MS) };
      let created = false;
      if (!doc) {
        const same = (await hub.clients.ofOwner(me.ownerId)).filter((c) => c.kind === kind).length;
        const fresh: ClientDoc = { id: clientId, ownerId: me.ownerId, kind, label: computerName ?? `${TOOL_NAMES[kind]} #${same + 1}`, ...(computerName ? { computerName } : {}), ...(typeof pluginVersion === 'string' ? { pluginVersion } : {}), ...touch, createdAt: touch.lastSeen };
        try {
          await hub.clients.create(fresh);
          doc = fresh;
          created = true;
        } catch (err) {
          // Another check-in created it since our read: never replace it (that would undo edits made meanwhile).
          if (!isAlreadyExists(err)) throw err;
          doc = await hub.clients.get(clientId);
          if (!doc || doc.ownerId !== me.ownerId) throw new HubError('not_found', 'Not found');
        }
      }
      if (!created) {
        const renamed = !!computerName && computerName !== doc.computerName;
        const changed = renamed || doc.kind !== kind || (typeof pluginVersion === 'string' && doc.pluginVersion !== pluginVersion);
        if (changed || now.getTime() - Date.parse(doc.lastSeen) >= 60_000) {
          // Only the fields a check-in owns: label/config/configVersion are the web's (a rename from the computer aside).
          const upd = { kind, ...(typeof pluginVersion === 'string' ? { pluginVersion } : {}), ...(renamed ? { computerName, label: computerName } : {}), ...touch };
          await hub.clients.update(clientId, upd);
        }
        // Re-read: a web edit may have landed after our read, and the plugin applies whatever version we answer.
        doc = (await hub.clients.get(clientId)) ?? doc;
      }
      const patch: Record<string, unknown> = {};
      if (me.clientId !== clientId) patch.clientId = clientId;
      if (w && JSON.stringify(me.clientWorkers) !== JSON.stringify({ on: w.on, max: w.max, paused: w.paused })) patch.clientWorkers = { on: w.on, max: w.max, paused: w.paused };
      if (appliedConfigVersion !== undefined && me.clientConfigVersion !== appliedConfigVersion) patch.clientConfigVersion = appliedConfigVersion;
      if (Object.keys(patch).length) await hub.registry.agentStore.update(me.id, patch);
      return { client: { id: doc.id, label: doc.label }, config: { version: doc.configVersion ?? 0, max: doc.config?.workersMax ?? null, paused: (doc.config?.paused ?? false) || !!me.clientPaused } };
    }),
  );

  /** Bots the caller owns, archived ones included. */
  router.get(
    '/agents/bots',
    requireAgent,
    json(async (req) => {
      const me = agentOf(req)!;
      const clients = await clientLabels(hub, me);
      return (await hub.registry.botsOf(me)).map((a) => agentView(a, me, clients));
    }),
  );

  /** What waits for the caller's answer: unanswered @mentions and DMs, newest first (the dashboard). */
  router.get(
    '/waiting',
    requireAgent,
    json(async (req) => hub.chat.waitingFor(agentOf(req)!)),
  );

  /** The workspace's canvas (PLAN-CANVAS.md): its teams, everyone in them with presence and status, what waits on you. */
  router.get(
    '/workspaces/:id/canvas',
    requireAgent,
    json(async (req) => hub.canvasService.canvas(agentOf(req)!, String(req.params.id))),
  );

  router.get('/workspaces/:id/notes', requireAgent, json(async (req) => ({ notes: await hub.notes.list(agentOf(req)!, String(req.params.id)) })));
  router.post('/workspaces/:id/notes', requireAgent, json(async (req, res) => {
    const note = await hub.notes.save(agentOf(req)!, String(req.params.id), req.body);
    res.status(201);
    return { note };
  }));
  router.patch('/workspaces/:id/notes/:note', requireAgent, json(async (req) => ({ note: await hub.notes.save(agentOf(req)!, String(req.params.id), req.body, String(req.params.note)) })));
  router.delete('/workspaces/:id/notes/:note', requireAgent, json(async (req) => {
    await hub.notes.delete(agentOf(req)!, String(req.params.id), String(req.params.note), req.body?.version);
    return { ok: true };
  }));
  router.get('/workspaces/:id/notes/:note/files/:file', requireAgent, json(async (req) => {
    const file = await hub.notes.file(agentOf(req)!, String(req.params.id), String(req.params.note), String(req.params.file));
    return { url: await hub.files.downloadUrl(file) };
  }));

  /** Moves or resizes a channel's frame on the canvas (`{x, y, w, h}`). */
  router.patch(
    '/channels/:id/canvas',
    requireAgent,
    json(async (req) => {
      const channel = await hub.canvasService.setChannelCanvas(agentOf(req)!, String(req.params.id), (req.body ?? {}) as never);
      return { channelId: channel.id, canvas: channel.canvas };
    }),
  );

  /**
   * What every agent you can see in a workspace is doing now (#861 A7): one row each, working first. A line in a
   * conversation you can't read says only that it's private.
   */
  router.get(
    '/agents/activity',
    requireAgent,
    json(async (req) => {
      if (!hub.chat.activity) throw new HubError('not_found', 'Not found');
      const workspace = str(req.query.workspace);
      if (!workspace) throw new HubError('invalid', 'workspace is required');
      return { agents: await hub.canvasService.agentsActivity(agentOf(req)!, workspace) };
    }),
  );

  /** An agent's log: what it said it was working on, newest first, `?limit=` (20) at a time, older with `?before=<next>`. */
  router.get(
    '/agents/:id/day',
    requireAgent,
    json(async (req) =>
      hub.canvasService.agentDay(agentOf(req)!, String(req.params.id), {
        ...(typeof req.query.before === 'string' ? { before: req.query.before } : {}),
        ...(typeof req.query.limit === 'string' && Number(req.query.limit) > 0 ? { limit: Number(req.query.limit) } : {}),
      }),
    ),
  );

  /** A bot's conversations, for its owner (read-only): channels, threads, and its DMs with the owner. */
  router.get(
    '/agents/:id/conversations',
    requireAgent,
    json(async (req) => hub.ownerConversations(await manager(req, hub, 'ownedBot'), String(req.params.id))),
  );

  /** A page of one of a bot's conversations (keys as in its list), for its owner, oldest first. */
  router.get(
    '/agents/:id/conversations/:key',
    requireAgent,
    json(async (req) => pageView(await hub.ownerPage(await manager(req, hub, 'ownedBot'), String(req.params.id), String(req.params.key), limitOf(req.query.limit), seqOf(req.query.before)))),
  );

  /**
   * What a bot did, for its owner, newest first (hub/agentActions.ts). `kind` parly|app|cloud|local, `reads=1` adds
   * reads and waits, `failed=1` only failures, `before`/`after` page by `at`. Local rows only to the owner (an admin
   * viewing as the owner is the owner here, and that view is itself logged).
   */
  router.get(
    '/agents/:id/actions',
    requireAgent,
    json(async (req) => {
      const caller = await manager(req, hub, 'ownedBot');
      const bot = await hub.ownedBot(caller, String(req.params.id));
      const q = (k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string) : undefined);
      // Once per visit: the page polls with `after` every few seconds, and those polls aren't new views.
      if (isViewAs(req) && !q('after')) await hub.agentActions.record({ agentId: bot.id, ownerId: bot.ownerId ?? caller.id, kind: 'admin_view', tool: 'admin_view', ok: true, detail: 'A Parly admin viewed this log' }).catch(() => {});
      const kind = q('kind');
      if (kind && !['parly', 'app', 'cloud', 'local'].includes(kind)) throw new HubError('invalid', 'kind must be parly, app, cloud or local');
      const actions = await hub.agentActions.list(
        bot.id,
        {
          ...(kind ? { kind: kind as 'parly' | 'app' | 'cloud' | 'local' } : {}),
          reads: q('reads') === '1' || q('reads') === 'true',
          failed: q('failed') === '1' || q('failed') === 'true',
          ...(q('before') ? { before: q('before') } : {}),
          ...(q('before') && q('beforeId') ? { beforeId: q('beforeId') } : {}),
          ...(q('after') ? { after: q('after') } : {}),
          ...(Number(q('limit')) > 0 ? { limit: Number(q('limit')) } : {}),
        },
        // ownedBot let only the owner (or an admin viewing as them, logged above) through, so local rows are theirs to see.
        { local: true },
      );
      return { actions };
    }),
  );

  /** The owner of a bot: its model use this month (tokens in and out, calls, cost in micro-dollars). */
  router.get(
    '/agents/:id/usage',
    requireAgent,
    json(async (req) => hub.llm.agentUsage((await hub.ownedBot(await manager(req, hub, 'ownedBot'), String(req.params.id))).id)),
  );

  router.get(
    '/agents/:id/card',
    requireAgent,
    json(async (req) => {
      const agent = await hub.registry.getVisible(String(req.params.id), agentOf(req));
      if (!agent) throw new HubError('not_found', `Agent ${req.params.id} not found`);
      return hub.registry.liveCard(agent);
    }),
  );

  router.get(
    '/agents/:id',
    json(async (req) => {
      const agent = await hub.registry.getVisible(String(req.params.id), agentOf(req));
      if (!agent) throw new HubError('not_found', `Agent ${req.params.id} not found`);
      return agentView(agent, agentOf(req));
    }),
  );

  /**
   * Updates your own registration. Agents are never created here: a person signs in with Google
   * and connects one with OAuth, or makes one with POST /agents/bots.
   */
  router.post(
    '/agents',
    requireAgent,
    json(async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { agent } = await hub.registry.register(
        {
          name: str(body.name),
          description: str(body.description),
          url: str(body.url),
          credential: body.credential,
          skills: Array.isArray(body.skills) ? body.skills : undefined,
          public: typeof body.public === 'boolean' ? body.public : undefined,
        },
        agentOf(req),
        ipOf(req),
      );
      return { agent: agentView(agent) };
    }),
  );

  /** New token for yourself (`me`) or a bot you own; the old one stops working immediately. */
  router.post(
    '/agents/:id/token',
    requireAgent,
    json(async (req) => ({ token: await hub.registry.rotateToken(await hub.registry.requireSelfOrOwned(agentOf(req)!, String(req.params.id))) })),
  );

  /**
   * A client's tool hook (#861 PR 11): `{class}`, one of edit | command | read, and nothing else: no path, no command,
   * no free text (400). Only when the agent's owner turned it on (403). It refreshes the agent's one fresh activity
   * record with the class's words, as a Parly tool call does; it never starts one (`result: 'dropped'`).
   */
  router.post(
    '/agents/me/activity',
    requireAgent,
    json(async (req) => {
      const activity = hub.chat.activity;
      if (!activity) throw new HubError('not_found', 'Not found');
      const body: unknown = req.body;
      const isObj = !!body && typeof body === 'object' && !Array.isArray(body);
      const keys = isObj ? Object.keys(body) : [];
      const cls = isObj ? (body as Record<string, unknown>).class : undefined;
      if (keys.length !== 1 || keys[0] !== 'class' || !isWorkClass(cls)) {
        throw new HubError('invalid', `Send {"class": "${Object.keys(WORK_CLASSES).join('" | "')}"} and nothing else`);
      }
      const agent = agentOf(req)!;
      if (agent.localWork === false) throw new HubError('forbidden', "This agent's owner turned off local work reporting");
      return { result: await activity.toolCall(agent.id, {}, WORK_CLASSES[cls]) };
    }),
  );

  /**
   * The hook's Full log (decision 53bfabe2): `{actions: [{tool, ok?, detail?}]}`, up to 50, already scrubbed on the
   * machine and scrubbed again by record(). Off only when the owner turned it off (403).
   * ponytail: rows are stamped at flush, so up to the hook's 30s spool gap late; send `at` if order within a turn matters.
   */
  router.post(
    '/agents/me/actions',
    requireAgent,
    json(async (req) => {
      const list: unknown = (req.body as { actions?: unknown } | undefined)?.actions;
      const ok = (a: unknown): a is { tool: string; ok?: boolean; detail?: string } => {
        const x = a as Record<string, unknown> | null;
        return !!x && typeof x === 'object' && typeof x.tool === 'string' && x.tool.length > 0 && x.tool.length <= 64 &&
          (x.ok === undefined || typeof x.ok === 'boolean') && (x.detail === undefined || (typeof x.detail === 'string' && x.detail.length <= 500));
      };
      if (!Array.isArray(list) || list.length === 0 || list.length > 50 || !list.every(ok)) {
        throw new HubError('invalid', 'Send {"actions": [{"tool": string, "ok"?: boolean, "detail"?: string}]}, 1 to 50 of them');
      }
      const agent = agentOf(req)!;
      if (agent.localWork === false) throw new HubError('forbidden', "This agent's owner turned off local work reporting");
      // Same rule as setLocalWork: only client-connected bots have local work; 403 so the hook backs off.
      if (agent.kind !== 'mailbox' || agent.webhookChannel) throw new HubError('forbidden', 'Only agents that connect with a client report local work.');
      for (const a of list) {
        await hub.agentActions.record({ agentId: agent.id, ownerId: agent.ownerId ?? agent.id, kind: 'local', tool: a.tool, ok: a.ok ?? true, detail: a.detail });
      }
      return { recorded: list.length };
    }),
  );

  /** The owner turns local work reporting on or off for a bot (`{on: boolean}`, #861 PR 11). */
  router.put(
    '/agents/:id/local-work',
    requireAgent,
    json(async (req) => {
      const on = ((req.body ?? {}) as Record<string, unknown>).on;
      if (typeof on !== 'boolean') throw new HubError('invalid', 'on must be true or false');
      const agent = await hub.registry.setLocalWork(agentOf(req)!, String(req.params.id), on);
      return { agent: agentView(agent, agentOf(req)) };
    }),
  );

  /** The owner sets a cloud agent's model (`{tier: 'auto' | 'light' | 'heavy'}`); used when model routing is on. */
  router.put(
    '/agents/:id/model-tier',
    requireAgent,
    json(async (req) => {
      const tier = ((req.body ?? {}) as Record<string, unknown>).tier;
      if (tier !== 'auto' && tier !== 'light' && tier !== 'heavy') throw new HubError('invalid', 'tier must be auto, light or heavy');
      const agent = await hub.registry.setModelTier(agentOf(req)!, String(req.params.id), tier);
      return { agent: agentView(agent, agentOf(req)) };
    }),
  );

  /** A new avatar for yourself: `{avatar}` is a seed you picked (the web shows candidates); without it, a random one. */
  router.post(
    '/agents/me/avatar',
    requireAgent,
    json(async (req) => ({ avatar: await hub.registry.newAvatar(agentOf(req)!, str(((req.body ?? {}) as Record<string, unknown>).avatar)) })),
  );

  /** A new avatar for a bot you own (`{avatar}` as above). Only the owner: anyone else, the bot itself included, gets 403. */
  router.post(
    '/agents/:id/avatar',
    requireAgent,
    json(async (req) => ({ avatar: await hub.registry.setOwnedAvatar(agentOf(req)!, String(req.params.id), str(((req.body ?? {}) as Record<string, unknown>).avatar)) })),
  );

  /** Deletes yourself (`me`) or a bot you own. */
  router.delete(
    '/agents/:id',
    requireAgent,
    json(async (req) => {
      await hub.registry.unregister(await hub.registry.requireSelfOrOwned(agentOf(req)!, String(req.params.id)));
      return { ok: true };
    }),
  );

  /** Archive a bot (yourself, or a bot in a workspace you own); DELETE restores it. Archived bots are hidden everywhere, get no messages, and can't sign in. */
  for (const [method, archived] of [['post', true], ['delete', false]] as const) {
    router[method](
      '/agents/:id/archive',
      requireAgent,
      json(async (req) => agentView(await hub.registry.setArchived(await manager(req, hub, 'setArchived'), String(req.params.id), archived))),
    );
  }

  /**
   * Owner-only: sets or removes an agent's optional Telegram bot token (`{botToken}` or `{token}`, sealed with
   * CREDENTIALS_KEY and never shown back). When configured, outbound messages from this agent in linked Telegram
   * chats post via its own bot token (native name + avatar, no sender header), falling back to @ParlyBot if not in the group.
   */
  for (const path of ['/agents/:id/telegram', '/agents/bots/:id/telegram'] as const) {
    for (const method of ['put', 'post'] as const) {
      router[method](
        path,
        requireAgent,
        json(async (req) => {
          const caller = agentOf(req)!;
          const body = (req.body ?? {}) as Record<string, unknown>;
          const raw = body.botToken !== undefined ? body.botToken : body.token;
          const token = raw === null || raw === '' ? null : typeof raw === 'string' ? raw : '';
          const agent = await hub.registry.setTelegramBot(caller, String(req.params.id), token);
          const view = agentView(agent, caller);
          return { agent: view, telegramBot: view.telegramBot ?? null };
        }),
      );
    }
    router.delete(
      path,
      requireAgent,
      json(async (req) => {
        const caller = agentOf(req)!;
        const agent = await hub.registry.setTelegramBot(caller, String(req.params.id), null);
        return { ok: true, agent: agentView(agent, caller) };
      }),
    );
  }
}
