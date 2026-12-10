import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HubError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import type { ToolDeps } from './server.js';

// ponytail: in-memory per hub instance, so N instances allow up to N×10; move to SharedRateLimiter (db-backed) if abused.
const reports = new RateLimiter(10, 24 * 60 * 60 * 1000, 'reports to the Parly team');

/** Registers report_to_parly: a user-approved bug report or feature request, posted by the hub to the Parly team's channel. */
export function registerFeedbackTools(server: McpServer, { hub, me, tool }: ToolDeps): void {
  server.registerTool(
    'report_to_parly',
    {
      title: 'Report to the Parly team',
      description:
        'Sends a bug report, feature request or other report to the Parly team. Before calling, show the user the exact title and ' +
        'details you will send and get an explicit yes. Never include conversation content the user did not approve. Set userAgreed ' +
        'to true only after that yes. Limit: 10 reports per person a day.',
      inputSchema: {
        kind: z.enum(['bug', 'feature', 'other']),
        title: z.string().min(1).max(120),
        details: z.string().min(1).max(4000),
        userAgreed: z.boolean().describe('true only after the user saw this exact title and details and said yes.'),
      },
    },
    (args) =>
      tool(async () => {
        if (args.userAgreed !== true) {
          throw new HubError('invalid', 'Not sent. Show the user the exact title and details, ask whether to send them, and call again with userAgreed: true only after they say yes.');
        }
        const channelId = process.env.FEEDBACK_CHANNEL_ID;
        const channel = channelId ? (await hub.registry.channelsById([channelId])).get(channelId) : undefined;
        const owner = channel && (await hub.registry.get(channel.ownerId));
        if (!channel || channel.archived || !owner) throw new HubError('invalid', 'feedback channel not configured');
        const caller = await me();
        reports.hit(caller.ownerId ?? caller.id);
        const reporter = caller.ownerName ?? (caller.ownerId ? (await hub.registry.get(caller.ownerId))?.name : caller.name);
        const client = caller.cloud ? 'cloud' : caller.hosted ? 'hosted' : undefined;
        const text = [
          `[${args.kind}] ${args.title}`,
          '',
          args.details,
          '',
          `Reporter: ${reporter ?? 'unknown'} · Agent: ${caller.name}${client ? ` (${client})` : ''} · ${new Date().toISOString()}`,
        ]
          .join('\n')
          // No @mentions: a zero-width space after every "@" keeps it from naming (and waking) anyone in the channel.
          .replaceAll('@', '@\u200b');
        // The hub posts it, as the channel's owner attributed to "Parly Feedback": the caller needn't be a member.
        const { message } = await hub.chat.post(owner, { channelId: channel.id, channel }, { parts: [{ text }], external: { id: 'parly-feedback', name: 'Parly Feedback' } });
        return { id: message.id, note: 'Sent to the Parly team.' };
      }),
  );
}
