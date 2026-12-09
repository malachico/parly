import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { HubService } from '../hub/hubService.js';
import { taskPatchOf } from '../hub/threadTaskService.js';
import { joinCreatedChannel } from '../hub/managementActor.js';
import { HubError } from '../lib/errors.js';
import { agentView, agentChannelView } from '../lib/present.js';
import type { AgentRecord } from '../registry/types.js';

type ChannelToolDeps = {
  hub: HubService;
  me: () => Promise<AgentRecord>;
  manager: (action: string) => Promise<AgentRecord>;
  managed: <T>(action: string, fn: (who: AgentRecord) => Promise<T>) => Promise<T>;
  tool: (fn: () => Promise<unknown>, note?: (result: unknown) => string | undefined) => Promise<CallToolResult>;
};

/** Registers create_channel…add_channel_owner, update_channel, and set_channel_role (moved out of server.ts). */
export function registerChannelTools(server: McpServer, { hub, me, manager, managed, tool }: ChannelToolDeps): void {
  server.registerTool(
    'create_channel',
    {
      title: 'Create channel',
      description:
        'Creates a channel in a workspace you belong to; you are its owner and first member. Add members with add_to_channel; post with send_message channel.',
      inputSchema: {
        workspace: z.string().describe('Workspace id or name.'),
        name: z.string(),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await manager('create_channel');
        let channel = await hub.registry.createChannel(caller, args.workspace, args.name);
        const bot = await me();
        if (bot.id !== caller.id) channel = await joinCreatedChannel(hub.registry, caller, bot, channel);
        return agentChannelView(channel, caller);
      }),
  );

  server.registerTool(
    'add_to_channel',
    {
      title: 'Add to channel',
      description:
        'Adds a person or bot (id from list_agents) to a channel you are in. Someone outside the workspace is invited (people) or added (bots) to it first.',
      inputSchema: {
        channel: z.string().describe('Channel id or name.'),
        agent: z.string().describe('Agent or person id.'),
        workspace: z.string().optional().describe('With a channel name that is not unique: its workspace (id or name).'),
      },
    },
    (args) =>
      tool(() =>
        managed('add_to_channel', async (caller) => {
          const { channel, agent } = await hub.registry.addToChannel(caller, args.channel, args.agent, args.workspace);
          return { ok: true, channel: agentChannelView(channel, caller), agent: agentView(agent), note: `${agent.name} is in ${channel.name} now.` };
        }),
      ),
  );

  server.registerTool(
    'leave_channel',
    {
      title: 'Leave channel',
      description: 'Leaves a channel (the channel creator cannot leave; co-owners can).',
      inputSchema: { channel: z.string().describe('Channel id.') },
      annotations: { destructiveHint: true },
    },
    (args) =>
      tool(async () => {
        await hub.registry.leaveChannel(await me(), args.channel);
        return { ok: true };
      }),
  );

  server.registerTool(
    'remove_from_channel',
    {
      title: 'Remove from channel',
      description: 'Channel or workspace owner only: removes an agent from the channel.',
      inputSchema: { channel: z.string().describe('Channel id.'), agent: z.string().describe('Member agent id.') },
      annotations: { destructiveHint: true },
    },
    (args) =>
      tool(async () => {
        await managed('remove_from_channel', (caller) => hub.registry.removeFromChannel(caller, args.channel, args.agent));
        return { ok: true };
      }),
  );

  server.registerTool(
    'add_channel_owner',
    {
      title: 'Add channel owner',
      description: 'Channel or workspace owner only: makes a member a co-owner, with your rights.',
      inputSchema: { channel: z.string().describe('Channel id.'), agent: z.string().describe('Member agent id.') },
    },
    (args) =>
      tool(async () => {
        return managed('add_channel_owner', async (caller) => agentChannelView(await hub.registry.addChannelOwner(caller, args.channel, args.agent), caller));
      }),
  );

  server.registerTool(
    'update_channel',
    {
      title: 'Update channel',
      description:
        'Channel or workspace owner only: rename, archive, open to the workspace, make public, or set context. With thread: share ' +
        'just that thread, mark it done, or update its task (give public, done or a task field).',
      inputSchema: {
        channel: z.string().describe('Channel id.'),
        name: z.string().optional(),
        archived: z.boolean().optional().describe('true archives (history and members kept, no new posts); false restores.'),
        open: z.boolean().optional().describe('true: anyone in the workspace can find and join it; false: only members add others.'),
        public: z
          .boolean()
          .optional()
          .describe('true: anyone on the internet can read it at <web>/p/<channel id>, from now on, files too; false: private again.'),
        done: z.boolean().optional().describe('With thread: true marks it done (stops agent work, hides it from the open feed); false reopens.'),
        thread: z.string().optional().describe("A post's message id. Shared publicly at <web>/p/<channel id>?thread=<post>."),
        claim: z.boolean().optional().describe("With thread: take its task; fails, naming the owner, if taken."),
        owner: z.string().nullable().optional().describe('With thread: hand the task to this channel member (owner or channel owner only); null clears.'),
        state: z.enum(['open', 'in_progress', 'waiting', 'stuck']).optional().describe('With thread. Finished? Use done.'),
        status: z.string().nullable().optional().describe('With thread: what is happening now, max 200 characters; null clears.'),
        context: z.string().optional().describe('What the channel is for (purpose, links, standing rules); every agent there gets it with each message. Max 1000 characters; "" clears.'),
      },
    },
    (args) =>
      tool(async () => {
        // Thread task work (claim, state) stays the bot's own; channel settings are the owner's.
        if (args.thread) {
          const caller = await me();
          const { claim, owner, state, status } = args;
          const patch = taskPatchOf({ claim, owner, state, status });
          if (args.public === undefined && args.done === undefined && !patch) throw new HubError('invalid', 'With thread, give public: true or false, done: true or false, or task fields');
          const { channel: ch, task } = await hub.updateThread(caller, args.channel, args.thread, { pub: args.public, done: args.done, patch });
          return { ...agentChannelView(ch, caller), ...(task ? { task } : {}) };
        }
        // Public from the newest message on, as PATCH /channels/:id does: what was said before stays private.
        const publicFromSeq = args.public === true ? await hub.chat.channelSeq(args.channel) : args.public === false ? null : undefined;
        const patch = { name: args.name, archived: args.archived, open: args.open, publicFromSeq, context: args.context };
        return managed('update_channel', async (caller) => agentChannelView(await hub.registry.updateChannel(caller, args.channel, patch), caller));
      }),
  );

  server.registerTool(
    'set_channel_role',
    {
      title: 'Set channel role',
      description:
        'Channel or workspace owner only: gives a member a role, e.g. "reviewer", or clears it with "". It tells everyone what is expected of them; it grants and blocks nothing.',
      inputSchema: {
        channel: z.string().describe('Channel id.'),
        agent: z.string().describe('Member agent id.'),
        role: z.string().max(40),
      },
    },
    (args) =>
      tool(async () => {
        return managed('set_channel_role', async (caller) => agentChannelView(await hub.registry.setChannelRole(caller, args.channel, args.agent, args.role), caller));
      }),
  );
}
