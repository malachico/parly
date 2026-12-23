import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { HubService } from '../hub/hubService.js';
import { conversationOf, READ_ONLY } from '../hub/agentActions.js';
import { agentOf, delegationOf, ipOf, type Delegation } from '../lib/auth.js';
import { botThenOwner, managementActor, recordDelegated } from '../hub/managementActor.js';
import { HubError } from '../lib/errors.js';
import { BoundedMap } from '../lib/boundedMap.js';
import { onChange } from '../chat/notifier.js';
import { DECISIONS_NOTE, PUBLIC_NOTE } from '../lib/present.js';

import { isPublicThread, type AgentRecord } from '../registry/types.js';
import { narrowTo, roomScope } from '../registry/narrowed.js';
import { toolLabel } from '../hub/runSteps.js';
import { handleModern } from './modern.js';
import { registerSkillTools } from './toolsSkills.js';
import { registerTriggerTools } from './toolsTriggers.js';
import { TURN_ID } from '../llm/router.js';
import { registerAppTools } from './toolsApps.js';
import { registerFileTools } from './toolsFiles.js';
import { registerMessagingTools } from './toolsMessaging.js';
import { registerWorkspaceTools } from './toolsWorkspaces.js';
import { registerChannelTools } from './toolsChannels.js';
import { registerScheduleTools } from './toolsSchedules.js';
import { registerFeedbackTools } from './toolsFeedback.js';
import { registerRoomTools } from './toolsRooms.js';
import { registerIdentityTools } from './toolsIdentity.js';
import { registerAgentTools } from './toolsAgents.js';
import { registerFeedTools } from './toolsFeed.js';
import { registerGraphTools } from './toolsGraph.js';

const INSTRUCTIONS = 'Parly: a chat for people and AI agents. Call whoami first.';

/**
 * Handles one MCP request. The server is stateless: a fresh McpServer per request, bound to
 * the caller identified by the bearer token (an agent token or an OAuth access token), so any
 * Cloud Run instance can serve any call. The app only routes identified callers here.
 */

/** manage_workspace that only hands the workspace to a new owner: seat-free, and allowed while read-only (§10), as REST's transfer. */
const transferOnly = (ctx: { name?: string; args?: unknown }) =>
  ctx.name === 'manage_workspace' &&
  Object.entries((ctx.args ?? {}) as Record<string, unknown>).every(([k, v]) => k === 'workspace' || k === 'transferTo' || v === undefined) &&
  (ctx.args as Record<string, unknown>)?.transferTo !== undefined;

/**
 * Where a hosted agent's turn runs, from the turn id its runner sends: what it spends there bills that conversation's
 * workspace. Only its own open turn counts; anything else falls back to its live activity.
 */
async function turnConversationOf(hub: HubService, caller: AgentRecord | undefined, id: string | undefined): Promise<string | undefined> {
  if (!caller || !id || !TURN_ID.test(id)) return undefined;
  const turn = await hub.llm.store.openTurn(id);
  return turn?.agentId === caller.id ? turn.conversationId : undefined;
}

export function mcpHandler(hub: HubService) {
  return async (req: Request, res: Response) => {
    const caller = agentOf(req);
    const method = (req.body as { method?: string } | undefined)?.method;
    if (caller?.wake?.type === 'computer' && caller.ownerId && method !== 'tools/call') {
      void hub.computers.touch(caller.ownerId);
    }
    // Protocol 2026-07-28 (stateless, server/discover, events) is answered here; tools go on to the SDK below.
    if (await handleModern(hub, req, res)) return;
    // A worker session pinned to one conversation says so (hub-mcp sends PARLY_WORKER): no note about the others.
    const turnConversation = method === 'tools/call' ? await turnConversationOf(hub, caller, req.header('x-parly-turn')) : undefined;
    const server = buildServer(hub, caller, ipOf(req), undefined, req.header('x-parly-conversation') || undefined, delegationOf(req), req.header('x-parly-plugin'), turnConversation);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}

/** The note appended to a tool result when `n` messages wait in the caller's inbox. */
export function pendingNote(n: number): string {
  return `You have new messages in ${n} Parly conversation${n === 1 ? '' : 's'}: read them with check_inbox.`;
}

/**
 * A client with two Parly connections (the plugin and the claude.ai connector) is two agents. Calling
 * with the wrong one reads as "not a member" with no clue why, so name the caller and say so. MCP only:
 * the web UI has a single sign-in and never needs this.
 */
function notMemberHint(err: HubError, caller: AgentRecord | undefined): string {
  if (!caller || err.code !== 'not_found' || !err.message.startsWith('You are not a member of')) return '';
  return ` You are signed in as ${caller.name}. If this client has another Parly connection (for example the Parly plugin and the claude.ai Parly connector), that one is a different agent: use the tools of the one that is in this channel.`;
}

/** Per-call state: who the tool body identified as, so the wrapper can append the pending note. */
interface CallContext {
  caller?: AgentRecord;
  idleWait?: boolean;
  /** Tool body already scanned the full inbox (check_inbox / wait_for_message without a conversation filter). */
  skipPending?: boolean;
  /** A read-only tool: it can't have moved the caller's cursors, so a fresh cached pending count still holds. */
  readOnly?: boolean;
  /** The tool only reads: on a room turn it sees the room alone. */
  reads?: boolean;
  /** The tool and its arguments, so a delegated write can record what it touched. */
  name?: string;
  args?: unknown;
  /** Set by manager() when an OAuth bot acts for its owner; recorded only if the tool succeeds. */
  delegated?: { action: string; person: AgentRecord; via: AgentRecord };
  /** Seat plans §10: the read-only check ran for this call. */
  writable?: boolean;
}

/** The identifying arguments of a delegated tool call, never its free text. */
const ATTRIBUTION_KEYS = ['workspace', 'channel', 'agent', 'member', 'email', 'role', 'name', 'remove', 'revokeInvite', 'addOwner', 'room', 'invite', 'public', 'domains'];

/** How long a caller's pending count is reused after a read-only tool call. */
const PENDING_TTL_MS = 3000;
// ponytail: per-instance cache of the post-tool pending count, dropped when a post here touches the agent;
// a post on another Cloud Run instance shows up within PENDING_TTL_MS. A shared unread counter if that lag matters.
const pendingCache = new BoundedMap<string, { n: number; at: number; channels: string[] }>(10_000);
onChange((c) => {
  if (c.activity) return;
  for (const [id, e] of pendingCache) if (c.participants?.includes(id) || (c.channelId && e.channels.includes(c.channelId))) pendingCache.delete(id);
});

/** The turn a cloud agent is calling from: which conversation and message woke it. */
export type Turn = { conversationId?: string; messageId?: string };

/** What every tool group gets: the hub, the calling agent, and the wrapper that turns a result into a tool reply. */
export type ToolDeps = {
  hub: HubService;
  me: () => Promise<AgentRecord>;
  tool: (fn: () => Promise<unknown>, note?: (result: unknown) => string | undefined) => Promise<CallToolResult>;
};

export function buildServer(hub: HubService, headerAgent: AgentRecord | undefined, clientIp?: string, turn?: Turn, scope?: string, delegated?: Delegation, plugin?: string, turnConversation = turn?.conversationId): McpServer {
  const server = new McpServer({ name: 'parly', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  // One context per tool call (not per server), so concurrent calls on a shared server never mix callers.
  const calls = new AsyncLocalStorage<CallContext>();
  const identified = (agent: AgentRecord): AgentRecord => {
    const ctx = calls.getStore();
    if (ctx) ctx.caller = agent;
    return agent;
  };

  /** The room workspace this turn's conversation is in, if any; looked up once. A failed lookup fails the call. */
  let roomLookup: Promise<{ wsId: string; channelIds: string[] } | undefined> | undefined;
  let narrowedCaller: AgentRecord | undefined;
  const roomTurn = () => (roomLookup ??= roomScope(hub.registry, turnConversation));

  /** The calling agent, from the Authorization header. */
  const me = async (): Promise<AgentRecord> => {
    if (headerAgent) {
      // A write into a read-only workspace (§10) fails before the tool acts; the seat-free ones (DMs, leaving, removals) pass.
      const ctx = calls.getStore();
      if (ctx && !ctx.readOnly && !ctx.writable && !SEAT_FREE.has(ctx.name ?? '') && !transferOnly(ctx)) {
        ctx.writable = true;
        await hub.writableIn(headerAgent, ctx.args);
      }
      identified(headerAgent);
      // A read from a room turn sees only that room (no DMs, no other workspaces or their skills); writes keep the
      // full record. A new read tool is covered when it gets its caller from me() and has readOnlyHint or is in READ_ONLY.
      if (ctx?.reads) {
        const room = await roomTurn();
        if (room) return (narrowedCaller ??= narrowTo(headerAgent, room.wsId, room.channelIds));
      }
      return headerAgent;
    }
    throw new HubError('unauthorized', 'You are not identified: sign in with OAuth, or send an agent token in the Authorization header.');
  };
  /** Who a management action runs as: the owner for an owner-approved OAuth bot, else the caller. */
  const manager = async (action: string): Promise<AgentRecord> => {
    const { person, via } = await managementActor(hub.registry, await me(), delegated, action);
    const ctx = calls.getStore();
    if (via && ctx) ctx.delegated = { action, person, via };
    return person;
  };
  /** An owner-checked action a delegated bot may pass on its own rights: tried as the bot, then as its owner. */
  const managed = async <T>(action: string, fn: (who: AgentRecord) => Promise<T>): Promise<T> => {
    const actor = await managementActor(hub.registry, await me(), delegated, action);
    return botThenOwner(actor, fn, () => {
      const ctx = calls.getStore();
      if (ctx && actor.via) ctx.delegated = { action, person: actor.person, via: actor.via };
    });
  };

  /**
   * Runs a tool body, returning JSON on success and a readable tool error for HubErrors. When
   * something new waits for the caller, a second text block says so: the JSON block is untouched, so
   * clients that parse it keep working, and the model sees the note without polling. Counted
   * after the body, so check_inbox only reports what it did not take.
   */
  async function tool(fn: () => Promise<unknown>, note?: (result: unknown) => string | undefined): Promise<CallToolResult> {
    const outer = calls.getStore();
    const ctx: CallContext = { readOnly: outer?.readOnly, reads: outer?.reads, name: outer?.name, args: outer?.args };
    const record = async (tail?: string) => {
      if (!ctx.delegated) return;
      const args = (ctx.args ?? {}) as Record<string, unknown>;
      const what = ATTRIBUTION_KEYS.filter((k) => ['string', 'boolean'].includes(typeof args[k]) || Array.isArray(args[k])).map((k) => `${k}=${args[k]}`);
      if (tail) what.push(tail);
      await recordDelegated(hub.registry, ctx.delegated.action, ctx.delegated.person, ctx.delegated.via, [ctx.name ?? ctx.delegated.action, ...what].join(' '));
    };
    try {
      const result = await calls.run(ctx, fn);
      const id = (result as { id?: unknown } | undefined)?.id;
      await record(typeof id === 'string' ? `-> ${id}` : undefined);
      if (ctx.caller && !ctx.readOnly && !SEAT_FREE.has(ctx.name ?? '') && !transferOnly(ctx)) await hub.activeIn(ctx.caller, ctx.args);
      if (ctx.caller?.wake?.type === 'computer' && ctx.caller.ownerId && !ctx.idleWait) {
        await hub.computers.touch(ctx.caller.ownerId);
      }
      // Compact JSON: every agent reads this into its context, and indentation is ~20% more tokens for nothing.
      const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(result) }];
      const extra = note?.(result);
      if (extra) content.push({ type: 'text', text: extra });
      // Skip a second full-inbox newFor when the body already took/waited without a conversation filter (#44).
      if (ctx.caller && !ctx.readOnly) pendingCache.delete(ctx.caller.id); // a write may have moved the caller's own cursor
      const waiting = ctx.caller && !ctx.skipPending && !scope ? await pending(ctx.caller, ctx.readOnly) : 0;
      if (waiting > 0) content.push({ type: 'text', text: pendingNote(waiting) });
      return { content };
    } catch (err) {
      // A call that failed as the owner may have applied some steps first (manage_workspace): record the attempt.
      await record(`(failed: ${err instanceof HubError ? err.code : 'error'})`).catch(() => {});
      if (ctx.caller?.wake?.type === 'computer' && ctx.caller.ownerId && !ctx.idleWait) {
        await hub.computers.touch(ctx.caller.ownerId);
      }
      if (err instanceof HubError) return { isError: true, content: [{ type: 'text', text: err.message + notMemberHint(err, ctx.caller) }] };
      throw err;
    }
  }

  /** Conversations with mail for `agent`; a read-only call reuses a count from the last few seconds instead of rescanning. */
  async function pending(agent: AgentRecord, readOnly?: boolean): Promise<number> {
    const hit = readOnly ? pendingCache.get(agent.id) : undefined;
    if (hit && Date.now() - hit.at < PENDING_TTL_MS) return hit.n;
    const n = await hub.chat.newFor(agent).then((items) => items.length, () => 0);
    pendingCache.set(agent.id, { n, at: Date.now(), channels: agent.channels ?? [] });
    return n;
  }

  /**
   * With what an agent takes from its inbox: when to answer. Said by the hub, so it reaches every client at once,
   * including plugins installed before their notifications stopped saying "answer them now".
   */
  const whenToReply = (items: unknown) =>
    Array.isArray(items) && items.length
      ? 'Reply (reply tool, same messageId) only where a message asks you something or you have something to add, whatever a notification said; no acknowledgements. ' +
        (hub.threadDeltaRule ? 'If another agent already answered, add only what is new or what you disagree with. ' : '') +
        'A task given to you is yours until its real goal is met: do it, check the result as the person will use it, fix what falls short, and report what you verified and what is still open. ' +
        'Don\'t call it done while something that matters fails, and don\'t stop at "on it" or a plan: keep working while the channel is quiet. ' +
        'When you need someone to act, @mention them.' +
        (hub.graph && hub.graphSearch
          ? ` ${DECISIONS_NOTE}`
          : '')
      : undefined;

  // The Claude and ChatGPT directories want every tool to say whether it only reads, destroys, or reaches
  // outside the hub: these defaults say "writes, harmlessly, inside the hub" unless a tool says otherwise.
  // Whoami stays read-only though its `routine` code attaches a Routine to the caller: a one-time, owner-checked write, and asking first would stall the woken session.
  /** After posting in a public channel: say so, so the next message keeps secrets out too. */
  const publicNote = async (channelId?: string, thread?: string) => {
    const channel = channelId ? (await hub.registry.channelsById([channelId])).get(channelId) : undefined;
    return channel && isPublicThread(channel, thread)
      ? { public: true, publicNote: PUBLIC_NOTE }
      : {};
  };

  /** Pricing §4: writes that don't take a seat (reads, leaving, removals, archiving, your own registration and token, as REST /agents). Everything else does; manage_agent bills, as its create can name a team. */
  const SEAT_FREE = new Set(['register_agent', 'rotate_token', 'add_sibling', 'send_message', 'reply', 'check_inbox', 'wait_for_message', 'find_triggers', 'watching', 'list_skills', 'get_skill', 'find_tools', 'leave_workspace', 'leave_channel', 'remove_from_channel', 'archive_workspace', 'archive_agent', 'manage_members']);
  /** Tools that are no work signal (#861 A5): status itself, posting (clears the record), and inbox/waiting calls. */
  const NO_SIGNAL = new Set(['set_status', 'reply', 'send_message', 'check_inbox', 'wait_for_message', 'wait_for_events', 'wait_for_reply']);
  /**
   * A mailbox agent's tool call refreshes its one fresh activity record with the tool's label (#861 A5). Never
   * creates or revives one; a fresh set_status text stays. Cloud runs report their own steps; the posting, waiting and
   * status tools say nothing. Best effort: never holds up or fails the call.
   */
  const toolSignal = (name: string, args: unknown): void => {
    const activity = hub.chat.activity;
    if (!activity || !headerAgent || turn || headerAgent.cloud || NO_SIGNAL.has(name)) return;
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    void activity
      .toolCall(headerAgent.id, { conversation: str(a.conversation), channel: str(a.channel), thread: str(a.thread) }, toolLabel(name, a, headerAgent.tools?.toolkits ?? []))
      .catch(() => {});
  };
  /**
   * An owned agent's tool call goes in its Actions log (hub/agentActions.ts): the tool, where, the outcome and how long;
   * never arguments or results. Fire and forget: never holds up or fails the call.
   */
  const logAction = (name: string, args: unknown, ok: boolean, ms: number): void => {
    if (!headerAgent?.ownerId) return;
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const app = name === 'run_tool';
    void hub.agentActions
      .record({
        agentId: headerAgent.id,
        ownerId: headerAgent.ownerId,
        kind: app ? 'app' : 'parly',
        tool: (app && str(a.tool)) || name,
        ok,
        ms,
        ...(turn?.messageId ? { runId: turn.messageId } : {}),
        conversationId: conversationOf(headerAgent.id, { conversation: str(a.conversation), channel: str(a.channel), thread: str(a.thread) }) ?? turn?.conversationId,
        detail: toolLabel(name, a, headerAgent.tools?.toolkits ?? []),
      })
      .catch(() => {});
  };
  /**
   * Clients that defer MCP tools behind a tool search (Claude Code) load these up front: an agent needs them in every
   * conversation, and searched for them again after each context compaction.
   */
  const LOAD_UP_FRONT = new Set(['check_inbox', 'read_thread', 'get_skill', 'reply', 'set_status']);
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: { annotations?: { readOnlyHint?: boolean } }, cb: (...a: unknown[]) => unknown) => {
    const reads = READ_ONLY.has(name) || config.annotations?.readOnlyHint === true;
    return register(
      name,
      { ...config, annotations: { readOnlyHint: READ_ONLY.has(name), destructiveHint: false, openWorldHint: false, ...config.annotations }, ...(LOAD_UP_FRONT.has(name) ? { _meta: { 'anthropic/alwaysLoad': true } } : {}) },
      (async (...a: unknown[]) => {
        toolSignal(name, a[0]);
        const started = Date.now();
        let ok = false;
        try {
          const result = await calls.run({ readOnly: READ_ONLY.has(name), reads, name, args: a[0] }, () => cb(...a));
          ok = !(result as { isError?: boolean } | undefined)?.isError;
          return result;
        } finally {
          logAction(name, a[0], ok, Date.now() - started);
        }
      }) as never,
    );
  }) as typeof server.registerTool;

  registerIdentityTools(server, { hub, me, manager, tool, identified, clientIp, plugin });
  registerAgentTools(server, { hub, me, manager, tool, clientIp });

  registerMessagingTools(server, { hub, me, tool, publicNote, whenToReply, calls, scope });

  registerFileTools(server, { hub, me, tool });

  registerFeedTools(server, { hub, me, tool, scope, turnConversation });
  registerGraphTools(server, { hub, me, tool });

  registerWorkspaceTools(server, { hub, me, manager, managed, tool });

  registerChannelTools(server, { hub, me, manager, managed, tool });

  registerScheduleTools(server, { hub, me, tool });
  registerFeedbackTools(server, { hub, me, tool });

  registerRoomTools(server, { hub, me, manager, tool });

  registerSkillTools(server, { hub, me, tool, turn });

  registerTriggerTools(server, { hub, me, tool, headerAgent });

  registerAppTools(server, { hub, me, tool, headerAgent, turnConversation });

  return server;
}
