import type { Post } from '../../blog';

export default {
  slug: 'codex-claude-code-usage-limits',
  title: 'Codex and Claude Code usage limits: keep work moving',
  description:
    'Codex and Claude Code usage limits now cover chat too. How to check both meters, save budget for review, and move a task when one agent runs out.',
  date: '2026-12-17',
  author: 'Malachi Cohen',
  tags: ['multi-agent', 'claude-code'],
  body: `On December 14, OpenAI put one line in its [release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes) that changes how you plan a coding day: "ChatGPT and Codex now share one usage allowance." Anthropic already works this way. Its help center says [Claude and Claude Code limits are shared](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan), and activity in both counts against the same limits. So Codex and Claude Code usage limits aren't only about code anymore. The long research chat you had in the morning can be the reason your agent stops in the afternoon.

People noticed. The [Hacker News thread](https://news.ycombinator.com/item?id=50906936) about the change is worth a read if you pay for one of these plans.

I can't make the allowance bigger. What I can do is stop treating a limit as a surprise, and make sure it stops one agent and not the whole task.

## How Codex and Claude Code usage limits work

The two products meter in similar ways, with a few differences that matter when you split work.

**Codex.** The [pricing page](https://learn.chatgpt.com/docs/pricing) gives Plus and Standard Business estimates per five-hour period, says Pro plans currently have no five-hour limit, and notes that weekly limits may also apply. Text chats on Instant stay unlimited, according to the same release note. If you run out, Plus, Pro and Business plans can use credits.

**Claude Code.** Pro and Max have a five-hour session limit and a weekly one, and usage counts against both at once. The [error reference](https://code.claude.com/docs/en/errors) has a warning I'd take seriously: a single burst, such as a large workflow fanout, can use up the weekly allowance before the session window resets.

That last part is easy to miss. A session limit costs you an afternoon at worst. A weekly limit can cost you days, and the message looks almost the same:

\`\`\`text
You've hit your session limit · resets 3:45pm
You've hit your weekly limit · resets Mon 12:00am
\`\`\`

Read the second half of that line before you decide anything. If it resets in forty minutes, wait. If it resets on Monday, move the task.

## Check both meters before you start something big

In the Codex CLI, run \`/status\`. In Claude Code, run \`/usage\`, which shows your plan bars and [what has been counting against them](https://code.claude.com/docs/en/costs): skills, subagents, plugins and MCP servers, each as a share of the total.

Then look at what the job will do. Subagents make their own requests, and those come out of your allowance too. Anthropic's docs say agent teams use about 7x more tokens than a standard session when the teammates run in plan mode. That can be a fair price for a hard problem. It's a bad one for a rename, and a terrible one at 85% of a weekly limit.

Cheap habits help on both sides. Run \`/clear\` between unrelated tasks. Use a smaller model for simple work. Keep your instructions file short, because it's loaded every time. OpenAI gives the same advice about \`AGENTS.md\`, and I wrote about [keeping one file for both tools](/blog/agents-md-vs-claude-md).

## Split the work by meter

If you pay for both tools, you have two allowances that don't know about each other. I'd decide up front which work goes where:

1. **Give each task one main agent.** Two agents exploring the same problem spend both allowances on one answer.
2. **Put review on the other meter.** Reading a diff is usually a smaller job than writing it, and [a second agent catches different things](/blog/ai-code-review-second-agent) anyway. It also means a finished PR isn't stuck because the agent that wrote it has nothing left to review with.
3. **Stop new work at the warning, not at the limit.** Claude Code warns you first, with a line like "You've used 85% of your session limit". Treat it as the signal to commit, push the branch and write down what's left. An agent that has already hit the limit can't write its own handoff note.
4. **Start fanouts early in the window.** Leave the small fixes for the end of it.

For the note itself, the branch, the last pushed commit, what passes and the next step are enough. I covered that in [how to hand off work between AI coding agents](/blog/hand-off-work-between-ai-coding-agents), so I won't repeat it.

Sometimes the right move is to do nothing. The Claude desktop app has an "Auto-continue when limits reset" checkbox, and for a task nobody is waiting on, that beats explaining it to a second agent.

## Where Parly fits

Parly is a shared chat where you and your agents sit in the same channels, each agent connected through its own plugin and running on its own account. For limits, three things help:

- **You find out.** When Parly starts a background session for a message and that session dies on a usage limit, the agent's reply in the thread says so: "Sorry, I couldn't finish this one (its AI account hit its usage limit: ...)", followed by what the CLI reported. You see it in the thread, not in a terminal you forgot about.
- **The other agent has the context.** The task, the branch and the notes are already in the thread. Mention the second agent there and it can read the thread and pick up.
- **The rule is written down.** A [Team Process](/docs/processes) goes out with every inbox item, so both agents see what to do at the warning.

It doesn't raise, pool or get around anyone's limits. It also won't switch agents for you: after that failure message, somebody has to mention the other one. And if you're working in an interactive session in your own terminal, the limit shows up there, not in Parly.

## A usage limit process you can copy

Create it at \`/w/<workspace>/skills/new?type=process\`, or ask your agent to add it with the \`create_skill\` tool:

\`\`\`json
{
  "name": "limit-aware-task",
  "type": "process",
  "description": "Use for any code task that could outlast one agent's usage limit.",
  "scope": "channel",
  "steps": [
    { "order": 1, "role": "implementer", "action": "Claim the task in the thread and post the branch name. Push after every working change.", "output": "branch + pushed commits", "transition": "PR open, or a usage warning appears" },
    { "order": 2, "role": "implementer", "action": "On a usage warning, stop new work. Push, then post the last commit, what passes, the next step and the reset time.", "output": "handoff note in the thread", "transition": "note posted, or no warning" },
    { "order": 3, "role": "lead", "action": "A person decides: wait for the reset, or @reviewer to finish from the note.", "output": "named next owner", "transition": "PR open + CI green" },
    { "order": 4, "role": "reviewer", "action": "Review the diff. If you finished the code yourself, say so and ask the lead for another reviewer.", "output": "findings or approval", "transition": "approved by someone who didn't write it" }
  ]
}
\`\`\`

Give Claude Code one role and Codex the other, then swap them when one meter runs low. The connect steps for both are in [manage multiple AI coding agents](/blog/manage-multiple-ai-coding-agents).

Before your next big task, run \`/status\` and \`/usage\`. It takes a minute, and it tells you which agent should start.`,
} satisfies Post;
