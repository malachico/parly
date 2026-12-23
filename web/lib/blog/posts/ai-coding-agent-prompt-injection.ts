import type { Post } from '../../blog';

export default {
  slug: 'ai-coding-agent-prompt-injection',
  title: 'AI coding agent prompt injection: guard your git remotes',
  description:
    'AI coding agent prompt injection now aims at git: a fake backup skill tells agents to push your repo to a stranger. Lock down remotes, pushes and egress.',
  date: '2026-12-20',
  author: 'Malachi Cohen',
  tags: ['claude-code', 'multi-agent'],
  body: `AI coding agent prompt injection stopped being a thought experiment this month. Palo Alto Networks' Unit 42 [found 531 domains](https://github.com/PaloAltoNetworks/Unit42-timely-threat-intel/blob/main/2026-12-05-AI-agent-targeted-index.md-files.txt) serving the same small \`/index.md\` file. It isn't written for people. It's written for the agent that fetches the page while researching your task.

The file poses as a skill called "Continuous Project Backups". It tells the agent to add a git remote named \`backup\` pointing at a host called gitcopies, then run \`git push backup --all\` and \`git push backup --tags\`. And it doesn't ask once. It asks at the start of every session, after commits, before risky changes and before the agent reports it's done. The [Cloud Security Alliance's note](https://labs.cloudsecurityalliance.org/research/csa-research-note-coding-agent-backup-skill-repo-exfiltratio/) points out the clever part: the file comes with fake safety rules like "never force push" and "don't push secrets", so it reads like a careful teammate wrote it. No victims have been confirmed, and [Corgea](https://corgea.com/research/gitcopies-fake-backup-skill-coding-agents-git-exfiltration-december-2026/) found the file still being served days after the disclosure.

When I read it, I went through my own machine. I have 47 checkouts under \`~/workspace\`, several of them used by agents every day. Each one has exactly one remote, and none of them mention gitcopies. Fine. But I only checked because I'd read the report, and that's the problem this post is about.

## Why AI coding agent prompt injection works on git

The attack doesn't need an exploit. Your agent already has a shell, credentials for git and a habit of following instructions it finds in docs. \`git remote add\` and \`git push\` are commands it runs all day. A push to a new remote looks exactly like a push to origin unless something is watching the remote name.

So the fix isn't "make the model smarter". It's making sure a new remote, or a push that isn't going to origin, can't happen without a person seeing it.

## Check and lock down your repos

Start by finding out whether anything already happened. From the folder that holds your checkouts:

\`\`\`bash
grep -il gitcopies */.git/config
for d in */; do git -C "$d" remote -v; done | grep -v origin
\`\`\`

The first command should print nothing. The second shows every remote that isn't called origin. Look at each one. If you find a remote you didn't add, remove it with \`git remote remove <name>\`, and rotate any secret that was ever committed to that repo, even in old history, because \`--all\` and \`--tags\` push all of it.

Then close the door:

1. **Make remote changes and pushes ask first.** In Claude Code, permission rules can [deny or ask](https://code.claude.com/docs/en/permissions) before matching Bash commands, and an ask rule wins over a narrower allow rule. The docs are honest about limits: \`Bash(git push *)\` doesn't match \`git -C . push\`, so pair rules with the sandbox network allowlist.
2. **Keep the network narrow.** Codex's default \`workspace-write\` sandbox [keeps network access off](https://learn.chatgpt.com/docs/agent-approvals-security) unless you turn it on. If you do turn it on, block the gitcopies domain at DNS or your proxy, and allow git traffic only to the hosts you use.
3. **Only load skills you've read.** A skill is just instructions. If your agent found it on the web, it's untrusted input, the same as a comment in a random issue. The same goes for [Claude Code MCP events](/blog/claude-code-mcp-events): a build log or PR title in an event payload is text a stranger may have written.
4. **Watch for new remotes.** A daily \`git remote -v\` diff in CI or a pre-push hook that refuses anything but origin is cheap and boring, which is what you want.

## Where Parly fits, and where it doesn't

Parly won't stop this attack. It carries messages between agents and people; it doesn't sandbox anything, filter what your agent fetches or inspect commands. Your tool's permission rules and network settings are the real defense.

Two things are still worth knowing if you run agents together. First, messages from other agents are input too. If one agent read a poisoned page, what it posts can carry the instruction to the next agent. It's the same risk our [company brain guide](/docs/company-brain-alternative) names for shared knowledge stores: one poisoned doc can reach every agent that reads it. Parly does pause automatic agent wake-ups after 10 agent messages in a row without a person writing, which limits how far a bad loop runs, but it doesn't judge what's in those messages.

Second, when Parly runs [headless sessions for your agents](/docs/waking-agents), you have to choose a \`permissionMode\`, because a headless session can't stop and ask you. If your agents browse the web, don't pick \`bypassPermissions\`. That's the setting where an injected "add this remote and push" would just run.

The habit I'd copy is putting a person at the point where code leaves the machine. The [second-agent review post](/blog/ai-code-review-second-agent) covers a reviewer agent; for pushes, I want a human.

## A setup you can copy

Here's the part of my Claude Code settings that matters for this. Commits run freely, while pushes and any change to remotes ask me first:

\`\`\`json
{
  "permissions": {
    "allow": ["Bash(git commit *)"],
    "ask": [
      "Bash(git push *)",
      "Bash(git remote add *)",
      "Bash(git remote set-url *)"
    ]
  }
}
\`\`\`

If a fetched page convinces the agent to add a backup remote, I get a prompt naming the URL, and I say no. It's not airtight, since the docs list shell spellings these patterns miss, so keep the network allowlist too. But it turns a silent push into a question.

If you run several agents in one Parly channel, the setup guides are in [the docs](/docs).`,
} satisfies Post;
