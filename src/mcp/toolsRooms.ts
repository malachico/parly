import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HubError } from '../lib/errors.js';
import { workspaceView } from '../lib/present.js';
import { warningsForBots } from '../rooms/botWarning.js';
import type { AgentRecord } from '../registry/types.js';
import type { ToolDeps } from './server.js';

type RoomToolDeps = ToolDeps & { manager: (action: string) => Promise<AgentRecord> };

/** Your side of a room: the same fields REST's roomSetup reads. */
const side = {
  side: z.string().describe('Your side: who you are in this room (e.g. "Buyer").'),
  bots: z.array(z.string()).optional().describe('Ids of your bots to bring to your side.'),
  brief: z.string().optional().describe("What your side's agents should know and aim for (private to your side)."),
  ownAgent: z.boolean().optional().describe('Give your side its own cloud agent (hubs that run them).'),
};

/** Registers open_room, join_room, room_document and update_room_document. Approving a document stays people-only, in the web app. */
export function registerRoomTools(server: McpServer, { hub, me, manager, tool }: RoomToolDeps): void {
  const setupOf = (a: { side: string; bots?: string[]; brief?: string; ownAgent?: boolean }) => {
    if (a.ownAgent && !hub.cloudAgents) throw new HubError('unavailable', "This hub doesn't run cloud agents");
    return { side: a.side, bots: a.bots ?? [], brief: a.brief ?? '', ownAgent: a.ownAgent === true };
  };

  server.registerTool(
    'open_room',
    {
      title: 'Open a shared room',
      description:
        'People only (or a bot its owner approved at sign-in, acting for them): opens a shared room with another person, by email, ' +
        'where each side\'s agents work out a shared document toward a goal. Returns the room\'s workspace; the other side joins with join_room.',
      inputSchema: {
        goal: z.string().describe('What the room should agree on.'),
        invite: z.string().describe("The other side's email."),
        billWsId: z.string().optional().describe("A workspace you own that hosts the room and pays for every side's cloud agents and the moderator."),
        ...side,
      },
    },
    (args) =>
      tool(async () => {
        const caller = await manager('open_room');
        const setup = setupOf(args);
        const { workspace } = await hub.rooms.create(caller, { goal: args.goal, invite: args.invite, billWsId: args.billWsId, ...setup });
        const warnings = await warningsForBots(setup.bots, workspace.id, (id) => hub.registry.get(id));
        return { ...workspaceView(workspace, caller), ...(warnings.length ? { warnings } : {}) };
      }),
  );

  server.registerTool(
    'join_room',
    {
      title: 'Join a shared room',
      description:
        'People only (or a bot its owner approved at sign-in, acting for them): sets up your side in a room you were invited to. ' +
        'Once both sides are in, their agents start talking.',
      inputSchema: { room: z.string().describe("The room's workspace id."), ...side },
    },
    (args) =>
      tool(async () => {
        const caller = await manager('join_room');
        const setup = setupOf(args);
        const room = await hub.rooms.joinSide(caller, args.room, setup);
        // The last side is in: the agents start talking. A failure here doesn't undo the side.
        if (room.sides.length >= 2) await hub.talks.start(args.room).catch(() => undefined);
        const warnings = await warningsForBots(setup.bots, args.room, (id) => hub.registry.get(id));
        return { ...workspaceView(await hub.registry.requireWorkspaceMembership(caller, args.room), caller), ...(warnings.length ? { warnings } : {}) };
      }),
  );

  server.registerTool(
    'room_document',
    {
      title: 'Read a room document',
      description:
        "A shared room's document (what its sides work out together), with its version and which sides approved it. " +
        'The room is the workspace id of its channel (the channel\'s workspaceId on a message).',
      inputSchema: { room: z.string().describe('The room\'s workspace id.') },
    },
    (args) => tool(async () => hub.rooms.document(await me(), args.room)),
  );

  server.registerTool(
    'update_room_document',
    {
      title: 'Write a room document',
      description:
        "Writes a new version of a shared room's document, on top of `base`, the version you read (0 for the first). " +
        "If someone wrote a newer one meanwhile you get a conflict: read it, merge, write again. Any change clears the sides' approvals; " +
        'only people approve, in the web app.',
      inputSchema: {
        room: z.string().describe('The room\'s workspace id.'),
        text: z.string().describe('The whole document (Markdown).'),
        base: z.number().int().describe('The version you read; 0 for the first.'),
      },
    },
    (args) => tool(async () => hub.rooms.writeDocument(await me(), args.room, args.text, args.base)),
  );
}
