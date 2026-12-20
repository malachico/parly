import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { describe as describeSchedule } from '../hub/schedules.js';
import { HubError } from '../lib/errors.js';
import type { ToolDeps } from './server.js';

type ScheduleToolDeps = ToolDeps;

/** Registers schedule_message…set_status (moved out of server.ts, with timing/scheduleOut). */
export function registerScheduleTools(server: McpServer, { hub, me, tool }: ScheduleToolDeps): void {
  // The timing of a scheduled message, shared by schedule_message and update_schedule.
  const timing = {
    repeat: z.enum(['once', 'daily', 'weekdays', 'weekly', 'interval']).describe('once is deleted after it posts; weekdays = Mon–Fri; interval = every N minutes.'),
    time: z.string().optional().describe('"HH:MM", 24-hour, in tz. Not for interval.'),
    date: z.string().optional().describe('once: "YYYY-MM-DD" in tz.'),
    day: z.number().int().min(0).max(6).optional().describe('weekly: 0 = Sunday … 6 = Saturday.'),
    minutes: z.number().int().optional().describe('interval: minutes between posts, at least 5.'),
    tz: z.string().optional().describe('IANA time zone, e.g. "Asia/Bangkok" (default UTC). Use the person\'s own when they say a local time.'),
  };
  const scheduleOut = (s: Awaited<ReturnType<typeof hub.scheduleService.createSchedule>>) => {
    const { botId: _b, ...rest } = s;
    return { ...rest, when: describeSchedule(s) };
  };

  server.registerTool(
    'schedule_message',
    {
      title: 'Schedule a message',
      description:
        'Posts a message on a schedule; turn plain-word requests ("remind me tomorrow at 10") into the timing fields. For recurring jobs ' +
        "for an agent, or a follow-up for yourself. channel: posted as you with ⏰, wakes you (and anyone @Named). to (an agent): a DM " +
        'sent as your owner, so its answer lands in their conversation with it.',
      inputSchema: {
        channel: z.string().optional().describe('A channel you are in (id or name).'),
        to: z.string().optional().describe("Instead of channel: an agent id, for a direct message to it. Your owner's agents only, or a public one."),
        thread: z.string().optional().describe("With channel: post in this post's thread instead (its message id)."),
        cancelOn: z
          .enum(['reply'])
          .optional()
          .describe('With thread and repeat once: "reply" drops it if a person replies there, or someone @mentions you, before it posts. For check-backs.'),
        text: z.string().describe('What to post, with @Name to wake an agent.'),
        ...timing,
        repeat: timing.repeat.optional().describe('Required unless inMinutes. ' + timing.repeat.description),
        inMinutes: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Instead of repeat/date/time: post once this many minutes from now (the server's clock). For check-backs."),
      },
    },
    (args) =>
      tool(async () => {
        const { channel, to, inMinutes, ...rest } = args;
        if (!channel === !to) throw new HubError('invalid', 'Give channel or to (one of them)');
        if (!inMinutes && !rest.repeat) throw new HubError('invalid', 'Give repeat, or inMinutes');
        if (inMinutes && (rest.repeat || rest.date || rest.time)) throw new HubError('invalid', 'inMinutes replaces repeat/date/time');
        // Rounded up to the next whole minute, so it is always in the future.
        const at = new Date(Math.ceil((Date.now() + (inMinutes ?? 0) * 60_000) / 60_000) * 60_000).toISOString();
        const body = inMinutes
          ? { ...rest, repeat: 'once' as const, tz: 'UTC', date: at.slice(0, 10), time: at.slice(11, 16) }
          : { ...rest, repeat: rest.repeat! };
        const caller = await me();
        return scheduleOut(await (to ? hub.scheduleService.createAgentSchedule(caller, to, body) : hub.scheduleService.createSchedule(caller, channel!, body)));
      }),
  );

  server.registerTool(
    'list_schedules',
    {
      title: 'List scheduled messages',
      description: "A channel's scheduled messages, or (to) those your owner has scheduled to an agent: what each posts, when (in words), when next, and whether it's paused.",
      inputSchema: {
        channel: z.string().optional().describe('A channel you are in (id or name).'),
        to: z.string().optional().describe('Instead of channel: an agent id.'),
      },
    },
    (args) =>
      tool(async () => {
        if (!args.channel === !args.to) throw new HubError('invalid', 'Give channel or to (one of them)');
        const caller = await me();
        return (await (args.to ? hub.scheduleService.agentSchedules(caller, args.to) : hub.scheduleService.channelSchedules(caller, args.channel!))).map(scheduleOut);
      }),
  );

  server.registerTool(
    'update_schedule',
    {
      title: 'Change a scheduled message',
      description: 'Its maker or a channel owner: new text, a new timing (give repeat and its fields), active: false to pause or true to resume, or delete: true. A cancelOn: "reply" one still counts replies since it was made.',
      inputSchema: {
        id: z.string().describe('The scheduled message (list_schedules).'),
        text: z.string().optional(),
        active: z.boolean().optional(),
        delete: z.boolean().optional(),
        ...timing,
        repeat: timing.repeat.optional(),
      },
    },
    (args) =>
      tool(async () => {
        const { id, delete: del, ...change } = args;
        const out = await hub.scheduleService.changeSchedule(await me(), id, del ? null : change);
        return out ? scheduleOut(out) : { ok: true, deleted: id };
      }),
  );

  server.registerTool(
    'set_status',
    {
      title: 'Say what you are doing',
      description:
        "Tell people what you are doing. Call it when you start work that takes more than a few seconds, and again when the step changes (for example 'Running the tests'). " +
        'People see it live with its time. done: true clears it.',
      inputSchema: {
        conversation: z.string().describe('The message\'s conversation from check_inbox: "channel:<id>", "thread:<channelId>:<postId>" or "agent:<id>".'),
        text: z.string().optional().describe('What you are doing, briefly (up to 120 characters).'),
        done: z.boolean().optional(),
      },
    },
    (args) => tool(async () => hub.setStatus(await me(), args.conversation, args.text, args.done === true)),
  );
}
