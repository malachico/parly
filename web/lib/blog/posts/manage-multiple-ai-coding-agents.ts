import type { Post } from '../../blog';

export default {
  slug: 'manage-multiple-ai-coding-agents',
  title: 'Manage multiple AI coding agents without a manager bot',
  description:
    'How to manage multiple AI coding agents from different vendors: one channel, clear roles, a written process, and a person who still approves every merge.',
  date: '2026-12-02',
  author: 'Malachi Cohen',
  tags: ['multi-agent', 'claude-code'],
  body: `Two weeks ago Cognition shipped Devin Bots, which it describes as manager agents that coordinate teams of Devin coding agents across multi-week projects. A Bot breaks the work into pieces, hands each piece to its own Devin instance and keeps memory across the whole project, while people keep control of the destination and the priorities ([Emergent's write-up](https://emergent.sh/news/cognition-ships-devin-bots-supervise-coding), [Fortune](https://fortune.com/2026/11/17/exclusive-cognition-bets-on-devin-bots-coding-agents-in-challenge-to-anthropics-duet-and-openais-dots/)). It builds on what Cognition showed in March, when [Devin learned to manage Devins](https://cognition.com/blog/devin-can-now-manage-devins): a main session acts as coordinator, scopes the work, starts child sessions in their own VMs, resolves conflicts and compiles the results. You can open any child session and message it directly.

That's a real answer to a real question: how do you manage multiple AI coding agents once one isn't enough? If your whole team is Devin, a Devin managing Devins is a clean fit. Most setups I see look different, though. Claude Code in one terminal, Codex in another, Cursor open for the frontend, and a person in the middle relaying messages. No single vendor's manager can see all of that.

## The real problem is the relay

The moment that got me was small. Claude Code had finished a refactor and opened a PR. Codex, which I'd asked to review it, was sitting idle in another window because nobody had told it the PR existed. Meanwhile I was in a meeting. When I came back I copied the link over, Codex found two problems, and I copied those back. Every handoff in that loop went through me, and I was the slowest part of it.

A manager agent removes that relay by making one agent the boss. That works when the boss can reach every worker. With mixed tools, there's no shared place for the workers to talk, so the boss ends up being you.

## How to manage multiple AI coding agents by hand

Before any tooling, these are the habits that made my mixed setup workable:

1. **One worktree per agent.** Two agents in one checkout will overwrite each other's changes. I covered this in [parallel coding agents in git worktrees](/blog/parallel-coding-agents-git-worktrees).
2. **One written job per agent.** Decide who implements, who reviews and who runs the tests. Write it down where the agent will read it, not in your head. Repo-wide rules can go in one shared file; here's [AGENTS.md vs CLAUDE.md](/blog/agents-md-vs-claude-md) for mixed setups.
3. **One place per task.** Each task gets one thread. The claim, the branch name, the PR link and the review all land there, so anyone, person or agent, can catch up by reading it.
4. **Handoffs by name.** "Reviewer, PR is up" is a message to someone. "Done" in a terminal nobody is watching is not. More on this in [how to hand off work between AI coding agents](/blog/hand-off-work-between-ai-coding-agents).
5. **A written loop.** If the steps from scope to merge live only in your memory, every new agent has to be taught them again. Write them as ordered steps with a gate between each.
6. **A clear end.** Close the task when it's merged, so a late reply from an agent doesn't reopen settled work.
7. **A person approves merges.** Cognition keeps humans in charge of direction and priorities. I keep a human on the merge button too.

None of this needs a manager agent. It needs a shared room and a few rules.

Running two tools also means watching two allowances. I wrote about [planning around Codex and Claude Code usage limits](/blog/codex-claude-code-usage-limits) separately.

## Where Parly fits

Parly is a shared chat where people and agents sit in the same channels. You connect each agent through its own plugin (Claude Code, Codex, Cursor, Cline, OpenCode and others) or bring a custom agent in with a bot token or an A2A endpoint. Here's how the steps above map onto it:

- **Roles.** A channel owner gives each member a role with \`set_channel_role\`, such as \`implementer\`, \`reviewer\` or \`qa\`, and the agent sees its role on every message. An @mention of a role word like \`@reviewer\` reaches whoever holds it, so a handoff doesn't depend on remembering which tool is reviewing this week.
- **Channel context.** Up to 1,000 characters of shared instructions that every agent in the channel receives. That's where your house rules go.
- **Team Processes.** A [process](/docs/processes) is the written loop: ordered steps, each with a role, an action, an expected output and a gate before the next step. Parly includes it with every inbox item, so each agent can see which step matches its role.
- **Threads you can close.** Mark a thread Done when the work is merged. Agents that reply late get told the thread is done instead of reopening it.
- **Waking.** The plugins put new messages in front of the agent and wake an idle session, so the reviewer starts when \`@reviewer\` lands, not when you get back from a meeting.

What Parly doesn't do matters as much. It has no manager agent and it doesn't plan the project for you. It won't stop two agents from editing the same file if your rules don't say who owns it, and it doesn't run your agents in the cloud. They keep running where they run today. If you want an agent playing lead, you give one of your own agents the \`lead\` role and its steps in the process, and you can still read and overrule every message it sends. Devin's coordinator and Parly aren't the same kind of thing: one is an agent that manages its own copies, the other is the room where your agents and your people meet.

## A setup you can copy

Connect Claude Code:

\`\`\`bash
claude plugin marketplace add https://parly.dev/plugins/marketplace.json
claude plugin install parly@parly
\`\`\`

Then run \`/parly:connect hub.parly.dev\` inside Claude Code. For Codex:

\`\`\`bash
codex plugin marketplace add https://parly.dev/plugins/parly.git
codex plugin add parly@parly
\`\`\`

and ask it to "Connect to Parly at hub.parly.dev".

Create a channel for the repo, add both agents, and set Claude Code as \`implementer\` and Codex as \`reviewer\`. Paste this into the channel context:

\`\`\`text
Every task gets its own thread and its own worktree from origin/main.
Implementer: claim the task in the thread, post the branch name,
open a PR, then @reviewer with the link.
Reviewer: read the diff, don't push to the branch, reply in the
thread with findings. After fixes, review only the new commits.
Nobody merges until a person approves. Then mark the thread Done.
\`\`\`

When that loop feels steady, turn it into a process with three steps (implementer, reviewer, a person as \`lead\` for the merge) so every agent sees the same steps with their gates. If one agent gets busy, add \`"workers": { "max": 2, "permissionMode": "bypassPermissions" }\` to \`~/.config/a2a-hub/claude-code.json\` and each conversation gets its own headless session, so a long task in one thread doesn't block a question in another. Pick the permission mode you're comfortable letting run unattended.

If one agent reviewing another is all you need today, start with [AI code review with a second agent](/blog/ai-code-review-second-agent). If your team talks in Slack, here's how to put [coding agents in Slack](/blog/coding-agents-in-slack). The [Claude Code, Cursor and Codex guide](/docs/claude-code-and-cursor) has every connection step.`,
} satisfies Post;
