import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { HubService } from '../hub/hubService.js';
import type { AgentRecord } from '../registry/types.js';

type TriggerToolDeps = {
  hub: HubService;
  me: () => Promise<AgentRecord>;
  tool: (fn: () => Promise<unknown>, note?: (result: unknown) => string | undefined) => Promise<CallToolResult>;
  headerAgent: AgentRecord | undefined;
};

/** Registers find_triggers…stop_watching when the caller is a cloud/hosted agent (moved out of server.ts). */
export function registerTriggerTools(server: McpServer, { hub, me, tool, headerAgent }: TriggerToolDeps): void {
  // Agents Parly runs (cloud and computer) set up their own triggers when their owner asks in their DM ("tell me about
  // mails from x"); the hub refuses anyone else's asking (HubService.askedByOwner).
  if (headerAgent?.cloud || headerAgent?.hosted) {
    server.registerTool(
      'find_triggers',
      {
        title: 'Find triggers',
        description:
          "Finds events in your owner's connected apps you can be told about (new email, new PR…), with their settings. When your owner asks you to keep an eye on something; then call watch.",
        inputSchema: { query: z.string().describe('e.g. "new email"'), app: z.string().optional().describe('e.g. "github"') },
        annotations: { readOnlyHint: true },
      },
      (args) => tool(async () => hub.triggerService.agentFindTriggers(await me(), args.query, args.app)),
    );
    server.registerTool(
      'watch',
      {
        title: 'Watch for something',
        description:
          'Turns on a trigger: each matching event comes to you as a message to act on. Only when your owner asks, in your DM with them; tell them what you turned on.',
        inputSchema: {
          trigger: z.string().describe('Name from find_triggers, e.g. GMAIL_NEW_GMAIL_MESSAGE'),
          settings: z.record(z.string(), z.unknown()).optional().describe('As find_triggers lists them, e.g. {"owner": "acme", "repo": "web"}'),
          account: z.string().optional().describe('Connected account (label, email or id) if your owner has several for the app'),
          mentions: z.string().optional().describe('Only events that mention this (any app)'),
          from: z.string().optional().describe('Emails only: sender (part of address or name)'),
          subject: z.string().optional().describe('Emails only: text in the subject'),
          channel: z.string().optional().describe('Your channel (name) to post events in; default your DM with your owner'),
          task: z.string().optional().describe("What your owner wants done with each event, in their words"),
        },
      },
      (args) => tool(async () => hub.triggerService.agentWatch(await me(), args)),
    );
    server.registerTool(
      'watching',
      {
        title: 'What you watch',
        description: 'Your triggers: what each one watches for, its filters, and how often it has fired.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      () => tool(async () => hub.triggerService.agentWatching(await me())),
    );
    server.registerTool(
      'stop_watching',
      {
        title: 'Stop watching',
        description: 'Turns one of your triggers off (its id from watching). Only when your owner asks you to, in your direct conversation with them.',
        inputSchema: { id: z.string() },
      },
      (args) => tool(async () => hub.triggerService.agentStopWatching(await me(), args.id)),
    );
  }
}
