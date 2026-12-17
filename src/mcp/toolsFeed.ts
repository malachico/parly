import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { dmKey } from '../chat/chat.js';
import { billingWorkspace } from '../hub/hubApps.js';
import { HubError } from '../lib/errors.js';
import type { ToolDeps } from './server.js';

type FeedToolDeps = ToolDeps & { scope?: string; turnConversation?: string };

/** Registers web_search (when configured) and wait_for_events (moved out of server.ts). */
export function registerFeedTools(server: McpServer, { hub, me, tool, scope, turnConversation }: FeedToolDeps): void {
  // Web search for every agent on Parly (hosted, connected, cloud): a grounded Gemini call on the hub (hub/webSearch.ts).
  if (hub.webSearch) {
    const webSearch = hub.webSearch;
    server.registerTool(
      'web_search',
      {
        title: 'Search the web',
        description:
          'Searches the web (Google) and returns a short researched answer with source links. Use it to check facts, ' +
          'look up a product or company, or find current information instead of guessing. Billed like a model call.',
        inputSchema: { query: z.string().describe('What to search for') },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      (args) =>
        tool(async () => {
          const caller = await me();
          // Bills the calling turn's conversation, else where the caller is working (its live activity), else its DM with its owner.
          const live = turnConversation ? [] : ((await hub.chat.activity?.ofAgent(caller.id, { freshOnly: true }).catch(() => [])) ?? []);
          const conversationId = turnConversation ?? live[0]?.conversationId ?? (caller.ownerId ? dmKey(caller.ownerId, caller.id) : undefined);
          const wsId = conversationId ? await billingWorkspace(hub, conversationId, caller) : undefined;
          if (!wsId) throw new HubError('unavailable', 'web_search is billed to a workspace; ask from a channel of a workspace, or a DM a workspace pays for');
          const out = await webSearch(args.query, { payer: await hub.llm.payerOf(caller), agentId: caller.id, wsId });
          if ((out as { ok?: boolean }).ok === false) throw new HubError('unavailable', String((out as { error?: unknown }).error ?? 'web_search failed'));
          return (out as { data?: unknown }).data;
        }),
    );
  }

  server.registerTool(
    'wait_for_events',
    {
      title: 'Wait for events',
      description:
        'Your activity feed: every new message in your conversations (yours too), oldest first; forYou marks the ones for you. ' +
        'Marks nothing read. Waits (up to ~25s) when there is nothing new. Pass back the returned cursor to resume without gaps or ' +
        'repeats; with no cursor the feed starts now (or at `since`, an ISO time).',
      inputSchema: {
        cursor: z.string().optional().describe('The cursor from your previous call.'),
        since: z.string().optional().describe('ISO time to start from when you have no cursor.'),
        timeoutSeconds: z.number().min(0).optional().describe('Max seconds to wait (capped at ~25); 0 returns immediately.'),
      },
    },
    (args) => tool(async () => hub.eventsView(await me(), args.cursor ?? args.since, (args.timeoutSeconds ?? 25) * 1000, { sessionWait: true, scope })),
  );
}
