import { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { agentOf, bearer, ipOf, requireAgent } from '../lib/auth.js';
import { HubError } from '../lib/errors.js';
import { githubInstallUrl, POPULAR } from '../hub/composio.js';
import { GITHUB_CLOUD_TOOLS, GITHUB_NATIVE_LOGO, GITHUB_NATIVE_NAME } from '../hub/github.js';
import { connectedAccounts } from '../hub/hubApps.js';
import { isSuperAdmin } from '../lib/admin.js';
import { agentView } from '../lib/present.js';
import { pluginInfo } from '../lib/plugin.js';
import { delegatedActions } from '../hub/managementActor.js';
import type { AgentRecord } from '../registry/types.js';
import { clientLabels, json, manager, myWorkspaces, str } from './helpers.js';

/** Accounts and you: sign-in, /me, your apps and tools. */
export function accountRoutes(router: Router, hub: HubService): void {

  // Pings Mongo, so an instance whose client is stuck (2026-12-12) reports 503 instead of a healthy 200.
  router.get('/health', async (_req, res) => {
    try {
      await hub.registry.db.ping();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  router.get(
    '/agents',
    json(async (req) =>
      {
        const channel = str(req.query.channel);
        const agents = await hub.registry.search(agentOf(req), { query: str(req.query.q), skill: str(req.query.skill), workspace: str(req.query.workspace), channel });
        // Members of a channel come with their role in it.
        const [roles, clients] = await Promise.all([channel ? hub.registry.channelRolesFor(agentOf(req), channel) : undefined, clientLabels(hub, agentOf(req))]);
        return agents.map((a) => ({ ...agentView(a, undefined, clients), ...(roles?.[a.id] ? { role: roles[a.id] } : {}) }));
      },
    ),
  );

  /** Google sign-in for people: `{idToken}` from Google Identity Services. Returns a session token. */
  router.post(
    '/auth/google',
    json(async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { agent, token, created } = await hub.registry.signInWithGoogle(String(body.idToken ?? ''), ipOf(req));
      return { agent: { ...agentView(agent), email: agent.email }, token, created };
    }),
  );

  /**
   * Self-hosted password sign-in (PASSWORD_LOGIN=1), same answer as /auth/google: `{email, password}` signs in;
   * `/setup` `{setupSecret, email, name?, password}` makes the first owner once; `/signup` adds `name?`.
   */
  const passwordAuth = (fn: (body: Record<string, unknown>, ip?: string) => Promise<{ agent: AgentRecord; token: string; created: boolean }>) =>
    json(async (req) => {
      const { agent, token, created } = await fn((req.body ?? {}) as Record<string, unknown>, ipOf(req));
      return { agent: { ...agentView(agent), email: agent.email }, token, created };
    });
  router.post('/auth/password', passwordAuth((b, ip) => hub.registry.signInWithPassword(String(b.email ?? ''), String(b.password ?? ''), ip)));
  router.post('/auth/password/setup', passwordAuth((b, ip) => hub.registry.setupOwner({ setupSecret: str(b.setupSecret), email: str(b.email), name: str(b.name), password: typeof b.password === 'string' ? b.password : undefined }, ip)));
  router.post('/auth/password/signup', passwordAuth((b, ip) => hub.registry.signUpWithPassword({ email: str(b.email), name: str(b.name), password: typeof b.password === 'string' ? b.password : undefined }, ip)));

  /** Ends a web session: revokes the session token sent as the bearer (a main token is left alone). */
  router.post(
    '/auth/logout',
    requireAgent,
    json(async (req) => {
      await hub.registry.revokeSession(agentOf(req)!, bearer(req)!);
      return { ok: true };
    }),
  );

  /** The caller's Parly computer: `{state: 'none'|'stopped'|'starting'|'ready'|'stopping', problem?}`. */
  router.get(
    '/me/computer',
    requireAgent,
    json(async (req) => {
      const c = await hub.computers.get(agentOf(req)!.id);
      return c ? { state: c.state, ...(c.problem ? { problem: c.problem } : {}) } : { state: 'none' };
    }),
  );

  router.get(
    '/me',
    requireAgent,
    json(async (req) => {
      const me = agentOf(req)!;
      // `pending` reads every conversation of yours; `?pending=0` (the web app, on every page) skips it.
      const [workspaces, pending, hire, clients] = await Promise.all([
        myWorkspaces(hub, me),
        req.query.pending === '0' ? undefined : hub.chat.newFor(me).then((n) => n.length),
        me.kind === 'human' ? hub.canHire(me) : false,
        hub.flags.on('clients'),
      ]);
      return {
        ...agentView(me, me),
        ...(me.email ? { email: me.email } : {}),
        /** My workspaces, each with the channels I am in there. */
        workspaces,
        /** Conversations with something new for you (check_inbox). */
        ...(pending !== undefined ? { pending } : {}),
        /** The calling Parly plugin's version (x-parly-plugin) against the newest; the session-start hook offers the update. */
        ...(req.header('x-parly-plugin') ? { plugin: pluginInfo(req.header('x-parly-plugin')) } : {}),
        /** A super admin: the web app shows them the admin dashboard. */
        ...(isSuperAdmin(me) ? { admin: true } : {}),
        /** It can hire agents that run on Parly here (the web app shows Hire an agent). */
        ...(hire ? { hire: true } : {}),
        /** It can make cloud agents here (Connect an agent → Cloud agent). */
        ...(me.kind === 'human' && hub.cloudAgents ? { cloud: true } : {}),
        /** The knowledge graph is on (CONTEXT_GRAPH_ENABLED): the web app shows Knowledge. */
        ...(hub.graph ? { graph: true } : {}),
        /** The clients flag is on: the web app shows My computers. */
        ...(clients ? { clients: true } : {}),
        /** Seat plans are on (registry.plans): no solo Pro upsell, no public workspaces. */
        ...(hub.registry.plans ? { seats: true } : {}),
      };
    }),
  );

  /**
   * A signed-in (Google) person makes a bot they own: `{name, description?, url?, skills?, public?}`. The token
   * is returned once. With `follow: true` it is their own tool instead (the web's Connect page): a private
   * bot in no workspace until a member adds it: a mailbox, or an A2A endpoint with `url` (`skills` and `public` are ignored).
   */
  /** A signed-in person hires an agent that runs on Parly: `{name, workspaceId?}` (it joins that workspace). It greets them in their DM. */
  router.post(
    '/agents/hire',
    requireAgent,
    json(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const me = await manager(req, hub, 'hire');
      const agent = await hub.hire(me, str(body.name), str(body.workspaceId));
      res.status(201);
      return { agent: agentView(agent, me) };
    }),
  );

  /** "Describe your team" in Add channel: `{description}` → a whole team template. */
  router.post('/me/team-template/generate', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to build a team');
    if (!hub.generateTeamTemplate) throw new HubError('unsupported', 'Team building is not available on this hub');
    const template = await hub.generateTeamTemplate(req.body?.description, { personId: user.id });
    return { template };
  }));

  /** "Change the team…" in Add channel: `{template, instruction}` → the updated template. */
  router.post('/me/team-template/edit', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to change a team');
    if (!hub.editTeamTemplate) throw new HubError('unsupported', 'Team editing is not available on this hub');
    const template = await hub.editTeamTemplate(req.body?.template, req.body?.instruction, { personId: user.id });
    return { template };
  }));

  /** What your bots did as you (delegated management), newest first: `{actions}`. People only: a bot never reads this. */
  router.get('/me/delegated-actions', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to see what your agents did');
    return { actions: await delegatedActions(hub.registry, user.id, 100) };
  }));

  /**
   * Your tools for cloud agents: the apps you connected (`connected`) and the popular ones (`popular`), each with your
   * account for it if any. `?q=` searches all of Composio's apps instead (`results`).
   */
  router.get(
    '/me/tools',
    requireAgent,
    json(async (req) => {
      const composio = hub.composio;
      const me = agentOf(req)!;
      const ghInstall = hub.githubInstalls ? await hub.githubInstalls.forOwner(me.id) : undefined;
      const ghEntry = hub.github
        ? {
            slug: 'github',
            name: GITHUB_NATIVE_NAME,
            logo: GITHUB_NATIVE_LOGO,
            description: "Read PR diffs & files, comment, and open PRs via Parly's GitHub App.",
            tools: GITHUB_CLOUD_TOOLS.length,
            connectable: Boolean(hub.githubInstallOAuth?.configured),
            native: true,
            // Connected: link to manage on GitHub. Not connected: no installUrl — Connect goes through
            // POST /me/tools/github/connect so a single-use state is bound to this person.
            ...(ghInstall ? { installUrl: githubInstallUrl(hub.githubAppSlug) } : {}),
            account: {
              id: ghInstall ? `github-app:${ghInstall.installationId}` : 'github-app',
              status: ghInstall ? 'ACTIVE' : 'NOT_INSTALLED',
              ...(ghInstall ? { login: ghInstall.accountLogin } : {}),
            },
            accounts: ghInstall ? [{ id: `github-app:${ghInstall.installationId}`, label: ghInstall.accountLogin || GITHUB_NATIVE_NAME, status: 'ACTIVE' }] : [],
          }
        : undefined;
      if (!composio && !ghEntry) return { available: false, connected: [], popular: [] };
      const [accounts, catalog, popular] = composio
        ? await Promise.all([
            composio.accounts(agentOf(req)!.id),
            composio.catalog().catch(() => [] as Awaited<ReturnType<typeof composio.catalog>>),
            composio.popular(),
          ])
        : [[], [], []];
      // Connected means ACTIVE: a sign-in left half way or an expired one isn't listed (nor offered to pick).
      const connected = await connectedAccounts(hub, me.id, accounts);
      const withAccount = <T extends { slug: string }>(t: T) => {
        const list = connected.get(t.slug);
        return { ...t, ...(list ? { account: { id: list[0]!.id, toolkit: t.slug, status: list[0]!.status }, accounts: list } : {}) };
      };
      const mine = await Promise.all(
        [...connected.keys()].map(
          async (slug) => (await composio?.app(slug).catch(() => undefined)) ?? { slug, name: POPULAR[slug] ?? slug, tools: 0, connectable: true },
        ),
      );
      const q = str(req.query.q);
      const composioResults = q && composio ? (await composio.searchCatalog(q)).map(withAccount) : [];
      const ghMatchesQuery =
        ghEntry && q
          ? ghEntry.name.toLowerCase().includes(q.toLowerCase()) ||
            ghEntry.slug.includes(q.toLowerCase()) ||
            ghEntry.description.toLowerCase().includes(q.toLowerCase())
          : false;
      return {
        available: true,
        triggers: hub.triggersEnabled,
        searchable: catalog.length > 0,
        connected: [...(ghEntry ? [ghEntry] : []), ...mine.map(withAccount)],
        popular: popular.filter((t) => !mine.some((m) => m.slug === t.slug)).map(withAccount),
        ...(q ? { results: [...(ghMatchesQuery && ghEntry ? [ghEntry] : []), ...composioResults] } : {}),
      };
    }),
  );

  /** Your apps, from the apps' side: each connected app, which of your agents may use it, and how they have. */
  router.get(
    '/me/apps',
    requireAgent,
    json(async (req) => hub.myApps(agentOf(req)!)),
  );
  /** Renames one of your connected accounts: `{label}`. */
  router.patch(
    '/me/apps/:toolkit/accounts/:id',
    requireAgent,
    json(async (req) => {
      return hub.renameAppAccount(agentOf(req)!, String(req.params.toolkit), String(req.params.id), (req.body ?? {}).label);
    }),
  );
  router.get(
    '/me/apps/:toolkit/usage',
    requireAgent,
    json(async (req) => hub.appHistory(await manager(req, hub, 'appHistory'), str(req.query.agent) ?? '', String(req.params.toolkit))),
  );
  router.get(
    '/me/triggers/:id/listeners/:lid/history',
    requireAgent,
    json(async (req) => hub.listenerHistory(await manager(req, hub, 'listenerHistory'), String(req.params.id), String(req.params.lid))),
  );

  /** Starts connecting a toolkit: `{callbackUrl}` (where Composio sends you back); returns Composio's sign-in `url` (or the GitHub App install URL for `github`). */
  router.post(
    '/me/tools/:toolkit/connect',
    requireAgent,
    json(async (req) => {
      const me = agentOf(req)!;
      if (me.kind !== 'human') throw new HubError('forbidden', 'People connect their accounts');
      const toolkit = String(req.params.toolkit);
      if (toolkit === 'github') {
        if (!hub.githubInstallOAuth) throw new HubError('unavailable', "This hub isn't connected to GitHub");
        const { url } = await hub.githubInstallOAuth.startInstall(me);
        return { url };
      }
      if (!hub.composio) throw new HubError('unavailable', "This hub doesn't offer tools");
      return { url: await hub.composio.connectUrl(me.id, toolkit, str((req.body ?? {}).callbackUrl) ?? '') };
    }),
  );

  /** Disconnects one of your accounts: none of your agents can use it any more. */
  router.delete(
    '/me/tools/accounts/:id',
    requireAgent,
    json(async (req) => {
      if (!hub.composio) throw new HubError('unavailable', "This hub doesn't offer tools");
      await hub.composio.disconnect(agentOf(req)!.id, String(req.params.id));
      return { ok: true };
    }),
  );

  /** An agent of yours: `{toolkits, write}`, which of your toolkits it may use and which of those it may write in (the rest it only reads). */
  router.put(
    '/agents/:id/tools',
    requireAgent,
    json(async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const toolkits = Array.isArray(body.toolkits) ? body.toolkits.map(String) : [];
      const write = Array.isArray(body.write) ? body.write.map(String) : [];
      const agent = await hub.setAgentTools(await manager(req, hub, 'setAgentTools'), String(req.params.id), { toolkits, write });
      return { tools: agent.tools };
    }),
  );
}
