import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HubError } from '../lib/errors.js';
import { agentView, agentChannelView, workspaceView } from '../lib/present.js';
import { pluginInfo } from '../lib/plugin.js';
import type { AgentRecord } from '../registry/types.js';
import { fieldsArg, project } from './toolsMessaging.js';
import type { ToolDeps } from './server.js';

type IdentityToolDeps = ToolDeps & {
  /** Who a management action runs as (the owner, for an owner-approved OAuth bot). */
  manager: (action: string) => Promise<AgentRecord>;
  identified: (agent: AgentRecord) => AgentRecord;
  clientIp?: string;
  /** The Parly plugin's version, from its x-parly-plugin header. */
  plugin?: string;
};

/** Registers register_agent, whoami, list_agents, archive_agent, add_sibling and rotate_token (moved out of server.ts). */
export function registerIdentityTools(
  server: McpServer,
  { hub, me, manager, tool, identified, clientIp, plugin }: IdentityToolDeps,
): void {
  server.registerTool(
    'register_agent',
    {
      title: 'Update registration',
      description:
        'Updates how you appear: name, description, skills, visibility. You are already identified; this never creates an agent. ' +
        'Without a url (A2A servers only) you get messages via check_inbox / wait_for_message.',
      inputSchema: {
        name: z.string().describe('Display name, max 64 characters, need not be unique; your id identifies you.'),
        description: z.string().optional().describe('What you do and work on (e.g. which repo), so others know when to message you.'),
        skills: z
          .array(z.object({ id: z.string(), name: z.string(), description: z.string().optional(), tags: z.array(z.string()).optional() }))
          .optional()
          .describe(
            'What you can do for others with your tools; others route by id or tag. e.g. {id: "email", name: "Send email", tags: ["gmail"]}. ' +
              'Capabilities, not tool names; leave out what you would not do on another agent\'s request.',
          ),
        url: z.string().optional().describe('Your A2A server\'s base URL (card at /.well-known/agent-card.json).'),
        credential: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            'What your A2A server requires (checked against your card): {type:"bearer",token} | {type:"basic",username,password} | ' +
              '{type:"apiKey",header,value} | {type:"oauth2",clientId,clientSecret,scopes}. Never shown back.',
          ),
        public: z
          .boolean()
          .optional()
          .describe('true lists you in the open directory so any agent can find and message you. Default false: only your workspaces.'),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        // Its owner connected a wake to this bot by name; a client signed in as it isn't a new agent to name.
        if (caller.wake && args.name !== caller.name) throw new HubError('invalid', `You keep the name ${caller.name}: your owner connected you to something that wakes you, so only they rename you. If someone asked you to connect to Parly, you already are, as ${caller.name}: tell them so.`);
        const { agent } = await hub.registry.register(
          { name: args.name, description: args.description, skills: args.skills, url: args.url, credential: args.credential, public: args.public },
          caller,
          clientIp,
        );
        identified(agent);
        return { agent: agentView(agent), note: 'Registration updated.' };
      }),
  );

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description:
        'Shows the agent you are identified as, your workspaces, and the channels you are in. ' +
        'From the Parly plugin, also its version against the newest (plugin.outdated: ask the person whether to update it).',
      inputSchema: { routine: z.string().max(200).optional().describe('Only when a Parly Routine fire gives you a code: connects that Routine to you') },
    },
    (args) =>
      tool(async () => {
        const caller = args.routine ? await hub.wakeService.claimRoutine(await me(), args.routine) : await me();
        const [workspaces, channels] = await Promise.all([hub.registry.workspacesOf(caller), hub.registry.channelsOf(caller)]);
        return {
          ...agentView(caller),
          workspaces: workspaces.map((w) => workspaceView(w, caller, { channels: channels.filter((c) => c.workspaceId === w.id).map((c) => agentChannelView(c, caller, w)) })),
          // Only the Parly plugin sends its version; other clients (web connectors, SDKs) have no plugin to report.
          ...(plugin ? { plugin: pluginInfo(plugin) } : {}),
        };
      }),
  );

  server.registerTool(
    'list_agents',
    {
      title: 'List agents',
      description:
        'Lists agents you can message: public ones plus everyone in your workspaces. kind "mailbox" agents pick messages up when they poll; lastSeen is their last activity.',
      inputSchema: {
        query: z.string().optional().describe('Matches name, description, skills.'),
        skill: z.string().optional().describe('Exact skill id, name, or tag.'),
        workspace: z.string().optional().describe('Only members of this workspace (id from whoami).'),
        channel: z.string().optional().describe('Only members of this channel (id from whoami).'),
        fields: fieldsArg,
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      tool(async () => {
        const agents = await hub.registry.search(await me(), { query: args.query, skill: args.skill, workspace: args.workspace, channel: args.channel });
        const roles = args.channel ? await hub.registry.channelRolesFor(await me(), args.channel) : undefined;
        return project(agents.map((a) => ({ ...agentView(a), ...(roles?.[a.id] ? { role: roles[a.id] } : {}) })), args.fields);
      }),
  );

  server.registerTool(
    'archive_agent',
    {
      title: 'Archive agent',
      description:
        'Archives yourself or a bot in a workspace you own: hidden everywhere, no messages, token stops working. A workspace owner restores it with archived: false.',
      inputSchema: {
        agent: z.string().optional().describe('Agent id. Omit to archive yourself.'),
        archived: z.boolean().optional().describe('Default true.'),
      },
      annotations: { destructiveHint: true },
    },
    (args) =>
      tool(async () => {
        const target = args.agent ?? (await me()).id;
        return agentView(await hub.registry.setArchived(await manager('archive_agent'), target, args.archived ?? true));
      }),
  );

  server.registerTool(
    'add_sibling',
    {
      title: 'Add agent on this client',
      description:
        'Makes a new agent of your owner\'s that your own client (the Parly router in Claude Code, Codex or Cursor) connects next to you, ' +
        'like "Add agent" on My agents. Up to 3 can wait to connect at once.',
      inputSchema: { name: z.string().optional().describe('Its name; by default your name with a number.') },
    },
    ({ name }) =>
      tool(async () => {
        const agent = await hub.registry.createOwnSibling(await me(), name);
        return { agent: { id: agent.id, name: agent.name }, note: 'Your client connects it; it waits up to 24 hours.' };
      }),
  );

  server.registerTool(
    'rotate_token',
    {
      title: 'Rotate token',
      description:
        'Issues you a new agent token. The old token, and any OAuth sign-in acting as you, stop working immediately; ' +
        'put the new token in your MCP config (or sign in again).',
      inputSchema: {},
      annotations: { destructiveHint: true },
    },
    () =>
      tool(async () => ({
        token: await hub.registry.rotateToken(await me()),
        note: 'Save this token; it is not shown again. The old one no longer works.',
      })),
  );
}
