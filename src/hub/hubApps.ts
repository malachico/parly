import { dmKey, parseKey } from '../chat/chat.js';
import { CREDIT_MICROS } from '../billing/billing.js';
import { HubError } from '../lib/errors.js';
import { isPublicWorkspace, type AgentRecord } from '../registry/types.js';
import { appsOf, hasGitHubToolkit, pick, searchQueries, useAppTool, writeApps } from './cloudTools.js';
import { githubInstallUrl, toolkitOf, type ToolAccount } from './composio.js';
import {
  GITHUB_CLOUD_TOOLS,
  GITHUB_NATIVE_LOGO,
  GITHUB_NATIVE_NAME,
  GITHUB_READ_TOOL_NAMES,
  GITHUB_WRITE_TOOL_NAMES,
  runGitHubCloudTool,
} from './github.js';
import { GITHUB_OFF, GITHUB_READ_ONLY } from './githubTools.js';
import type { HubService } from './hubService.js';
import type { AppAccount } from './appAccounts.js';
import type { ToolUse } from './toolUsage.js';
import { appName } from './triggers.js';

/**
 * Your apps, from the apps' side (GET /me/apps): each connected app with each of your agents (not webhooks), whether
 * it may use it, and how it has (count, failures, last time and tool). Includes a synthetic native "GitHub (Parly App)"
 * entry with install status when Parly's GitHub App is configured; its `connectable` is false when this hub can't start
 * a GitHub install (OAuth client unset), so the web app doesn't offer Connect.
 */
export async function myApps(
  hub: HubService,
  person: AgentRecord,
): Promise<
  {
    toolkit: string;
    name: string;
    logo?: string;
    native?: boolean;
    connectable?: boolean;
    installUrl?: string;
    account: { id: string; status: string };
    accounts: { id: string; label: string; status: string }[];
    agents: { id: string; name: string; avatar?: string; enabled: boolean; write: boolean; use?: Omit<ToolUse, 'ownerId' | 'agentId' | 'toolkit'> }[];
  }[]
> {
  if (!hub.composio && !hub.github) return [];
  const [accounts, bots, uses, ghInstall] = await Promise.all([
    hub.composio ? hub.composio.accounts(person.id) : Promise.resolve([]),
    hub.registry.botsOf(person),
    hub.toolUsage.ofOwner(person.id),
    hub.githubInstalls ? hub.githubInstalls.forOwner(person.id) : Promise.resolve(undefined),
  ]);
  const agents = bots.filter((b) => !b.archived && !b.webhookChannel);
  const mapAgents = (toolkit: string) =>
    agents.map((b) => {
      const u = uses.find((x) => x.agentId === b.id && x.toolkit === toolkit);
      return {
        id: b.id,
        name: b.name,
        ...(b.avatar ? { avatar: b.avatar } : {}),
        enabled: (b.tools?.toolkits ?? []).map((t) => t.toLowerCase()).includes(toolkit),
        write: writeApps(b).includes(toolkit),
        ...(u ? { use: { uses: u.uses, ...(u.failures ? { failures: u.failures } : {}), lastAt: u.lastAt, lastTool: u.lastTool } } : {}),
      };
    });
  const byApp = await connectedAccounts(hub, person.id, accounts);
  const composioApps = await Promise.all(
    [...byApp].map(async ([toolkit, list]) => {
      const app = await hub.composio?.app(toolkit).catch(() => undefined);
      const name = app?.name ?? appName(toolkit);
      return {
        toolkit,
        name,
        ...(app?.logo ? { logo: app.logo } : {}),
        account: { id: list[0]!.id, status: list[0]!.status },
        accounts: list,
        agents: mapAgents(toolkit),
      };
    }),
  );
  const ghEntry = hub.github
    ? [
        {
          toolkit: 'github',
          name: GITHUB_NATIVE_NAME,
          logo: GITHUB_NATIVE_LOGO,
          native: true,
          connectable: Boolean(hub.githubInstallOAuth?.configured),
          ...(ghInstall ? { installUrl: githubInstallUrl(hub.githubAppSlug) } : {}),
          account: {
            id: ghInstall ? `github-app:${ghInstall.installationId}` : 'github-app',
            status: ghInstall ? 'ACTIVE' : 'NOT_INSTALLED',
          },
          accounts: ghInstall ? [{ id: `github-app:${ghInstall.installationId}`, label: GITHUB_NATIVE_NAME, status: 'ACTIVE' }] : [],
          agents: mapAgents('github'),
        },
      ]
    : [];
  return [...ghEntry, ...composioApps];
}

/** Renames one of `person`'s connected accounts; the verified email stays. */
export async function renameAppAccount(hub: HubService, person: AgentRecord, toolkit: string, id: string, raw: unknown): Promise<{ ok: true; id: string; label: string }> {
  if (!hub.composio) throw new HubError('unavailable', "This hub doesn't offer tools");
  const label = typeof raw === 'string' ? raw.trim() : '';
  if (!label || label.length > 60) throw new HubError('invalid', 'label: 1 to 60 characters');
  const kit = toolkit.toLowerCase();
  const owned = (await hub.composio.accounts(person.id)).some((a) => a.id === id && a.toolkit.toLowerCase() === kit);
  if (!owned) throw new HubError('not_found', 'No such account');
  const before = (await hub.appAccounts.ofOwner(person.id)).find((a) => a.id === id);
  await hub.appAccounts.setLabel({ ...before, id, ownerId: person.id, toolkit: kit, label, labelSource: 'user' });
  return { ok: true, id, label };
}

/**
 * `person`'s connected accounts by toolkit, each labelled. Only ACTIVE ones: a sign-in left half way (INITIATED) or a
 * lost connection isn't connected. Composio's github is excluded; GitHub is the native "GitHub (Parly App)" entry.
 */
export async function connectedAccounts(
  hub: HubService,
  ownerId: string,
  accounts: ToolAccount[],
): Promise<Map<string, { id: string; label: string; status: string }[]>> {
  const byApp = new Map<string, ToolAccount[]>();
  for (const a of accounts) {
    if (a.status === 'ACTIVE' && a.toolkit.toLowerCase() !== 'github') byApp.set(a.toolkit, [...(byApp.get(a.toolkit) ?? []), a]);
  }
  if (!byApp.size) return new Map();
  const labels = new Map<string, AppAccount>((await hub.appAccounts.ofOwner(ownerId)).map((a) => [a.id, a]));
  const out = new Map<string, { id: string; label: string; status: string }[]>();
  for (const [toolkit, list] of byApp) {
    const name = (await hub.composio?.app(toolkit).catch(() => undefined))?.name ?? appName(toolkit);
    out.set(toolkit, await labelAccounts(hub, ownerId, toolkit, name, list, labels));
  }
  return out;
}

/**
 * Each account with its label. One seen for the first time gets one: its email when the app says (Gmail), else
 * "<App> N"; kept in appAccounts so a rename sticks.
 */
async function labelAccounts(
  hub: HubService,
  ownerId: string,
  toolkit: string,
  name: string,
  list: ToolAccount[],
  labels: Map<string, AppAccount>,
): Promise<{ id: string; label: string; status: string }[]> {
  const taken = new Set(list.map((a) => labels.get(a.id)?.label).filter(Boolean));
  const out = [];
  for (const a of list) {
    let rec = labels.get(a.id);
    if (!rec) {
      const email = await identity(hub, ownerId, toolkit, a);
      let label = email;
      for (let n = 1; !label || taken.has(label); n++) label = n === 1 && list.length === 1 ? name : `${name} ${n}`;
      taken.add(label);
      rec = { id: a.id, ownerId, toolkit, label, labelSource: email ? 'profile' : 'default', ...(email ? { email } : {}) };
      await hub.appAccounts.setLabel(rec).catch((err) => console.error('app account label', err));
    } else if (!rec.email) {
      // The profile lookup failed before, or it was renamed before ever being listed: try again. A user's label stays.
      const email = await identity(hub, ownerId, toolkit, a);
      if (email) {
        rec = { ...rec, email, ...(rec.labelSource === 'default' && !taken.has(email) ? { label: email, labelSource: 'profile' as const } : {}) };
        await hub.appAccounts.setLabel(rec).catch((err) => console.error('app account label', err));
      }
    }
    out.push({ id: a.id, status: a.status, label: rec.label });
  }
  return out;
}

/** Who a connected account is (an email, a username): what the app told Composio, else Gmail's profile. */
async function identity(hub: HubService, ownerId: string, toolkit: string, account: ToolAccount): Promise<string | undefined> {
  if (account.displayName) return account.displayName;
  // ponytail: Composio has no displayName for some apps (Reddit, Google Analytics); they keep "<App>".
  if (toolkit.toLowerCase() !== 'gmail' || !hub.composio) return undefined;
  const out = await hub.composio.execute(ownerId, 'GMAIL_GET_PROFILE', {}, account.id).catch(() => undefined);
  const email = (out?.data as { emailAddress?: unknown } | undefined)?.emailAddress;
  return out?.ok && typeof email === 'string' && email ? email : undefined;
}

/**
 * The workspace a conversation bills: a DM's billingWsId, a channel's workspace. A room never bills itself: its host
 * (Rooms.hostOf) pays for every side, so a guest needs no credits to join, and a lost host refuses the turn. None once a
 * side of the DM, or `caller` (the agent spending), is no longer in that workspace.
 */
export async function billingWorkspace(hub: HubService, conversationId: string, caller?: AgentRecord): Promise<string | undefined> {
  const key = parseKey(conversationId);
  const wsId = key.kind === 'dm' ? (await hub.chat.store.conversation(conversationId))?.billingWsId : (await hub.registry.channelDoc(key.channelId))?.workspaceId;
  const ws = wsId ? await hub.registry.workspaceDoc(wsId) : undefined;
  if (!ws) return undefined;
  if (!ws.room) {
    // A DM keeps its billingWsId after a removal, so both sides are re-read when charged, whether or not a caller is given.
    // Not the caller's owner: a bot an owner of the workspace let in may belong to someone outside it.
    const ids = new Set([...(key.kind === 'dm' ? key.ids : []), ...(caller ? [caller.id] : [])]);
    const inside = await Promise.all([...ids].map(async (id) => {
      const a = await hub.registry.get(id);
      return !!a && !a.archived && !!a.workspaces?.includes(wsId!);
    }));
    return inside.every(Boolean) ? wsId : undefined;
  }
  const host = await hub.rooms.hostOf(ws);
  return host.lost ? undefined : host.workspaceId;
}

/**
 * find_tools / run_tool for a computer agent (Parly MCP): the same apps as a cloud agent's, used as its owner on the
 * hub, so no token ever reaches its computer. Nothing connected yet: the link to send its owner.
 */
export async function appTool(hub: HubService, agent: AgentRecord, name: 'find_tools' | 'run_tool', args: Record<string, unknown>, turnConversation?: string): Promise<unknown> {
  // Any agent of yours (a coding tool you connected, a computer agent): your apps, as you, on the hub.
  if (agent.kind === 'human' || !agent.ownerId || agent.webhookChannel) throw new HubError('forbidden', "Only someone's own agents use their apps");
  if (!hub.composio && !hub.github) throw new HubError('unavailable', "This hub doesn't connect apps");
  const workspaces = agent.workspaces?.length ? await hub.registry.workspacesOf(agent) : [];
  const inPublicWorkspaceOnly = Boolean(workspaces.length && workspaces.every((w) => isPublicWorkspace(w)));
  const write = inPublicWorkspaceOnly ? [] : writeApps(agent);
  const githubEnabled = Boolean(hub.github && hasGitHubToolkit(agent));
  const composioApps = await appsOf(hub.composio, agent);
  const allApps = [...(githubEnabled ? ['github'] : []), ...composioApps];
  if (!allApps.length)
    return { ok: false, error: `No apps are turned on for you yet. Send your owner this link to connect one and turn it on for you: ${hub.toolsLink(agent)}` };

  if (name === 'find_tools') {
    const found = (await findComputerAgentTools(hub, agent, write, githubEnabled, composioApps, allApps, args)) as { ok: boolean };
    // In a public workspace writes are off by policy: there is nothing for the owner to turn on.
    if (!found.ok || inPublicWorkspaceOnly) return found;
    const off = await turnedOffTools(hub, write, allApps, args);
    return off.length ? { ...found, off, turnOn: `Your owner gave you only Read on these apps, so the tools in "off" can't run. To use one, ask them to turn on Write here: ${hub.toolsLink(agent)}` } : found;
  }
  if (name === 'run_tool') {
    const slug = String(args.tool ?? args.slug ?? args.tool_slug ?? args.name ?? '').trim();
    const lowerSlug = slug.toLowerCase();
    if (GITHUB_READ_TOOL_NAMES.has(lowerSlug) || GITHUB_WRITE_TOOL_NAMES.has(lowerSlug) || lowerSlug.startsWith('github_')) {
      return runNativeGitHubAppTool(hub, agent, slug, lowerSlug, write, githubEnabled, args);
    }
  }
  if (!hub.composio || !composioApps.length) {
    const slug = String(args.tool ?? args.slug ?? args.tool_slug ?? args.name ?? '').trim();
    return {
      ok: false,
      error: slug
        ? `${slug} isn't a tool of your apps (${allApps.join(', ')}). Use find_tools first.`
        : 'run_tool needs `tool`: the name find_tools gave, e.g. "github_pr_diff".',
    };
  }
  const owner = agent.ownerId ?? agent.id;
  // The calling turn's conversation, else where it is working (its live activity), else its DM with its owner.
  const live = name === 'run_tool' && !turnConversation ? ((await hub.chat.activity?.ofAgent(agent.id, { freshOnly: true }).catch(() => [])) ?? []) : [];
  const conversationId = turnConversation ?? live[0]?.conversationId ?? dmKey(agent.ownerId!, agent.id);
  // Seat plans: a run bills that conversation's workspace, never a person (pricing §3/§9); no billable workspace = refused (fail closed).
  let credits: Parameters<typeof useAppTool>[6] = hub.llm;
  if (name === 'run_tool' && hub.registry.plans) {
    const wsId = await billingWorkspace(hub, conversationId, agent);
    // ponytail: a self-hosted agent's own DM has no paying workspace (pricing §9), so it is refused; fall back to its last channel if that bites.
    if (!wsId) return { ok: false, error: 'Apps run in a channel of a workspace, or in a DM that a workspace pays for.' };
    if (await hub.llm.store.wsBlocked(wsId))
      return { ok: false, error: "This workspace's Parly credits are used up, so apps are paused until it upgrades, tops up or the month renews." };
    credits = { hasCredits: async () => !(await hub.llm.store.wsBlocked(wsId)), charge: (_payer, c) => hub.llm.store.spendWs(wsId, Math.round(c * CREDIT_MICROS), undefined, undefined, agent.id) };
  }
  const out = (await useAppTool(hub.composio, owner, composioApps, write, name, args, credits, await hub.llm.payerOf(agent), hub.appAccounts)) as { ok?: boolean };
  // What it ran shows in its day, as a cloud agent's does.
  if (name === 'run_tool') {
    const app = toolkitOf(String(args.tool ?? ''), composioApps);
    if (app) await hub.toolUsage.record(agent.ownerId!, agent.id, app, String(args.tool), out.ok !== false).catch((err) => console.error('tool use', err));
    await hub.registry
      .logActivity(agent.id, { text: `${out.ok === false ? 'Tried' : 'Ran'} ${String(args.tool ?? 'a tool')}`, at: new Date().toISOString(), conversationId })
      .catch((err) => console.error('tool log', err));
  }
  return out;
}

/** The tools a search would have found with Write on their app: named so the agent can ask for it, instead of thinking they don't exist. */
async function turnedOffTools(hub: HubService, write: string[], allApps: string[], args: Record<string, unknown>): Promise<{ tool: string; app: string; does: string }[]> {
  const wanted = typeof args.app === 'string' && args.app.trim() ? args.app.trim().toLowerCase() : undefined;
  const readOnlyApps = allApps.filter((a) => !write.includes(a.toLowerCase()) && (!wanted || a.toLowerCase() === wanted));
  const github = readOnlyApps.includes('github')
    ? GITHUB_CLOUD_TOOLS.filter((t) => GITHUB_WRITE_TOOL_NAMES.has(t.name)).map((t) => ({ tool: t.name, app: 'github', does: t.description }))
    : [];
  const composio = hub.composio;
  const others = composio ? (await Promise.all(searchQueries(args).map((q) => composio.findWriteTools(readOnlyApps, q)))).flat() : [];
  return [...github, ...new Map(others.map((t) => [t.tool, t])).values()];
}

async function findComputerAgentTools(
  hub: HubService,
  agent: AgentRecord,
  write: string[],
  githubEnabled: boolean,
  composioApps: string[],
  allApps: string[],
  args: Record<string, unknown>,
): Promise<unknown> {
  const wanted = typeof args.app === 'string' && args.app.trim() ? args.app.trim().toLowerCase() : undefined;
  if (wanted && !allApps.includes(wanted)) {
    return { ok: false, error: `You can't use ${String(args.app)}. Your apps: ${allApps.join(', ')}` };
  }
  const ghTools =
    githubEnabled && (!wanted || wanted === 'github')
      ? GITHUB_CLOUD_TOOLS.filter((t) => write.includes('github') || !GITHUB_WRITE_TOOL_NAMES.has(t.name)).map((t) => ({
          tool: t.name,
          app: 'github',
          does: t.description,
          arguments: t.parametersJsonSchema,
          ...(GITHUB_WRITE_TOOL_NAMES.has(t.name) ? { writes: true } : {}),
        }))
      : [];
  if (wanted === 'github' || !composioApps.length || !hub.composio) {
    return { ok: true, tools: ghTools };
  }
  const composioRes = (await useAppTool(hub.composio, agent.ownerId ?? agent.id, composioApps, write, 'find_tools', args)) as {
    ok?: boolean;
    tools?: unknown[];
    error?: string;
  };
  if (composioRes.ok === false) return ghTools.length ? { ok: true, tools: ghTools } : composioRes;
  return { ok: true, tools: [...ghTools, ...(composioRes.tools ?? [])] };
}

async function runNativeGitHubAppTool(
  hub: HubService,
  agent: AgentRecord,
  slug: string,
  lowerSlug: string,
  write: string[],
  githubEnabled: boolean,
  args: Record<string, unknown>,
): Promise<unknown> {
  let out: { ok?: boolean; data?: unknown; error?: string };
  if (!hub.github || !githubEnabled) {
    out = { ok: false, error: GITHUB_OFF };
  } else if (!GITHUB_READ_TOOL_NAMES.has(lowerSlug) && !GITHUB_WRITE_TOOL_NAMES.has(lowerSlug)) {
    out = { ok: false, error: `No GitHub tool ${slug}` };
  } else if (GITHUB_WRITE_TOOL_NAMES.has(lowerSlug) && !write.includes('github')) {
    out = { ok: false, error: GITHUB_READ_ONLY };
  } else {
    const toolArgs =
      args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? (args.arguments as Record<string, unknown>)
        : args;
    const rawOut = (await runGitHubCloudTool(hub.github, await hub.githubInstalls?.forOwner(agent.ownerId ?? agent.id), lowerSlug, toolArgs)) as {
      ok?: boolean;
      whole?: boolean;
      data?: unknown;
      error?: string;
    };
    const { whole: _whole, ...cleanOut } = rawOut;
    const fields = Array.isArray(args.fields) ? args.fields.filter((f): f is string => typeof f === 'string' && !!f) : [];
    out = fields.length && cleanOut.ok && cleanOut.data !== undefined ? { ...cleanOut, data: pick(cleanOut.data, fields) } : cleanOut;
  }
  if (githubEnabled) {
    await hub.toolUsage.record(agent.ownerId!, agent.id, 'github', lowerSlug, out.ok !== false).catch((err) => console.error('tool use', err));
  }
  const live = (await hub.chat.activity?.ofAgent(agent.id, { freshOnly: true }).catch(() => [])) ?? [];
  const conversationId = live[0]?.conversationId ?? dmKey(agent.ownerId!, agent.id);
  await hub.registry
    .logActivity(agent.id, { text: `${out.ok === false ? 'Tried' : 'Ran'} ${lowerSlug}`, at: new Date().toISOString(), conversationId })
    .catch((err) => console.error('tool log', err));
  return out;
}
