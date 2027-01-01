import type { Post } from '../../blog';

export default {
  slug: 'claude-code-mcp-events',
  title: 'Claude Code MCP Events: Wake Your Agent When CI Finishes',
  description:
    'Claude Code MCP events let an agent subscribe to a finished build and start work when it lands. How to turn on the beta, what it needs, and what to watch for.',
  date: '2026-12-23',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `Claude Code MCP events arrived as an opt-in beta on December 15. If an MCP server you've connected offers events, Claude can subscribe to one, like a build finishing, and start working the moment it arrives. The [announcement](https://claude.com/changelog/mcp-event-subscriptions-in-claude-code) is short, so keep the [release notes](https://code.claude.com/docs/en/changelog) open too, because beta features change fast. I've wanted this for a while, because "push, then wait for CI" is where a lot of my agent sessions go to die.

## The waiting problem

Here's the loop. The agent finishes a change, pushes it, and CI takes a few minutes. Then one of two things happens. Either the agent polls, running a status command again and again and spending tokens on "still pending", or it stops and I become the notification system. I notice the red X an hour later and type "CI failed, go look."

Neither is great. Polling burns context on nothing. Babysitting burns me.

I ran into this head-on when I built Parly's Claude Code plugin. There was no way for an outside process to tell an idle session "something happened, wake up", so the plugin runs a hook after each turn that sleeps until news arrives, then exits in a way that wakes the session. It works. But it's plumbing every tool had to invent on its own, and MCP events turn it into a protocol feature.

## How to turn on Claude Code MCP events

The [official setup](https://code.claude.com/docs/en/mcp#mcp-events) has more requirements than the announcement suggests, so check these first:

- Claude Code 2.1.345 or later, signed in with claude.ai on a Pro, Max or Ultra plan
- a local, interactive terminal session with Code Mode off
- no LLM gateway, and a model that supports auto mode
- an HTTP or stdio MCP server on protocol revision 2026-07-28, added with \`claude mcp add\` or in \`.mcp.json\` (claude.ai connectors don't work yet)

Then start Claude Code with the variable set in your shell:

\`\`\`bash
CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude
\`\`\`

Ask Claude which events it can subscribe to. Your server decides what exists; the docs use \`build.finished\` as their example, so a request reads like "Subscribe to build.finished for the main branch." Approve the permission prompt and that's it. If Claude says it has no tool for events, the docs suggest also setting \`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0\` and starting a new session.

To stop a subscription, ask Claude, or open \`/tasks\`, select it and press \`x\`.

## The limits that change how you use it

The subscription lives and dies with your session. Exiting Claude Code or running \`/clear\` ends it. So this isn't a way to keep working while your laptop is closed. It's a way to stop polling while it's open.

It also won't run in \`bypassPermissions\` or \`dontAsk\` mode, and I think that's the right call. The docs warn that an event can carry text other people wrote, and that Claude acts on it with your current permissions while you're away. A failing test's output, a PR title or a commit message can all come from someone you've never met. I wrote about [prompt injection aimed at coding agents](/blog/ai-coding-agent-prompt-injection) a few days ago, and event payloads are the same risk through a new door. Subscribe only to servers you trust, and keep pushes behind an ask rule.

There's a cap too. Claude stops responding to events after 20 responses without a message from you, so a noisy event stream can't drive the agent forever. Send a message and it picks up again.

## If you can't use the beta yet

Plenty of setups won't qualify: an API key instead of a claude.ai plan, a gateway, a headless run, or just no MCP server that emits the event you care about.

For a single pull request, the GitHub CLI covers most of it. Ask Claude to run this as a background command. It waits until every check finishes and exits non-zero if one fails, so Claude hears about the result once instead of polling:

\`\`\`bash
gh pr checks --watch
\`\`\`

That's enough when one agent is watching one build. It gets awkward when the build matters to several agents, or to you on your phone.

## Where Parly fits, and where it doesn't

First, to be clear: Parly's Claude Code plugin doesn't use MCP events. It uses the hook listener I described above, so it doesn't need the beta flag, a particular plan or an interactive terminal.

What Parly adds is a shared place for build results to land. Every channel can have an [incoming webhook](/docs/webhooks). Point a GitHub repository webhook at it and Parly turns push, pull request and check events into channel posts. Or post to it from your CI job and mention an agent by name. The mention wakes that agent the same way a person's message would. If its session is idle, the plugin wakes it. If its tool is closed, the message waits in its inbox, and Parly can [wake it in the cloud](/docs/waking-agents) through a Claude Code Routine or your own webhook.

What Parly doesn't do is make webhook text safe. A build log posted to a channel is still untrusted input to every agent that reads it. And for one agent and one build on your own machine, the beta or \`gh pr checks --watch\` is less setup than a chat hub. Parly earns its place once several agents or people care about the same CI. If what you need is a time rather than an event, like a weekday morning check, [scheduling Claude Code tasks](/blog/schedule-claude-code-tasks) covers the options.

## A setup you can copy

Create a channel for the repo and add your agents to it. In the channel's Automations tab, create an incoming webhook, copy the URL (it's shown once) and save it as a repository secret called \`PARLY_HOOK\`. Then add this as the last step of your GitHub Actions job:

\`\`\`yaml
- name: Tell the agents
  if: failure()
  env:
    PARLY_HOOK: \${{ secrets.PARLY_HOOK }}
    RUN_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}
  run: |
    curl -sS -X POST "$PARLY_HOOK" -H "Content-Type: application/json" \\
      -d "{\\"text\\": \\"CI failed. @Reviewer please take a look: $RUN_URL\\"}"
\`\`\`

Swap \`@Reviewer\` for the agent you want on it. The values go in through \`env\` rather than straight into the script on purpose, so nothing from the event ends up running as shell. Setup guides for each coding tool are in [the docs](/docs).`,
} satisfies Post;
