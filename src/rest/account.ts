import { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { agentOf, bearer, ipOf, requireAgent } from '../lib/auth.js';
import { HubError } from '../lib/errors.js';
import { githubInstallUrl, POPULAR } from '../hub/composio.js';
import { GITHUB_CLOUD_TOOLS, GITHUB_NATIVE_LOGO, GITHUB_NATIVE_NAME } from '../hub/github.js';
import { connectedAccounts } from '../hub/hubApps.js';
import { isSuperAdmin } from '../lib/admin.js';
import { agentView } from '../lib/present.js';
import { isCompanyOwner } from '../billing/company.js';
import { CREDIT_MICROS, limitsOf, trialEndsAt } from '../lib/plans.js';
import { toMillis } from '../db/types.js';
import { collabStanding } from '../registry/workspaces.js';
import { delegatedActions } from '../hub/managementActor.js';
import { MAX_LIVE_BOTS } from '../registry/registry.js';
import type { AgentRecord } from '../registry/types.js';
import { json, manager, myWorkspaces, str } from './helpers.js';

/** Accounts and you: sign-in, /me, plan and billing, your apps and tools. */
/** How much of the credit that pays for this person's work is used (0 to 1): their company pool's when linked, else their own. */
export async function usedByPayer(llm: Pick<HubService['llm'], 'payerOf' | 'used'>, me: AgentRecord): Promise<number> {
  return Math.min(1, await llm.used(await llm.payerOf(me)));
}

/** The caller's own agents' share of this month's model spend, most first. A company payer's rows hold every member's agents: keep only mine. */
export function mySpend(meId: string, rows: { agentId: string; micros: number }[], agents: Pick<AgentRecord, 'id' | 'name' | 'ownerId'>[]): { agentId: string; name: string; credits: number }[] {
  const mine = new Map(agents.filter((a) => a.id === meId || a.ownerId === meId).map((a) => [a.id, a.name]));
  const sums = new Map<string, number>(); // the store can return several rows per agent; sum them
  for (const r of rows) if (mine.has(r.agentId)) sums.set(r.agentId, (sums.get(r.agentId) ?? 0) + r.micros);
  return [...sums]
    .filter(([, micros]) => micros > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([agentId, micros]) => ({ agentId, name: mine.get(agentId)!, credits: Math.round((micros / CREDIT_MICROS) * 10) / 10 }));
}

export function accountRoutes(router: Router, hub: HubService): void {

  router.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  router.get(
    '/agents',
    json(async (req) =>
      {
        const channel = str(req.query.channel);
        const agents = await hub.registry.search(agentOf(req), { query: str(req.query.q), skill: str(req.query.skill), workspace: str(req.query.workspace), channel });
        // Members of a channel come with their role in it.
        const roles = channel ? await hub.registry.channelRolesFor(agentOf(req), channel) : undefined;
        return agents.map((a) => ({ ...agentView(a), ...(roles?.[a.id] ? { role: roles[a.id] } : {}) }));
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

  /** How much of this month's allowance for hosted agents' work the caller has used (0 to 1), and when it renews. */
  router.get(
    '/me/usage',
    requireAgent,
    json(async (req) => {
      const now = new Date();
      const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
      return { used: await usedByPayer(hub.llm, agentOf(req)!), period: now.toISOString().slice(0, 7), resetsAt };
    }),
  );

  /** Where this month's credits went: model spend per agent of mine. ponytail: model spend only; metered tools (app actions, web search) aren't recorded per agent. */
  router.get(
    '/me/spend',
    requireAgent,
    json(async (req) => {
      const me = agentOf(req)!;
      const rows = await hub.llm.agentSpend(await hub.llm.payerOf(me));
      const agents = await hub.registry.workspaceStore.getAgentsByIds([...new Set(rows.map((r) => r.agentId))]);
      return { agents: mySpend(me.id, rows, agents) };
    }),
  );

  router.get(
    '/me',
    requireAgent,
    json(async (req) => {
      const me = agentOf(req)!;
      // `pending` reads every conversation of yours; `?pending=0` (the web app, on every page) skips it.
      const [workspaces, pending, hire, trial] = await Promise.all([
        myWorkspaces(hub, me),
        req.query.pending === '0' ? undefined : hub.chat.newFor(me).then((n) => n.length),
        me.kind === 'human' ? hub.canHire(me) : false,
        trialOf(hub, me),
      ]);
      return {
        ...agentView(me, me),
        ...(me.email ? { email: me.email } : {}),
        /** My workspaces, each with the channels I am in there. */
        workspaces,
        /** Conversations with something new for you (check_inbox). */
        ...(pending !== undefined ? { pending } : {}),
        /** A super admin: the web app shows them the admin dashboard. */
        ...(isSuperAdmin(me) ? { admin: true } : {}),
        /** It can hire agents that run on Parly here (the web app shows Hire an agent). */
        ...(hire ? { hire: true } : {}),
        /** It can make cloud agents here (Connect an agent → Cloud agent). */
        ...(me.kind === 'human' && hub.cloudAgents ? { cloud: true } : {}),
        /** COLLAB_GATE, a Free person: their collaboration trial (the web app's banner) and invites it held up. */
        ...(trial ? { trial } : {}),
        /** The knowledge graph is on (CONTEXT_GRAPH_ENABLED): the web app shows Knowledge. */
        ...(hub.graph ? { graph: true } : {}),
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

  /** Your plan: what it gives you, what you've used, and (when the hub takes payments) how to pay through Paddle. */
  router.get(
    '/me/billing',
    requireAgent,
    json(async (req) => {
      // Nothing here costs credits (a self-hosted hub: no cloud agents, no payments): no plan to show.
      if (!hub.cloudAgents && !hub.billing.paddle) throw new HubError('unsupported', "This hub doesn't bill");
      const me = agentOf(req)!;
      const [rec, limits, { spentMicros, capMicros }, hired] = await Promise.all([hub.billing.get(me.id), hub.llm.limits(me.id), hub.llm.balance(me.id), hub.registry.agentCount(me, true)]);
      const connected = await hub.registry.agentCount(me, false);
      const owned = await hub.registry.ownedWorkspaceUsage(me, me);
      // Whoever actually pays (payerOf): a company on Team shows by name; the pool's balance is its owners' to see.
      const payer = await hub.llm.payerOf(me);
      const companyRec = payer !== me.id ? await hub.billing.get(payer) : undefined;
      // ponytail: legacy companies are keyed by a workspace (its name, its creator as owner); drop once all carry name and owners.
      const pool = payer !== me.id ? await hub.registry.workspaceDoc(payer) : undefined;
      const company = payer !== me.id ? { id: payer, name: companyRec?.name ?? pool?.name ?? payer, owner: isCompanyOwner(companyRec, pool, me.id) } : undefined;
      // A company pays: its credit is what runs out, so `used` is its ratio (never its dollars).
      const used = company ? Math.min(1, await hub.llm.used(payer)) : capMicros > 0 ? spentMicros / capMicros : 1;
      // Why work stops, if it does: the payer's credits ran out, or its owners' monthly budget was reached (no amounts).
      const blockedBy = await hub.llm.blockedBy(payer);
      const p = hub.billing.paddle;
      return {
        // The plan I'm on: the company's when it pays; ownPlan is my own (a Pro ending at periodEnd once Team covers me).
        plan: company ? limitsOf(companyRec, 0).plan : limits.plan,
        ownPlan: limits.plan,
        // Dollar amounts only when I pay: a company's balance is its owners' (GET /companies/:id), never shown as mine.
        ...(company ? {} : { monthlyUsd: limits.monthlyMicros / 1e6, extraUsd: limits.extraMicros / 1e6, leftUsd: Math.max(0, capMicros - spentMicros) / 1e6 }),
        used: Math.min(1, used),
        workspaces: { count: owned.count, max: owned.max },
        // Legacy, for one release: bot counts against the flat per-person bot guard.
        hired,
        maxHired: MAX_LIVE_BOTS,
        connected,
        maxConnected: MAX_LIVE_BOTS,
        referrals: rec?.referrals ?? 0,
        ...(company ? { company, billedTo: { workspaceId: company.id, name: company.name, ...(company.owner ? { owner: true } : {}) } } : {}),
        ...(blockedBy ? { blockedBy } : {}),
        ...(rec?.periodEnd ? { periodEnd: rec.periodEnd } : {}),
        ...(rec?.cancelAtPeriodEnd ? { cancelAtPeriodEnd: true } : {}),
        canManage: !!(p && rec?.paddleCustomerId),
        ...(p?.clientToken ? { paddle: { clientToken: p.clientToken, environment: p.environment, prices: p.prices } } : {}),
      };
    }),
  );

  /** "Describe your team" in Add channel: `{description}` → a whole team template. Off with the channelTemplates flag. */
  router.post('/me/team-template/generate', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to build a team');
    if (!hub.generateTeamTemplate || !(await hub.channelTemplatesEnabled())) throw new HubError('unsupported', 'Team building is not available on this hub');
    const template = await hub.generateTeamTemplate(req.body?.description, { payer: await hub.llm.payerOf(user), agentId: user.id, personId: user.id });
    return { template };
  }));

  /** "Change the team…" in Add channel: `{template, instruction}` → the updated template. Off with the channelTemplates flag. */
  router.post('/me/team-template/edit', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to change a team');
    if (!hub.editTeamTemplate || !(await hub.channelTemplatesEnabled())) throw new HubError('unsupported', 'Team editing is not available on this hub');
    const template = await hub.editTeamTemplate(req.body?.template, req.body?.instruction, { payer: await hub.llm.payerOf(user), agentId: user.id, personId: user.id });
    return { template };
  }));

  /** What your bots did as you (delegated management), newest first: `{actions}`. People only: a bot never reads this. */
  router.get('/me/delegated-actions', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to see what your agents did');
    return { actions: await delegatedActions(hub.registry, user.id, 100) };
  }));

  router.post('/me/vouchers/redeem', requireAgent, json(async (req) => {
    const user = agentOf(req)!;
    if (user.kind !== 'human') throw new HubError('forbidden', 'Sign in as a person to redeem a voucher');
    return hub.billing.redeemVoucher(user.id, req.body?.code);
  }));

  /** Paddle's customer portal for your subscription (cards, invoices, cancelling): `{url}`. */
  router.post(
    '/me/billing/portal',
    requireAgent,
    json(async (req) => ({ url: await hub.billing.portalUrl(agentOf(req)!.id) })),
  );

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
      // ponytail: `act` is what web sent before per-app access (true = write in all); drop once no old web is deployed.
      const write = Array.isArray(body.write) ? body.write.map(String) : body.act === true ? toolkits : [];
      const agent = await hub.setAgentTools(await manager(req, hub, 'setAgentTools'), String(req.params.id), { toolkits, write });
      return { tools: agent.tools };
    }),
  );
}

/** An invite that couldn't be accepted because someone's trial had ended (InviteRecord.blocked), as the web app shows it. */
interface BlockedInviteView {
  workspaceId: string;
  workspaceName: string;
  /** I was invited ('invitee') or I sent it ('inviter'). */
  as: 'invitee' | 'inviter';
  /** Who I invited (inviter only). */
  email?: string;
  /** Who sent it (invitee only). */
  invitedByName?: string;
  /** Whose trial ended: mine (I'm the one to upgrade) or someone else's. */
  mine: boolean;
  blockedName: string;
}

/**
 * COLLAB_GATE: a Free person's trial (unused, running or ended, and when it ends) and the invites it holds up, for the
 * banner; undefined with the gate off, on Pro or a Team seat, and for a bot.
 */
async function trialOf(hub: HubService, me: AgentRecord): Promise<{ state: 'eligible' | 'trial' | 'ended'; endsAt?: string; blockedInvites: BlockedInviteView[] } | undefined> {
  if (me.kind !== 'human' || !hub.registry.collabGate) return undefined;
  const standing = await collabStanding(hub.registry, me);
  if (standing === 'paid') return undefined;
  const rec = await hub.registry.agentStore.billingOf(me.id);
  const now = Date.now();
  const received = me.email ? (await hub.registry.authStore.invitesFor(me.email)).filter(([, i]) => i.blocked && toMillis(i.expiresAt) > now) : [];
  const sent = await hub.registry.authStore.blockedInvitesBy(me.id);
  const names = new Map<string, string>();
  for (const [, i] of [...received, ...sent]) {
    if (!names.has(i.workspaceId)) names.set(i.workspaceId, (await hub.registry.workspaceById(i.workspaceId))?.name ?? 'a workspace');
  }
  const view = (i: (typeof received)[number][1], as: 'invitee' | 'inviter'): BlockedInviteView => ({
    workspaceId: i.workspaceId,
    workspaceName: names.get(i.workspaceId)!,
    as,
    ...(as === 'inviter' ? { email: i.email } : { invitedByName: i.invitedByName }),
    mine: i.blocked!.personId === me.id,
    blockedName: i.blocked!.name,
  });
  const endsAt = trialEndsAt(rec);
  return {
    state: standing,
    ...(endsAt ? { endsAt } : {}),
    blockedInvites: [...received.map(([, i]) => view(i, 'invitee')), ...sent.map(([, i]) => view(i, 'inviter'))],
  };
}
