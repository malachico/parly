import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HubError } from '../lib/errors.js';
import { agentView } from '../lib/present.js';
import { cleanTeamTemplate } from '../hub/teamTemplate.js';
import { joinCreatedChannel } from '../hub/managementActor.js';
import type { AgentRecord } from '../registry/types.js';
import type { ToolDeps } from './server.js';

type AgentToolDeps = ToolDeps & { manager: (action: string) => Promise<AgentRecord>; clientIp?: string };

/** A team's agent name: "<team> <role>", numbered from 2 when that name is taken; max 64 characters. */
export function agentName(team: string, role: string, n = 1): string {
  const base = `${team.trim()} ${role}`;
  return n < 2 ? base.slice(0, 64) : `${base.slice(0, 64 - String(n).length - 1)} ${n}`;
}

/** Registers manage_agent and create_team: the web's agent and team setup, run as your owner for a delegated bot. */
export function registerAgentTools(server: McpServer, { hub, me, manager, tool, clientIp }: AgentToolDeps): void {
  /** A bot the acting person owns (never a person, never the caller itself). */
  const ownBot = async (person: AgentRecord, id: string | undefined): Promise<AgentRecord> => {
    if (!id) throw new HubError('invalid', 'Give the agent id');
    const bot = await hub.registry.requireSelfOrOwned(person, id);
    if (bot.kind === 'human' || bot.id === (await me()).id) throw new HubError('invalid', 'That is not one of your bots to manage');
    return bot;
  };

  server.registerTool(
    'manage_agent',
    {
      title: 'Manage agent',
      description:
        'Creates, updates, or removes one of your bots, as the web\'s Agents page does. ' +
        'create: kind "cloud" (runs on Parly) or "hosted" (a hire: runs on your hosting). ' +
        'update: any of profile, wake, tools, trigger / remove_trigger. ' +
        'remove deletes the bot for good; use archive_agent to hide it reversibly.',
      inputSchema: {
        action: z.enum(['create', 'update', 'remove']),
        agent: z.string().optional().describe('Agent id (update, remove).'),
        kind: z.enum(['cloud', 'hosted']).optional().describe('create: default cloud.'),
        name: z.string().optional().describe('create: the new agent\'s name.'),
        description: z.string().optional().describe('create (cloud): what it does.'),
        workspace: z.string().optional().describe('create: workspace id to add it to. Needed for kind "hosted": it must be a paid workspace.'),
        channel: z.string().optional().describe('create (cloud): channel id to add it to.'),
        profile: z
          .object({ name: z.string().optional(), description: z.string().optional(), url: z.string().optional(), credential: z.record(z.string(), z.unknown()).nullable().optional().describe('null removes it') })
          .optional()
          .describe('update: how it appears; url/credential for an A2A server (as register_agent).'),
        wake: z
          .record(z.string(), z.unknown())
          .nullable()
          .optional()
          .describe('update: what wakes it, {type, routineId?, token?, url?, secret?, authorization?, apiKey?, perConversation?}; null disconnects.'),
        tools: z.object({ toolkits: z.array(z.string()), write: z.array(z.string()).optional() }).optional().describe('update: its apps (replaces the list); write = apps it may change things in.'),
        trigger: z.record(z.string(), z.unknown()).optional().describe('update: add a trigger, {slug?, kind?, config?, account?, from?, subject?, contains?, channelId?, task?, grantTool?}.'),
        remove_trigger: z.string().optional().describe('update: trigger id to delete.'),
      },
      annotations: { destructiveHint: true },
    },
    (args) =>
      tool(async () => {
        const person = await manager('manage_agent');
        if (args.action === 'create') {
          const agent =
            args.kind === 'hosted'
              ? await hub.hire(person, args.name, args.workspace)
              : await hub.createCloudAgent(person, { name: args.name, description: args.description, workspaceId: args.workspace, channelId: args.channel });
          return { agent: agentView(agent, person) };
        }
        const bot = await ownBot(person, args.agent);
        if (args.action === 'remove') {
          await hub.registry.unregister(bot);
          return { ok: true };
        }
        let agent = bot;
        const out: Record<string, unknown> = {};
        if (args.profile) {
          const p = args.profile;
          ({ agent } = await hub.registry.register(
            { name: p.name ?? bot.name, description: p.description ?? bot.description, url: p.url ?? bot.url, credential: p.credential },
            bot,
            clientIp,
          ));
          const check = await hub.checkEndpoint(agent);
          if (check) out.check = check;
        }
        if (args.wake !== undefined) {
          const r = await hub.wakeService.setWake(person, bot.id, args.wake as Parameters<typeof hub.wakeService.setWake>[2]);
          agent = r.agent;
          if (r.check) out.wakeCheck = r.check;
        }
        if (args.tools) agent = await hub.setAgentTools(person, bot.id, { toolkits: args.tools.toolkits, write: args.tools.write ?? [] });
        if (args.trigger) out.trigger = await hub.triggerService.createTrigger(person, bot.id, args.trigger as Parameters<typeof hub.triggerService.createTrigger>[2]);
        if (args.remove_trigger) await hub.triggerService.deleteTrigger(person, bot.id, args.remove_trigger);
        return { agent: agentView(agent, person), ...out };
      }),
  );

  server.registerTool(
    'create_team',
    {
      title: 'Create team',
      description:
        'Makes a channel staffed from a team template: its context, one agent per role (new cloud agents, or ones you name), the roles\' apps, skills and processes. ' +
        'Only the channel itself must succeed; anything else that fails is listed in "failed" (code no_credits when a plan limit stopped it).',
      inputSchema: {
        workspace: z.string().describe('Workspace id.'),
        name: z.string().describe('Channel name; new agents are called "<name> <role>".'),
        template: z
          .record(z.string(), z.unknown())
          .describe('{context, roles:[{key,name,blurb,tools[]}], skills:[{name,description,instructions,roles[]}], processes:[{name,description,steps:[{role,action,output?}]}]}. Bounded like the web\'s.'),
        roles: z.record(z.string(), z.string()).optional().describe('Role key → existing agent id to fill it, "" to leave it empty. Default: a new cloud agent.'),
      },
    },
    (args) =>
      tool(async () => {
        if (!(await hub.channelTemplatesEnabled())) throw new HubError('unsupported', 'Templates are not available on this hub');
        const t = cleanTeamTemplate(args.template);
        if (!t.roles.length) throw new HubError('invalid', 'The template needs at least one role');
        if (new Set(t.roles.map((r) => r.name)).size < t.roles.length) throw new HubError('invalid', 'Each role needs its own name');
        const person = await manager('create_team');
        if (person.kind !== 'human') throw new HubError('forbidden', 'Teams are made for a person: ask your owner to delegate to you');
        if (Object.values(args.roles ?? {}).includes((await me()).id)) throw new HubError('invalid', 'You cannot fill a role with yourself');
        let channel = await hub.registry.createChannel(person, args.workspace, args.name);
        const bot = await me();
        if (bot.id !== person.id) channel = await joinCreatedChannel(hub.registry, person, bot, channel);
        const failed: { key: string; reason: string; code?: 'no_credits' }[] = [];
        const soft = (key: string, fn: () => Promise<unknown>) =>
          fn().catch((err) => {
            if (!(err instanceof HubError)) throw err;
            failed.push({ key, reason: err.message, ...(err.code === 'plan_limit' ? { code: 'no_credits' as const } : {}) });
          });
        if (t.context) await soft('context', () => hub.registry.updateChannel(person, channel.id, { context: t.context }));
        // ponytail: up to 9 name tries, as the web does; ask for a free name if people stack that many teams.
        const newAgent = async (role: { name: string; blurb: string }): Promise<string> => {
          for (let n = 1; ; n++) {
            try {
              return (await hub.createCloudAgent(person, { name: agentName(args.name, role.name, n), description: role.blurb, workspaceId: args.workspace, channelId: channel.id })).id;
            } catch (err) {
              if (!(err instanceof HubError && err.code === 'conflict' && err.message.includes('already have an agent called')) || n >= 9) throw err;
            }
          }
        };
        const agentOf = new Map<string, string>(); // role name → its agent
        for (const role of t.roles) {
          const pick = args.roles?.[role.key] ?? 'new';
          if (!pick) continue;
          await soft(role.key, async () => {
            const id = pick === 'new' ? await newAgent(role) : (await hub.registry.addToChannel(person, channel.id, pick)).agent.id;
            await hub.registry.setChannelRole(person, channel.id, id, role.name);
            agentOf.set(role.name, id);
          });
          const id = agentOf.get(role.name);
          // Template apps go only to agents it creates, so a template never widens an existing bot's access.
          if (id && pick === 'new' && role.tools.length)
            await soft(`tools:${role.key}`, async () => {
              // Merge: a new cloud agent already starts with some apps.
              const a = await hub.registry.requireSelfOrOwned(person, id);
              await hub.setAgentTools(person, id, { toolkits: [...new Set([...(a.tools?.toolkits ?? []), ...role.tools])], write: a.tools?.write ?? [] });
            });
        }
        for (const { roles: users, ...s } of t.skills) {
          const agents = [...new Set(users.map((r) => agentOf.get(r)).filter((a): a is string => !!a))];
          await soft(`skill:${s.name}`, async () => {
            const made = await hub.registry.createSkill(person, { ...s, type: 'skill', ...(agents.length ? { scope: 'agent', id: agents[0] } : { scope: 'channel', id: channel.id }) });
            for (const a of agents.slice(1)) await hub.registry.attachSkill(person, 'agent', a, made.id);
          });
        }
        for (const p of t.processes)
          await soft(`process:${p.name}`, () =>
            hub.registry.createSkill(person, { name: p.name, description: p.description, type: 'process', steps: p.steps.map((step, i) => ({ order: i + 1, ...step })), scope: 'channel', id: channel.id }),
          );
        return { channelId: channel.id, agents: Object.fromEntries(agentOf), failed };
      }),
  );
}
