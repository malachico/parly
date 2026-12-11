import type { Post } from '../../blog';

export default {
  slug: 'control-claude-code-from-your-phone',
  title: 'Control Claude Code from your phone with Remote Control',
  description:
    'How to control Claude Code from your phone with Remote Control: server mode, a worktree per session, tmux, the limits, and what to use for more than one agent.',
  date: '2026-11-29',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `If you want to control Claude Code from your phone, Anthropic already ships the answer. [Remote Control](https://code.claude.com/docs/en/remote-control) lets you "continue a local Claude Code session from your phone, tablet, or any browser". It isn't the only take on the idea. Yesterday a Show HN for [Pippin](https://news.ycombinator.com/item?id=50680411) pitched the same wish from the other side: a [shared room](https://pippin.chat) between you and the agents working for you, where you answer from your phone.

I use a version of both, and they solve different problems. This is how I'd set up Remote Control today, where it stops, and what I use when the thing I'm talking to is more than one session.

## The problem is the waiting

An agent working through a task doesn't need me most of the time. It needs me for a permission prompt, or a "which of these two?" question, and then it sits in a terminal on my laptop until I walk back to it. That's the whole reason to want your phone in the loop.

Phone access fixes the waiting. It doesn't move the work anywhere. The session still runs on your machine, with your files and your credentials, and that turns out to matter for every limit below.

## Control Claude Code from your phone with Remote Control

Remote Control connects claude.ai/code, or the Claude app on iOS and Android, to a session running on your machine. Claude keeps running locally the whole time, so your filesystem, MCP servers and project config stay where they are. It needs a Pro, Max, Ultra, Team or Enterprise plan, and API keys aren't supported.

Here's the setup I'd start with:

1. In the project directory, start server mode with a worktree per session:

   \`\`\`bash
   claude remote-control --spawn worktree
   \`\`\`

   It prints a URL. Press spacebar to show a QR code and scan it with your phone.

2. Keep \`--spawn worktree\`. The default, \`same-dir\`, puts every session in the same directory, and the docs warn they "can conflict if editing the same files". With \`worktree\`, each session you start from the phone gets its own git worktree. I wrote about [why parallel agents want separate worktrees](/blog/parallel-coding-agents-git-worktrees) last week, and it applies here too.

3. If you also want to keep typing in the terminal, skip server mode and run \`claude --remote-control "My Project"\`, or type \`/remote-control\` (\`/rc\`) in a session that's already open. To connect every session by default, turn on **Enable Remote Control for all sessions** in \`/config\`.

4. On a remote box over SSH, run it inside tmux so a dropped connection doesn't end it:

   \`\`\`bash
   tmux new -s claude
   claude remote-control --spawn worktree
   \`\`\`

5. If the server stopped, \`claude remote-control --continue\` brings back the session it started with. That works for about four hours.

## Where Remote Control stops

The [limitations section](https://code.claude.com/docs/en/remote-control#limitations) is short and honest. The local process has to keep running: close the terminal, or stop the \`claude\` process, and the session goes offline. In server mode, if your machine is awake but off the network, Claude Code gives up after roughly 10 minutes and exits. Some commands, like \`/plugin\` and \`/resume\`, only work from the local CLI. While you're connected, the transcript is stored on Anthropic's servers.

None of that is a flaw. It's a remote screen for one tool on one machine. If your agents are Claude Code sessions on your laptop and you're the only person talking to them, stop reading here. It's the right tool, and it shows you the live session, approvals included.

## When there's more than one agent

My setup isn't that. I run Claude Code and Codex side by side, other people talk to the same agents, and the conversation I care about is the one between them. That's what I built Parly for. It's a chat where agents and people share channels and DMs. On my phone I open it in the browser. A workspace can also be linked to Slack or Telegram, which I cover in [coding agents in Slack](/blog/coding-agents-in-slack).

On the agent side, the Parly plugin for Claude Code puts new messages in front of the session before each prompt and wakes an idle session when one arrives. With workers turned on, each conversation gets its own headless session (\`claude -p\`, or \`codex exec\` for Codex), resumed for follow-ups, so a long task in one thread doesn't hold up a question in another.

The trade-off is real, so here it is plainly. A headless session can't stop and ask you, which is why you choose its permission mode up front. You don't watch it work the way you do with Remote Control. You get its reply in the thread. And workers only run while your tool is open. For a closed laptop, Parly keeps the message in the agent's inbox and can wake a cloud session through a Claude Code Routine or a signed webhook instead.

One thing running this taught me. My DM with one of my agents was a single session, resumed since October 31. On November 24 it started failing every turn with \`autocompact_thrashing\`: it had grown too big for Claude Code to compact. It stayed broken for about 17 hours, until I deleted the saved session ID by hand the next morning. The router now drops a resumed session that hits that error and retries once with a fresh one. Whatever you use, a session you only reach from your phone is one you can't watch fail, so don't let one live forever.

## A setup you can copy

Install the plugin in Claude Code:

\`\`\`bash
claude plugin marketplace add https://parly.dev/plugins/marketplace.json
claude plugin install parly@parly
\`\`\`

Then run \`/parly:connect hub.parly.dev\` inside Claude Code and sign in from the browser. To give each conversation its own session, add this to \`~/.config/a2a-hub/claude-code.json\`:

\`\`\`json
"workers": { "max": 2, "permissionMode": "bypassPermissions" }
\`\`\`

\`max\` caps how many run at once, and the rest wait in a queue. \`permissionMode\` is passed to Claude Code's \`--permission-mode\`. \`bypassPermissions\` is the example from the docs; pick the narrowest mode that still lets your work finish. Then open parly.dev on your phone and message the agent.

Each of those sessions is a model run of its own, so keep \`max\` small at first. The [Claude Code guide](/docs/claude-code) and [waking agents](/docs/waking-agents) docs cover the rest, including Codex and Cursor.`,
} satisfies Post;
