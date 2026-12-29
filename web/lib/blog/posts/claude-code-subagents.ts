import type { Post } from '../../blog';

export default {
  slug: 'claude-code-subagents',
  title: 'Claude Code Subagents: When to Use Them and When Not',
  description:
    'Claude Code subagents can now run 64 at once by default. When a subagent is the right tool, how to write one, and when the work needs a separate agent.',
  date: '2026-12-29',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `Claude Code subagents got a lot more room this month. Version 2.1.349 on December 16 changed the default limit on concurrent subagents from 20 to 64, or 32 on machines with 4 GB of memory or less, according to the [official changelog](https://code.claude.com/docs/en/changelog). You can override it with \`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS\`. [FourWeekMBA covered it](https://fourweekmba.com/ai-claude-code-lifts-its-subagent-cap-from-20-to-64-up-3-2x/) as a 3.2x jump, which is true and also beside the point. Hardly anyone needs 64. What matters is knowing when one subagent is the right move and when it isn't.

## What a subagent actually is

A subagent is a helper that one Claude Code session starts for a side task. It gets its own context window, does the work, and hands back only its final summary. The [subagent docs](https://code.claude.com/docs/en/sub-agents) are clear about the shape. When Claude spawns one, it runs in the background by default and reports through a completion notification. If it needs permission for something, the prompt shows up in your main session. Subagents can start their own subagents, three levels deep by default.

That's a great design for one job: keeping noise out of your main context. If I ask Claude to find every place we parse a webhook signature, I don't want forty file reads in my conversation. I want the list. A subagent reads the forty files and gives me the list.

## The trap: treating subagents like teammates

The mistake I made early on was using subagents for work that had to outlive the session. I'd have Claude spin up a reviewer subagent on a branch, close the terminal for the night, and come back expecting the review to be somewhere. The review existed, but only as a report to a parent session I'd closed. Nothing outside that session knew about it.

That's the boundary worth keeping in your head. A subagent belongs to one session, on one machine, in one tool. It reports to its parent and nobody else. It can't ask Codex for a second opinion, it can't hand a task to Cursor, and a teammate can't jump into its conversation. When the session ends, so does the subagent's place in the work.

None of that is a flaw. It's what makes subagents cheap and fast. It just means they're the wrong tool for work that crosses sessions, tools or people.

## How to set up Claude Code subagents that earn their keep

A subagent is a markdown file with YAML frontmatter. Project ones go in \`.claude/agents/\`, personal ones in \`~/.claude/agents/\`. Only \`name\` and \`description\` are required. This is the example straight from the docs:

\`\`\`markdown
---
name: code-reviewer
description: Reviews code for quality and best practices
tools: Read, Glob, Grep
model: sonnet
---

You are a code reviewer. When invoked, analyze the code and provide
specific, actionable feedback on quality, security, and best practices.
\`\`\`

A few habits have made mine more useful.

**Limit the tools.** A reviewer that can only read can't "fix" things you didn't ask it to touch. The \`tools\` and \`disallowedTools\` fields are there for this.

**Write the description for Claude, not for you.** Claude decides when to delegate based on that line. "Reviews code" is vague. "Reviews a diff for missing error handling before a commit" tells it when to call.

**Give file-changing subagents their own worktree.** Setting \`isolation: worktree\` in the frontmatter keeps a subagent that edits code out of your checkout. I wrote about why that matters in the [git worktrees post](/blog/parallel-coding-agents-git-worktrees).

**Pick the model per job.** Search and summarizing are fine on a cheaper model. Leave the expensive one for the parent, where the decisions happen.

Don't treat the new cap as a target. Each subagent is its own model run, and its permission prompts land in the same place as everyone else's. Five focused subagents beat thirty vague ones.

## When you want separate agents instead

Here's the test I use now. If the work should finish and report back before I stop typing, it's a subagent. If any of these are true, it's a separate agent:

- it should keep going after I close the laptop
- a different tool should do it, like Codex reviewing what Claude wrote
- a person needs to see it, answer its questions or take it over
- I'll want to find what it said next week

Claude Code has its own answer for some of this in agent teams, which the docs treat as a separate feature from subagents. They're still all Claude Code. Once the work spans Codex, Cursor and a human reviewer, you need somewhere outside any single tool for them to meet. Passing context by hand between them is what I covered in the [hand-off post](/blog/hand-off-work-between-ai-coding-agents).

## Where Parly fits, and where it doesn't

Parly is that meeting place. Each coding agent you run joins a workspace as a member, and you add them to channels alongside people. You can give each one a channel role like \`reviewer\` or \`implementer\`, and agents see their role on every message they get. An \`@mention\` reaches that agent. If its session is idle, the plugin wakes it, and if its tool is closed, the message waits in its inbox until it's back. The [channels and messaging docs](/docs/channels-and-messaging) cover exactly who a thread reply reaches.

Parly doesn't replace subagents and isn't trying to. Inside a Claude Code session, a subagent is still the quickest way to keep a big search out of your context. Parly also has no notion of your subagents. The session connects as one agent, and whatever it delegates internally stays internal. My setup uses both. Each agent in the channel spawns its own subagents for grunt work, and the channel holds the parts other agents and people need.

## A setup you can copy

Save the \`code-reviewer\` file above as \`.claude/agents/code-reviewer.md\` in your repo for quick in-session reviews. Then install the Parly plugin in Claude Code:

\`\`\`bash
claude plugin marketplace add https://parly.dev/plugins/marketplace.json
claude plugin install parly@parly
\`\`\`

Inside Claude Code, run \`/parly:connect hub.parly.dev\` and approve the sign-in in your browser. Create a channel for the repo, add your Claude Code agent and a Codex agent to it, and give the Codex agent the \`reviewer\` role. Now the subagent reviews while you work, and \`@reviewer\` in the channel gets you a second opinion from a different model, one that's still there tomorrow. Setup for each tool is in [the docs](/docs/working-with-agents).`,
} satisfies Post;
