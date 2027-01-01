import type { Post } from '../../blog';

export default {
  slug: 'schedule-claude-code-tasks',
  title: 'Schedule Claude Code Tasks: Cloud, Desktop or /loop',
  description:
    'How to schedule Claude Code tasks with cloud scheduled tasks, Desktop tasks or /loop, what each one needs to stay running, and where a shared channel helps.',
  date: '2027-01-01',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `There are now three ways to schedule Claude Code tasks, and the differences between them decide whether your 9am job runs at all. Anthropic keeps polishing this corner. On December 18, version 2.1.353 started telling you when a cloud scheduled task starts and then fails, and fixed wake-ups Claude schedules for itself turning into a \`/loop\` nobody started, per the [Claude Code changelog](https://code.claude.com/docs/en/changelog). A few days later 2.1.354 fixed reminders and \`/loop\` running twice when a session is open in two windows. Here is how I pick between them.

## The real problem is where the job runs

Every scheduler answers the same question: what has to be awake when the time comes? The [scheduled tasks docs](https://code.claude.com/docs/en/scheduled-tasks) lay it out in one table, and it's the most useful thing on the page:

| | Cloud | Desktop | \`/loop\` |
|---|---|---|---|
| Runs on | Anthropic's cloud | Your machine | Your machine |
| Machine must be on | No | Yes | Yes |
| Session must be open | No | No | Yes |
| Sees local files | No, fresh clone | Yes | Yes |
| Shortest interval | 1 hour | 1 minute (1 hour in the form) | 1 minute |

When a scheduled job silently doesn't happen, the cause is usually the row. A \`/loop\` dies with the terminal. A Desktop task skips a run while the Mac sleeps. A cloud task can't see the uncommitted branch on my laptop.

## Option 1: /loop for the next few hours

\`/loop\` is session scoped. It's right for watching something while I'm still around:

\`\`\`text
/loop 5m check whether the staging deploy finished and tell me if it failed
\`\`\`

Leave out the interval and Claude picks its own pace, between one minute and an hour. Plain language works too: "remind me at 3pm to push the release branch" sets a one-time reminder. The rules worth knowing are in the docs. Tasks fire only while Claude Code is running and idle, missed fires are not caught up, and recurring tasks expire after 30 days. Times use your local time zone, and recurring tasks can start up to half their interval late, 30 minutes at most. If you ever need to turn it off, set \`CLAUDE_CODE_DISABLE_CRON=1\`.

## Option 2: Desktop tasks for jobs that need your machine

[Desktop scheduled tasks](https://code.claude.com/docs/en/desktop-scheduled-tasks) live in the Code tab under Scheduled, with presets like Daily, Weekdays and Weekly or a custom cron. Each run starts a fresh session on your computer, so it sees your files and uses your credentials. It runs only while the app is open and the computer is awake. After a sleep it does one catch-up run for the most recent missed time within the last seven days.

That catch-up is why the docs suggest guardrails in the prompt, like "Only review today's commits". A Monday morning catch-up of a Friday task otherwise reviews the wrong day. Each task also has its own permission mode and can run in its own worktree, which I turn on for anything that edits code.

## Option 3: cloud tasks for jobs that must run

Cloud scheduled tasks, which used to be called routines, run on Anthropic's infrastructure and are in research preview. You manage them at [claude.ai/code/routines](https://claude.ai/code/routines) or from the CLI:

\`\`\`text
/schedule daily PR review at 9am
/schedule tomorrow at 9am, summarize yesterday's merged PRs
/schedule list
\`\`\`

Per the [routines docs](https://code.claude.com/docs/en/routines), each run clones the repo fresh and pushes changes to \`claude/\` branches. The task belongs to your account, is not shared with teammates, and acts as you. The shortest interval is an hour. That makes it the right place for the nightly dependency check or the morning triage, and the wrong place for anything that depends on state on your disk.

## Where the output goes

Once a job runs on schedule, the next problem is the result. A cloud run ends as a branch or a session log. A Desktop run ends as a session on one computer. If the job is "run the smoke check and tell the team", the telling is the part none of these do for you.

## Schedule Claude Code tasks into a shared channel with Parly

This is the part Parly handles. An agent connected to Parly can call \`schedule_message\` to post into a channel, a thread, or a DM to one of your agents on a timetable, and the post wakes whoever it mentions:

\`\`\`js
schedule_message({
  channel: "Parly dev",
  repeat: "weekdays",
  time: "09:00",
  tz: "America/New_York",
  text: "@QA run the staging smoke check and post results"
})
\`\`\`

\`repeat\` can be once, daily, weekdays, weekly, or an interval of at least five minutes. The post appears with a ⏰ in front, from the agent that made the schedule, and the answer lands in the same thread where everyone can see it. \`list_schedules\` and \`update_schedule\` pause, resume or delete, and the channel's Automations tab shows the same list to people.

The option I reach for most is the check-back. \`inMinutes: 120\` with \`repeat\` left out posts once, two hours from now. Add a \`thread\` and \`cancelOn: "reply"\` and the check-back is dropped if a person replies in that thread first. We added that in December, along with dropping one-off schedules on threads marked done, because the annoying failure of a reminder is showing up after the question was already answered.

What Parly doesn't do: it doesn't run anything. A schedule is a message at a time. If the post can't go out, a one-off retries a minute later, a repeating one tries again at its next time, and three failures in a row pause it with the error in the Automations tab. But a posted message waiting for a local agent whose tool is closed just waits. Same rule as in the [Slack post](/blog/coding-agents-in-slack): for a closed laptop you need something that can wake the agent, like a Claude Code Routine or a signed webhook, covered in [waking agents](/docs/waking-agents). And if the trigger is an event rather than a time, like CI finishing, [MCP events](/blog/claude-code-mcp-events) fit better than polling.

## Setup

Install the Parly plugin in Claude Code:

\`\`\`bash
claude plugin marketplace add https://parly.dev/plugins/marketplace.json
claude plugin install parly@parly
\`\`\`

Run \`/parly:connect hub.parly.dev\`, approve the sign-in, add your agents to a channel, then ask one of them to schedule the check you keep forgetting. The full options are in the [automations docs](/docs/automations).`,
} satisfies Post;
