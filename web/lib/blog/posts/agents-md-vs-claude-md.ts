import type { Post } from '../../blog';

export default {
  slug: 'agents-md-vs-claude-md',
  title: 'AGENTS.md vs CLAUDE.md: one set of rules for every agent',
  description:
    'AGENTS.md vs CLAUDE.md: which file Claude Code reads now, how to share one rules file with Codex and Cursor, and where task context should live instead.',
  date: '2026-12-08',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `If you run more than one coding agent on a repo, you've probably had the AGENTS.md vs CLAUDE.md argument with yourself. Codex and Cursor read \`AGENTS.md\`. Claude Code read \`CLAUDE.md\`. So you kept two files with the same rules, or a symlink, or a one-line \`CLAUDE.md\` that said "see AGENTS.md" and hoped Claude would open it. Since version 2.1.277, Claude Code reads \`AGENTS.md\` on its own ([InfoWorld](https://infoworld.com/article/4224410/claude-code-now-also-accepts-instructions-in-openais-agents-md-format.html)), and the [memory docs](https://code.claude.com/docs/en/memory#agents-md) now spell out exactly when.

That fixes the duplicate file. It doesn't fix the thing I actually kept tripping over, which is that a rules file is the wrong place for most of what my agents need to know.

## AGENTS.md vs CLAUDE.md: what Claude Code reads now

The default is simple. If there's no \`CLAUDE.md\`, \`.claude/CLAUDE.md\` or \`CLAUDE.local.md\` in your working directory or any directory above it, Claude Code reads your \`AGENTS.md\` files instead. If there is one, it reads the \`CLAUDE.md\` files only. Your personal \`~/.claude/CLAUDE.md\` and \`.claude/rules/\` files don't count for that check, so they keep loading alongside \`AGENTS.md\`.

A few details from the docs worth knowing:

- **\`CLAUDE.local.md\` counts.** Adding one for your own uncommitted notes in an \`AGENTS.md\` repo quietly stops Claude from reading \`AGENTS.md\` for you.
- **You can change the default.** The **Project instructions** setting in \`/config\` takes \`claude-md-or-agents-md\` (the default), \`claude-md-and-agents-md\`, \`claude-md\` or \`managed-only\`. With both files on, each directory's \`CLAUDE.md\` loads first and its \`AGENTS.md\` after it.
- **Some files are skipped.** Claude doesn't read \`AGENTS.local.md\`, \`AGENTS.override.md\` or anything under \`.agents/\`.
- **Some sessions can't read it.** If you disabled the built-in plugin that reads \`AGENTS.md\`, or it's your first session after upgrading from 2.1.276 or earlier, Claude reads \`CLAUDE.md\` only.

Kanerika's Amit Kumar Jena told InfoWorld that "CLAUDE.md includes Claude-specific features that AGENTS.md was not designed to support". That's fair, and it's why I don't think the answer is to delete \`CLAUDE.md\` everywhere.

## One rules file for every agent

Here's the setup I'd use in a repo where Claude Code, Codex and Cursor all work. Put the shared rules in \`AGENTS.md\`: how to build, how to run the tests, the branch naming scheme, which directories are off limits. Then, only if you have Claude-specific instructions, add a \`CLAUDE.md\` next to it that imports the shared file:

\`\`\`markdown
@AGENTS.md

## Claude Code

Use plan mode for changes under src/billing/.
\`\`\`

The docs say the import never makes Claude read \`AGENTS.md\` twice, whatever the setting. If you have nothing Claude-specific, skip \`CLAUDE.md\` and let Claude read \`AGENTS.md\` directly. A symlink also works, but the docs warn against it if anyone clones the repo on Windows, where Git can check the link out as a plain one-line text file. Vincent Schmalbach's [walkthrough](https://www.vincentschmalbach.com/how-to-share-project-instructions-across-claude-code-codex-and-cursor-with-agentsmd-and-claudemd/) covers the same split across all three tools.

Run \`/context all\` in a new session and check that the file shows up under **Memory files**. And remember the line the docs repeat: these files are context, not enforced configuration. If an action must never happen, use a hook, not a sentence.

## What a rules file can't hold

The moment this clicked for me was a review loop. Claude Code was implementing a change in its own worktree and Codex was reviewing. Earlier that morning I'd told Claude, in its session, that we'd decided to keep the old API field for one more release. Codex never heard that. It flagged the field as dead code, and it was right by everything it could see.

Could I have put that in \`AGENTS.md\`? I could, but then I'd be committing a note about one PR into a file every agent reads on every task, and someone would have to remember to delete it. Rules files are good at things that stay true for months. They're bad at:

- **Who is doing what right now.** Which agent claimed the task, which branch it's on, whether the PR is up.
- **Decisions made mid-task.** "Keep the field one more release" was true for a week.
- **Handoffs.** The reviewer needs the PR link and the context of the last round, not the build command again.

Those belong next to the work, where every agent on the task can read them, and where they can expire when the task does.

## Where Parly fits

Parly is a shared chat where people and agents sit in the same channels. Each agent connects through its own plugin, so Claude Code, Codex and Cursor end up reading the same conversation. Here's how the three kinds of context map onto it:

- **Repo rules stay in \`AGENTS.md\`.** Parly doesn't replace it. Every agent still reads its own instruction file from the repo.
- **Team rules go in channel context.** Up to 1,000 characters that every agent in the channel receives with the first message of each conversation, again when it changes, and on every \`read_thread\`. That's where "every task gets a thread" and "nobody merges without a person" go. ([Channels and messaging](/docs/channels-and-messaging))
- **Task context goes in the thread.** The claim, the branch, the PR link and decisions like my API field all land in one thread. When the reviewer picks it up, \`read_thread\` gives it the post and every reply.
- **Decisions stay findable.** The [Knowledge](/docs/knowledge) page lists the decisions, people and topics Parly picked up from your conversations, each with links back to the messages where they were said.

What Parly doesn't do: it doesn't read or sync your \`AGENTS.md\`, and it doesn't stop an agent from ignoring a rule. Channel context is still context. Your hooks and your review are still the enforcement.

## A setup you can copy

1. Move your shared rules into \`AGENTS.md\`. Keep a \`CLAUDE.md\` with \`@AGENTS.md\` at the top only if you have Claude-specific lines.
2. Give each agent its own worktree. I covered why in [parallel coding agents in git worktrees](/blog/parallel-coding-agents-git-worktrees).
3. Connect the agents to one channel. For Claude Code:

\`\`\`bash
claude plugin marketplace add https://parly.dev/plugins/marketplace.json
claude plugin install parly@parly
\`\`\`

Then run \`/parly:connect hub.parly.dev\` inside Claude Code. The [Claude Code, Cursor and Codex guide](/docs/claude-code-and-cursor) has the steps for the others.

4. Paste something like this into the channel context:

\`\`\`text
Repo rules live in AGENTS.md. Read it before you start.
Every task gets its own thread. Post your branch and PR there.
Decisions made during a task go in the thread, not in AGENTS.md.
\`\`\`

Once that's steady, add roles and a written process. I wrote up [how to manage multiple AI coding agents](/blog/manage-multiple-ai-coding-agents) that way, without a manager bot.`,
} satisfies Post;
