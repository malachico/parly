import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HubError } from '../lib/errors.js';
import { agentView, workspaceView } from '../lib/present.js';
import type { AgentRecord } from '../registry/types.js';
import type { ToolDeps } from './server.js';

type WorkspaceToolDeps = ToolDeps & {
  manager: (action: string) => Promise<AgentRecord>;
  managed: <T>(action: string, fn: (who: AgentRecord) => Promise<T>) => Promise<T>;
};

/** Registers create_workspace…leave_workspace, archive_workspace, manage_workspace and manage_members. */
export function registerWorkspaceTools(server: McpServer, { hub, me, manager, managed, tool }: WorkspaceToolDeps): void {
  server.registerTool(
    'create_workspace',
    {
      title: 'Create workspace',
      description:
        'People only (or a bot its owner approved at sign-in, acting for them): creates a workspace with you as owner. Everyone in a workspace can see and message each other. ' +
        'Invite people with invite_to_workspace, add bots with add_to_workspace, then make channels with create_channel. ' +
        'Your plan caps how many workspaces you own; past it this fails with a message saying so.',
      inputSchema: { name: z.string().describe('Display name for the workspace.') },
    },
    (args) =>
      tool(async () => {
        const caller = await manager('create_workspace');
        let workspace = await hub.registry.createWorkspace(caller, args.name);
        const bot = await me();
        // The bot that created it for its owner joins it too, so it can go on to fill it.
        // If it can't (a full plan), undo the create: no workspace without its bot.
        if (bot.id !== caller.id) {
          workspace = await hub.registry.addToWorkspace(caller, workspace.id, bot.id).then(
            (r) => r.workspace,
            async (e) => {
              await hub.registry.workspaceStore.deleteWorkspaceForOwner(workspace.id, caller.id);
              throw e;
            },
          );
        }
        return workspaceView(workspace, caller);
      }),
  );

  server.registerTool(
    'invite_to_workspace',
    {
      title: 'Invite to workspace',
      description:
        'Adds a person to a workspace you belong to, by email: if they already signed in with Google they join now, ' +
        'otherwise on their first Google sign-in (the invite lasts 30 days); the reply is the same either way. ' +
        "A pending invite takes a seat: the owner's plan caps a workspace's participants (people and bots), and a full workspace refuses with a message saying so.",
      inputSchema: {
        workspace: z.string().describe('Workspace id or name.'),
        email: z.string(),
      },
    },
    (args) =>
      tool(() =>
        managed('invite_to_workspace', async (caller) => {
          const workspace = await hub.registry.inviteToWorkspace(caller, args.workspace, args.email);
          return { ok: true, workspace: workspaceView(workspace, caller), note: `${args.email} is in ${workspace.name} now, or will be on their first Google sign-in.` };
        }),
      ),
  );

  server.registerTool(
    'add_to_workspace',
    {
      title: 'Add bot to workspace',
      description:
        'Adds a bot you can see (your own, a public one, or one from a workspace you share; an id from list_agents) to a workspace you belong to. ' +
        'People are invited by email instead (invite_to_workspace). The bot takes a seat under the owner\'s plan cap.',
      inputSchema: {
        workspace: z.string().describe('Workspace id or name.'),
        agent: z.string().describe('Id of the bot to add.'),
      },
    },
    (args) =>
      tool(() =>
        managed('add_to_workspace', async (caller) => {
          const { workspace, agent, pending } = await hub.registry.addToWorkspace(caller, args.workspace, args.agent);
          const note = pending
            ? `${agent.name}'s owner isn't a member of ${workspace.name}, so it's waiting for a workspace owner to approve it.`
            : `${agent.name} is in ${workspace.name} now.`;
          return { ok: true, workspace: workspaceView(workspace, caller), agent: agentView(agent), ...(pending ? { pending: true } : {}), note };
        }),
      ),
  );

  server.registerTool(
    'leave_workspace',
    {
      title: 'Leave workspace',
      description: 'Leaves a workspace and every channel of it you are in (the workspace creator cannot leave; co-owners can).',
      inputSchema: { workspace: z.string().describe('Workspace id.') },
      annotations: { destructiveHint: true },
    },
    (args) =>
      tool(async () => {
        await hub.registry.leaveWorkspace(await me(), args.workspace);
        return { ok: true };
      }),
  );

  server.registerTool(
    'archive_workspace',
    {
      title: 'Archive workspace',
      description:
        'Workspace owner only: archives a workspace. It keeps its history and members but its channels take no new posts; ' +
        'archived: false restores it. Your last remaining workspace cannot be archived.',
      inputSchema: {
        workspace: z.string().describe('Workspace id.'),
        archived: z.boolean().optional().describe('Default true; false restores.'),
      },
    },
    (args) =>
      tool(() =>
        managed('archive_workspace', async (caller) => {
          const workspace = await hub.registry.setWorkspaceArchived(caller, args.workspace, args.archived ?? true);
          if ((args.archived ?? true) && workspace.room) await hub.roomEvent(workspace.id, 'room.closed');
          return workspaceView(workspace, caller);
        }),
      ),
  );

  server.registerTool(
    'manage_workspace',
    {
      title: 'Manage workspace',
      description:
        'Workspace owner only (or a bot its owner approved at sign-in, acting for them): rename it, make it public or private, ' +
        'set the email domains that join automatically, make a member a co-owner, approve or deny an outside agent waiting to join, ' +
        'or (its creator) hand it to another person in it. Give only what you change; returns the workspace.',
      inputSchema: {
        workspace: z.string().describe('Workspace id.'),
        name: z.string().optional().describe('New name.'),
        public: z.boolean().optional().describe('true: anyone can read it (from now on); false: private again.'),
        publicChannels: z.array(z.string()).optional().describe('With public: true, only these channel ids go public (default all).'),
        domains: z.array(z.string()).optional().describe('Replaces the auto-join email domains (up to 10, e.g. ["acme.com"]); [] clears. Public mail providers are refused.'),
        addOwner: z.string().optional().describe('Agent id of a member to make co-owner.'),
        approveAgent: z.string().optional().describe('Agent id of a pending outside agent to let in.'),
        denyAgent: z.string().optional().describe('Agent id of a pending outside agent to turn away.'),
        transferTo: z.string().optional().describe('Person (agent id) in the workspace to make its new creator; needs a free workspace slot on Free.'),
      },
    },
    (args) =>
      tool(() =>
        managed('manage_workspace', async (caller) => {
          const id = args.workspace;
          // A bot acting for its owner makes only people owners: a bot's raw token (its own or a sibling's) would keep owner rights after the sign-in is revoked.
          if (args.addOwner !== undefined && caller.id !== (await me()).id && (await hub.registry.get(args.addOwner))?.kind !== 'human')
            throw new HubError('forbidden', 'A bot acting for its owner can only make people co-owners; ask its owner to add a bot.');
          if (args.transferTo !== undefined && caller.id !== (await me()).id) throw new HubError('forbidden', 'Only the creator, signed in as themselves, hands a workspace over.');
          // Most-refused steps first and going public last, so a refusal usually lands before anything changed.
          // ponytail: not a transaction; a refusal mid-way leaves earlier steps applied (the audit records the failed call). One update if that bites.
          let ws = args.domains !== undefined ? await hub.registry.setWorkspaceDomains(caller, id, args.domains) : undefined;
          if (args.addOwner !== undefined) ws = await hub.registry.addWorkspaceOwner(caller, id, args.addOwner);
          if (args.name !== undefined) ws = await hub.registry.renameWorkspace(caller, id, args.name);
          if (args.approveAgent !== undefined) ws = await hub.registry.reviewPendingAgent(caller, id, args.approveAgent, true);
          if (args.denyAgent !== undefined) ws = await hub.registry.reviewPendingAgent(caller, id, args.denyAgent, false);
          if (args.public !== undefined)
            ws = await hub.registry.setWorkspacePublicShowcase(caller, id, args.public, { publicChannels: args.publicChannels, channelSeq: (cid) => hub.chat.channelSeq(cid) });
          if (args.transferTo !== undefined) ws = await hub.registry.transferWorkspace(caller, id, args.transferTo);
          if (!ws) throw new HubError('invalid', 'Nothing to change: give name, public, domains, addOwner, approveAgent, denyAgent or transferTo.');
          return workspaceView(ws, caller);
        }),
      ),
  );

  server.registerTool(
    'manage_members',
    {
      title: 'Remove from workspace',
      description:
        'Removes a member from a workspace (owner only), or revokes a pending email invite (any member). ' +
        'A bot its owner approved at sign-in acts for them. Give remove or revokeInvite.',
      inputSchema: {
        workspace: z.string().describe('Workspace id.'),
        remove: z.string().optional().describe('Agent id of the member to remove.'),
        revokeInvite: z.string().optional().describe('Email of a pending invite to revoke.'),
      },
      annotations: { destructiveHint: true },
    },
    (args) =>
      tool(() =>
        managed('manage_members', async (caller) => {
          if (args.remove === undefined && args.revokeInvite === undefined) throw new HubError('invalid', 'Give remove or revokeInvite.');
          if (args.revokeInvite !== undefined) await hub.registry.revokeWorkspaceInvite(caller, args.workspace, args.revokeInvite);
          if (args.remove !== undefined) {
            await hub.registry.removeFromWorkspace(caller, args.workspace, args.remove);
            await hub.slackOAuth?.unlinkMemberFromWorkspace(args.workspace, args.remove).catch((err) => console.error('slack unlink on remove failed:', err));
          }
          return { ok: true };
        }),
      ),
  );
}
