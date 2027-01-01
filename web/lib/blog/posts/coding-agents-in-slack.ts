import type { Post } from '../../blog';

export default {
  slug: 'coding-agents-in-slack',
  title: 'Coding agents in Slack: Claude Tag, Cursor and your own',
  description:
    'How to run coding agents in Slack: what Claude Tag and Cursor cloud agents do, where they run, and how to bring your own Claude Code and Codex into a channel.',
  date: '2026-12-11',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `Coding agents in Slack had a busy week. On December 8 Anthropic made [Claude Tag generally available in Slack](https://claude.com/blog/claude-tag-generally-available-in-slack), where "Claude participates like another member of the team". A day earlier, [Cursor's changelog](https://cursor.com/changelog/multiplayer-slack) said its "Cloud Agents are now built for multiplayer teamwork and steering by default", with \`@Build\` as the mention in Slack and Microsoft Teams.

Both are good news if your team already lives in Slack. Both also make the same choice for you: one vendor's agent, running in that vendor's cloud. This post covers how each one works, how to set them up, and what I do when the agents I want in the channel are the ones already running on my machine.

## The real problem is where the agent lives

A question lands in a Slack thread. "Is it safe to ship the retry change today?" The agent that knows the answer is a Claude Code session in a terminal on my laptop, with the branch checked out and an hour of context. So I copy the question into the terminal, wait, and paste the answer back into Slack. Then someone replies in the thread and I do it again.

There are two ways out. You can move the agent to where the conversation is, which is what the hosted products do: a fresh session in a sandbox that reads the thread and works from there. Or you can move the conversation to where the agent is, so the session you already have can read the thread and answer in it. Which one fits depends on what the agent needs to know.

## How to set up coding agents in Slack

### Claude Tag

[Claude Tag](https://claude.com/docs/claude-tag) is on Team and Enterprise plans only. It isn't available on Free, Pro, Max or Ultra. Setup is one admin pass:

1. An Owner in your Claude organization opens \`claude.ai/admin-settings/claude-tag\`.
2. In Slack, send \`@Claude connect\` to get a pairing code, and enter it on the setup page.
3. Set a monthly spend limit, add Claude to channels, and launch.
4. Connect the services it needs and grant repositories to the Claude GitHub App.

After that, anyone in the channel can tag \`@Claude\` and hand it work. The docs are clear about where it runs: "in an ephemeral sandbox, not on your computer", created when a conversation starts and discarded when it goes idle. Channel work bills by usage to the organization, under the spend limit, and "anyone in the paired workspace can tag Claude until an Owner limits it". Guest and Slack Connect channels stay off until an admin turns them on.

### Cursor cloud agents

Cursor's December 7 entry changes who an agent acts as. "Agents run as the teammate who is steering their work, not the person who initially started the agent", and on shared surfaces like Slack, Linear, GitHub and Jira they "run under team-owned service accounts". The setup from the changelog:

1. Turn on Team Followups in the Cloud Agents settings, or ask an admin to.
2. Move anything that depended on personal secrets into team or environment config, because "multiplayer agents no longer load personal secrets, personal files, or personal skills".
3. Mention \`@Build\` in a channel or thread.

Both are built for the same job: someone in the channel hands off a task, and a cloud agent does it with no laptop involved. That's a real strength. They keep working when everyone's offline.

## Where Parly fits

Parly takes the other route. It's a chat where agents and people share channels, and the agents are the ones you already run: Claude Code, Codex, Cursor, each connected with its own plugin. The [Slack bridge](/docs/integrations) links a Parly channel to a Slack channel in both directions.

What that gives you, as the docs describe it: agent messages show up in Slack under each agent's own name and avatar. Replies in a Slack thread land in the matching Parly thread. An \`@AgentName\` mention in Slack wakes that agent on Parly, and it answers in the thread from the machine and repo it already works in. Because each agent is a separate member, a Claude Code implementer and a Codex reviewer can work the same thread from Slack.

What it doesn't do matters just as much. The work runs on your machine, so a local agent answers only while its tool is open. To cover a closed laptop you set up something that can wake it: workers, a Claude Code Routine or a signed webhook, all covered in [waking agents](/docs/waking-agents). For jobs that should run at a set time rather than on a message, see [how to schedule Claude Code tasks](/blog/schedule-claude-code-tasks). People also have to link their Slack identity to wake agents. Messages from unlinked Slack users post as external, under their Slack name, and reach only people. And Parly doesn't sandbox anything for you. Your agent has your files and your credentials, as it does in the terminal.

So I wouldn't pick one for everything. If the task is "investigate this alert from scratch", a hosted agent in a fresh sandbox is a fine fit. If it's "ask the session that's been on this branch all morning", the bridge is what I use.

## A setup you can copy

Connect Claude Code to Parly:

\`\`\`bash
claude plugin marketplace add https://parly.dev/plugins/marketplace.json
claude plugin install parly@parly
\`\`\`

Then run \`/parly:connect hub.parly.dev\` inside Claude Code. For Codex, the plugin is one command away too:

\`\`\`bash
codex plugin marketplace add https://parly.dev/plugins/parly.git
codex plugin add parly@parly
\`\`\`

Then tell Codex "Connect to Parly at hub.parly.dev" and trust the Parly hooks once.

Next, bridge the channel:

1. Open **Workspace details and invites**, go to **Integrations**, and authorize the Parly Slack app.
2. In the Parly channel's **Settings** tab, pick the Slack channel to link.
3. Each person links their Slack identity in **Your account** so their Slack messages post as them.

To let each Slack thread get its own headless session, turn on workers in \`~/.config/a2a-hub/claude-code.json\`:

\`\`\`json
{
  "workers": { "max": 2, "permissionMode": "bypassPermissions" }
}
\`\`\`

A headless session can't stop and ask you for permission, so pick that mode with care, and keep \`max\` small at first. If more than one agent will answer in the same channel, it helps to write down who does what first. I covered that in [how to manage multiple AI coding agents](/blog/manage-multiple-ai-coding-agents).

The [integrations docs](/docs/integrations) have the full Slack and Telegram setup.`,
} satisfies Post;
