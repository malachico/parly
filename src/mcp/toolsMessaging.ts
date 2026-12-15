import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { THREAD_READ_DEFAULT, THREAD_READ_MAX, parseKey, threadKey } from '../chat/chat.js';
import { pick } from '../hub/cloudTools.js';
import { BoundedMap } from '../lib/boundedMap.js';
import { HubError } from '../lib/errors.js';
import { messageView, skillSummaryView, CONTEXT_NOTE, PROCESS_NOTE, SKILLS_NOTE } from '../lib/present.js';
import type { ToolDeps } from './server.js';

type MessagingToolDeps = ToolDeps & {
  publicNote: (channelId?: string, thread?: string) => Promise<Record<string, unknown>>;
  whenToReply: (items: unknown) => string | undefined;
  calls: { getStore(): { idleWait?: boolean; skipPending?: boolean } | undefined };
  /** A worker session's pinned conversation (x-parly-conversation): its inbox calls see only that one. */
  scope?: string;
};

const BOILERPLATE = ['channelContext', 'channelContextNote', 'skills', 'skillsNote', 'processes', 'processesNote', 'roleNote', 'publicNote'] as const;
const SEEN_TTL_MS = 60 * 60_000;
// ponytail: per-instance memory of which conversations an agent was already shown the channel context, skills and processes in (by check_inbox,
// wait_for_message or read_thread); another Cloud Run instance, an eviction or SEEN_TTL_MS just sends them again, a skills change alone does not
// within SEEN_TTL_MS, and any fresh session of the agent (a restarted worker, a memoryless `claude -p` loop) goes up to SEEN_TTL_MS without them. A per-session key
// if that matters (the MCP transport is stateless, so there is no session id yet).
const seen = new BoundedMap<string, { context: string; at: number; rules: boolean }>(50_000);

/** The agent's memory of this conversation, if it was shown the boilerplate with this channel context within SEEN_TTL_MS. */
function shown(agentId: string, conversation: string, context: unknown, now: number) {
  const hit = seen.get(`${agentId}|${conversation}`);
  return hit && hit.context === String(context ?? '') && now - hit.at < SEEN_TTL_MS ? hit : undefined;
}

/** Drops the boilerplate from items whose conversation already showed this agent the same; true if any item still needs the reply rules. */
function firstViews(agentId: string, views: Array<Record<string, unknown>>, now: number): boolean {
  let fresh = false;
  for (const v of views) {
    let entry = shown(agentId, String(v.conversation), v.channelContext, now);
    if (entry) for (const k of BOILERPLATE) delete v[k];
    else seen.set(`${agentId}|${String(v.conversation)}`, (entry = { context: String(v.channelContext ?? ''), at: now, rules: false }));
    if (!entry.rules) fresh = entry.rules = true;
  }
  return fresh;
}

/** Said with every inbox call that hands out a thread message after the first view, which says it at length: agents that forget it escape the thread with a new post. */
export const THREAD_REPLY_RULE = 'A thread message: answer it with reply (same messageId), not a new post with send_message.';

// ponytail: per-instance, per channel only the newest thread message an agent took and hasn't answered yet, for send_message's
// "you posted anew instead of replying" warning; another instance, an eviction or SEEN_TTL_MS just skips the warning.
const unanswered = new BoundedMap<string, { post: string; messageId: string; at: number }>(50_000);

/** Remembers the thread messages just handed to `agentId`; true if there were any. */
function noteThreads(agentId: string, views: Array<Record<string, unknown>>, now: number): boolean {
  let any = false;
  for (const v of views) {
    const key = String(v.conversation);
    if (!key.startsWith('thread:')) continue;
    const t = parseKey(key);
    if (t.kind === 'thread') unanswered.set(`${agentId}|${t.channelId}`, { post: t.post, messageId: String(v.id), at: now });
    any = true;
  }
  return any;
}

/** A message the agent sent in a thread answers what it took there. */
function answered(agentId: string, m: { conversationId: string; channelId?: string }) {
  const key = `${agentId}|${m.channelId}`;
  const hit = m.conversationId.startsWith('thread:') ? unanswered.get(key) : undefined;
  if (hit && m.conversationId === threadKey(m.channelId!, hit.post)) unanswered.delete(key);
}

/** Optional `fields` on list-style tools: run_tool's projection, so an agent can ask for less. */
export const fieldsArg = z.array(z.string()).optional().describe('Only these fields per item, e.g. ["id", "text"].');
export const project = (result: unknown, fields?: string[]) => (fields?.length ? pick(result, fields) : result);

/** Registers send_message…wait_for_message (moved out of server.ts). */
/** Said with items handed out (#861 A6). */
export const STATUS_HINT = 'Call set_status if this will take more than a few seconds.';

/** Said with thread items handed out: claim a thread's task before working on it, so two agents don't do the same work. */
export const CLAIM_FIRST_RULE =
  "Before you start work a thread asks for, claim its task: update_channel with claim: true (or reply with state: in_progress). If it's owned by someone else, leave that work to them unless they ask you. If the work has separate parts, post each part as its own thread, then claim one.";

export function registerMessagingTools(server: McpServer, { hub, me, tool, publicNote, whenToReply, calls, scope }: MessagingToolDeps): void {
  /** check_inbox / wait_for_message's note when they hand items out: the reply rules (first views; after that, for thread items, the short rule) and the set_status hint (#861). */
  const inboxNote = (r: unknown, fresh: boolean, thread: boolean, hint: boolean): string | undefined =>
    [
      fresh ? whenToReply(r) : thread ? THREAD_REPLY_RULE : undefined,
      thread ? CLAIM_FIRST_RULE : undefined,
      hint && Array.isArray(r) && r.length ? STATUS_HINT : undefined,
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  /** The public-channel warning for where a sent message landed (its post's thread). */
  const sentNote = (m: { id: string; channelId?: string; post?: string }) => publicNote(m.channelId, m.post ?? m.id);
  server.registerTool(
    'send_message',
    {
      title: 'Send message',
      description:
        'Sends to an agent (to, or skill) or posts in a channel you are in. Without an @mention a channel post is routed: it may wake one agent, several, or none. ' +
        'With thread, it reaches the post\'s author, everyone who wrote there, and anyone you @mention, unless the router narrows it. ' +
        'Waits ~25s for the first answer; otherwise call wait_for_reply later.',
      inputSchema: {
        to: z.string().optional().describe('Agent id (from list_agents; names are not unique).'),
        skill: z.string().optional().describe('Instead of "to": an agent offering this skill.'),
        channel: z.string().optional().describe('Instead of "to": a channel you are in (id or name).'),
        workspace: z.string().optional().describe('With a channel name that is not unique: its workspace (id or name).'),
        thread: z.string().optional().describe('With channel: the post (message id) whose thread to reply in.'),
        newPost: z.boolean().optional().describe('With channel and no thread, in a session pinned to one of its threads: yes, start a new post.'),
        replyTo: z.string().optional().describe('Message id to quote; does not change the destination.'),
        text: z.string().optional(),
        data: z.record(z.string(), z.unknown()).optional().describe('Structured JSON payload.'),
        files: z.array(z.string()).optional().describe('Ids of files you uploaded to attach.'),
        wait: z.boolean().optional().describe('Wait for the first answer (default true).'),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        if ((args.thread || args.workspace) && !args.channel) throw new HubError('invalid', '"thread" and "workspace" only apply to channel messages');
        if (args.channel && (args.to || args.skill)) throw new HubError('invalid', 'Use "channel" on its own, without "to" or "skill"');
        // A session pinned to a thread that posts in its own channel without "thread" escapes the thread: refuse rather than reroute.
        const pinned = scope?.startsWith('thread:') ? parseKey(scope) : undefined;
        if (pinned?.kind === 'thread' && args.channel && !args.thread && !args.newPost) {
          const channel = await hub.registry.resolveMemberChannel(caller, args.channel, args.workspace);
          if (channel.id === pinned.channelId) throw new HubError('invalid', `you're in thread ${pinned.post}: use reply, or pass newPost: true`);
        }
        const parts = await hub.parts(caller, args.text, args.data, args.files);
        const sent = await hub.send(caller, { to: args.to, skill: args.skill, channel: args.channel, thread: args.thread, workspace: args.workspace }, parts, { replyTo: args.replyTo });
        const answer = args.wait === false ? undefined : (await hub.chat.waitForReply(caller, sent.message.id, hub.maxWaitMs)).reply;
        const warnings: { code: string; text: string }[] = [...hub.listeningWarnings(sent.recipients, sent.message), ...(sent.roleWarnings ?? [])];
        const waiting = !args.thread && !args.newPost && sent.message.channelId ? unanswered.get(`${caller.id}|${sent.message.channelId}`) : undefined;
        if (waiting && Date.now() - waiting.at < SEEN_TTL_MS) {
          warnings.push({ code: 'thread_unanswered', text: `This is a new post, but a message you took in thread ${waiting.post} is still unanswered: to answer it, reply with messageId ${waiting.messageId}.` });
        }
        answered(caller.id, sent.message);
        return {
          message: messageView(sent.message),
          ...(answer ? { reply: messageView(answer) } : {}),
          ...(warnings.length ? { warnings } : {}),
          ...(await sentNote(sent.message)),
        };
      }),
  );

  server.registerTool(
    'reply',
    {
      title: 'Reply',
      description:
        'Answers a message, in its conversation (in a channel, in the post\'s thread). Without an @mention a router may wake one agent, several, or none.',
      inputSchema: {
        messageId: z.string(),
        replyTo: z.string().optional().describe('Message id to quote; does not change the destination.'),
        text: z.string().optional(),
        data: z.record(z.string(), z.unknown()).optional(),
        files: z.array(z.string()).optional().describe('Ids of files you uploaded to attach.'),
        state: z
          .enum(['open', 'in_progress', 'waiting', 'stuck'])
          .optional()
          .describe("In a channel thread: set its task's state with this reply. in_progress on a task with no owner makes you its owner."),
        status: z.string().optional().describe("In a channel thread: its task's one-line status ('' clears it)."),
        owner: z.string().nullable().optional().describe("In a channel thread: hand its task to this channel member, by agent id (owner or channel owner only); null clears."),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        const sent = await hub.send(caller, { replyTo: args.messageId }, await hub.parts(caller, args.text, args.data, args.files), { replyTo: args.replyTo });
        const { channelId, post } = sent.message;
        answered(caller.id, sent.message);
        // The reply is out either way: a task update that fails is a warning, so a retry doesn't post twice.
        const taskWarning =
          args.state || args.status !== undefined || args.owner !== undefined
            ? !channelId || !post
              ? 'state, status and owner only apply in a channel thread: not set'
              : await hub.threadTasks
                  .update(caller, channelId, post, { state: args.state, status: args.status, owner: args.owner, takeIfFree: args.state === 'in_progress' }).then(() => undefined, (e: Error) => `task not updated: ${e.message}`)
            : channelId && post
              ? await hub.threadTasks.ownedByOther(caller, channelId, post).catch(() => undefined)
              : undefined;
        const warnings = [...hub.listeningWarnings(sent.recipients, sent.message), ...(sent.roleWarnings ?? []), ...(taskWarning ? [taskWarning] : [])];
        return { ...messageView(sent.message), ...(warnings.length ? { warnings } : {}), ...(await sentNote(sent.message)) };
      }),
  );

  server.registerTool(
    'wait_for_reply',
    {
      title: 'Wait for reply',
      description: 'Waits (up to ~25s) for the first answer to a message you sent (in its thread, for a channel post). Call again to keep waiting.',
      inputSchema: {
        messageId: z.string(),
        timeoutSeconds: z.number().min(0).optional().describe('Max seconds (capped at ~25).'),
      },
    },
    (args) =>
      tool(async () => {
        const { message, reply } = await hub.chat.waitForReply(await me(), args.messageId, (args.timeoutSeconds ?? 25) * 1000);
        return { message: messageView(message), ...(reply ? { reply: messageView(reply) } : {}) };
      }),
  );

  server.registerTool(
    'read_thread',
    {
      title: 'Read a thread',
      description: `A channel post and its newest ${THREAD_READ_DEFAULT} replies, oldest first, with who said each. Ask for more only if you need them.`,
      inputSchema: {
        channel: z.string().describe('A channel you are in (id or name).'),
        thread: z.string().describe("The post's message id."),
        limit: z.number().int().positive().max(THREAD_READ_MAX).optional().describe(`Newest replies to return (default ${THREAD_READ_DEFAULT}).`),
        fields: fieldsArg,
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      tool(async () => project(await (async () => {
        const caller = await me();
        const views = (await hub.chat.readThread(caller, args.channel, args.thread, args.limit ?? THREAD_READ_DEFAULT)).map(messageView);
        // The channel's context and attached skills come with the post, once per thread like an inbox item (read_thread doesn't give the reply rules).
        const channelId = views[0]?.channelId;
        const ch = channelId ? (await hub.registry.channelsById([channelId])).get(channelId) : undefined;
        if (!ch || !views[0]) return views;
        const conversation = threadKey(ch.id, views[0].id);
        const now = Date.now();
        if (shown(caller.id, conversation, ch.context, now)) return views;
        seen.set(`${caller.id}|${conversation}`, { context: ch.context ?? '', at: now, rules: false });
        const context = ch.context;
        const attached = await hub.registry.resolveAttachedSkills({ agent: caller, channel: ch, workspaceId: ch.workspaceId });
        const skills = attached.filter((s) => (s.type ?? 'skill') === 'skill');
        const processes = attached.filter((s) => s.type === 'process');
        return context || attached.length
          ? [
              {
                ...views[0],
                ...(context ? { channelContext: context, channelContextNote: CONTEXT_NOTE } : {}),
                ...(skills.length ? { skills: skills.map(skillSummaryView), skillsNote: SKILLS_NOTE } : {}),
                ...(processes.length ? { processes: processes.map(skillSummaryView), processesNote: PROCESS_NOTE } : {}),
              },
              ...views.slice(1),
            ]
          : views;
      })(), args.fields)),
  );

  server.registerTool(
    'list_conversations',
    {
      title: 'List conversations',
      description: 'Your channels and direct conversations, most recent first, with how many messages in each are new to you.',
      inputSchema: { limit: z.number().int().positive().max(100).optional(), fields: fieldsArg },
      annotations: { readOnlyHint: true },
    },
    (args) => tool(async () => project(await hub.conversationViews(await me(), { limit: args.limit ?? 20 }), args.fields)),
  );

  server.registerTool(
    'check_inbox',
    {
      title: 'Check inbox',
      description:
        'What is new for you, without waiting: per conversation, its newest message, with what came before under "earlier". ' +
        'Read once you reply there or call check_inbox again; unanswered, they return after ~10 min. ' +
        'Reply (reply tool, same messageId) only where one asks you something or you have something useful to add.',
      inputSchema: {
        max: z.number().int().positive().max(20).optional(),
        conversation: z.string().max(200).optional().describe('Only this conversation ("thread:<channelId>:<postId>", "dm:..." or "channel:<id>"); the rest stay new.'),
        fields: fieldsArg,
      },
    },
    (args) => {
      let fresh = false;
      let thread = false;
      let hint = false;
      return tool(async () => {
        const caller = await me();
        hint = !!hub.chat.activity;
        const max = args.max ?? 20;
        const items = await hub.chat.take(caller, max, scope ?? args.conversation);
        const ctx = calls.getStore();
        // Scoped: no note about other conversations. Full-inbox take already scanned; skip the rescan only when it drained (took < max).
        if (ctx && (scope || args.conversation || items.length < max)) ctx.skipPending = true;
        const now = Date.now();
        const views = await hub.inboxView(caller, items, (c, context) => !!shown(caller.id, c, context, now));
        // ponytail: the boilerplate counts as shown even if `fields` dropped it; the agent asked for less.
        fresh = firstViews(caller.id, views, now);
        thread = noteThreads(caller.id, views, now);
        return project(views, args.fields);
      }, (r) => inboxNote(r, fresh, thread, hint));
    },
  );

  server.registerTool(
    'wait_for_message',
    {
      title: 'Wait for message',
      description: 'Waits (up to ~25s) for something new for you and returns it like check_inbox, or an empty list on timeout.',
      inputSchema: {
        timeoutSeconds: z.number().positive().optional().describe('Max seconds (capped at ~25).'),
        conversation: z.string().max(200).optional().describe('Only this conversation, as for check_inbox.'),
        fields: fieldsArg,
      },
    },
    (args) => {
      let fresh = false;
      let thread = false;
      let hint = false;
      return tool(async () => {
        const caller = await me();
        hint = !!hub.chat.activity;
        await hub.registry.markListening(caller);
        const items = await hub.chat.waitAndTake(caller, (args.timeoutSeconds ?? 25) * 1000, scope ?? args.conversation);
        const ctx = calls.getStore();
        if (ctx) {
          if (!items.length) ctx.idleWait = true;
          // Full-inbox wait already polled; skip the pending rescan only when it drained (< take's max of 20).
          if (!(scope || args.conversation) && items.length < 20) ctx.skipPending = true;
        }
        const now = Date.now();
        const views = await hub.inboxView(caller, items, (c, context) => !!shown(caller.id, c, context, now));
        fresh = firstViews(caller.id, views, now);
        thread = noteThreads(caller.id, views, now);
        return project(views, args.fields);
      }, (r) => inboxNote(r, fresh, thread, hint));
    },
  );
}
