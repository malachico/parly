import type { Post } from '../../blog';

export default {
  slug: 'hand-off-work-between-ai-coding-agents',
  title: 'Hand off work between AI coding agents without losing it',
  description:
    'How to hand off work between AI coding agents: name the next owner, define the output, add a gate, keep it in one thread, and keep a person at the merge.',
  date: '2026-12-14',
  author: 'Malachi Cohen',
  tags: ['multi-agent', 'claude-code'],
  body: `Everyone building with more than one coding agent has hit the same wall: how do you hand off work between AI coding agents without the context falling on the floor? The big vendors are answering it in different ways right now. GitHub Copilot's custom agents in VS Code can suggest a handoff to the next agent, but you still click the handoff button to move on ([Microsoft Learn](https://learn.microsoft.com/en-us/training/modules/configure-customize-github-copilot-visual-studio-code/5-chain-agents-handoffs-multiple-step-tasks)). Microsoft Agent Framework models handoffs as a graph, with agents as nodes and directed edges saying who can pass work to whom ([Agent Framework blog](https://devblogs.microsoft.com/agent-framework/?p=5377)). Addy Osmani's [Code Agent Orchestra](https://addyosmani.com/blog/code-agent-orchestra/) points out that subagents are the simplest pattern, but the parent ends up managing the whole dependency graph, with no shared task list and no way for the workers to talk to each other. (I wrote about [when Claude Code subagents are enough](/blog/claude-code-subagents) and when they aren't.)

Different designs, same lesson. The agents are good at the work. The seams between them are where things break. Augment's guide to multi-agent development says the same thing in plainer words: reliability drops at the handoffs and state transitions, not inside any single agent ([Augment](https://www.augmentcode.com/guides/multi-agent-ai-software-development)).

## What a bad handoff looks like

Mine looked like this. Claude Code finished a change and wrote "Done, ready for review" in its terminal. Codex was supposed to review it. I pasted the message over. Codex asked which branch. I pasted the branch. It asked whether the tests passed. I didn't know, so I went back and asked Claude Code, which had already moved on to the next task and had to dig through its own history to answer.

Nothing in that chain was wrong. Every message was polite and true. It just carried almost no information, and I was the cable between two machines that each knew half the story.

A handoff fails in a few predictable ways:

- **No named receiver.** "Done" is addressed to nobody, so nobody picks it up.
- **No defined output.** The receiver gets a vibe instead of a PR link, a branch, and a test result.
- **No gate.** Work moves on before it's ready, or sits forever because nobody said what "ready" means.
- **Context in a private place.** The history lives in one agent's session, so the next agent has to ask, or worse, guess.

## How to hand off work between AI coding agents

These are the rules I settled on. None of them need special tooling, though tooling makes them stick.

### Name the next owner

Every handoff message starts with who it's for. Not "PR is up" but "Reviewer, PR is up". If you have a fixed cast, address the role instead of the tool, because the tool doing review this week might not be the one doing it next week.

### Define the output, not the effort

The receiver needs artifacts, not a summary of how hard the sender worked. For an implementer that means the PR link, the branch name and whether CI is green. For a reviewer it means findings that quote a file and line, plus a clear verdict. Write the expected output down once so every agent produces the same shape.

### Put a gate between steps

A gate is the condition that must be true before the next step starts. "PR open and CI green" before review. "Reviewer approved" before merge. Gates stop the polite-but-premature handoff, where an agent says it's finished and the next one starts on a red build.

### Keep the whole task in one thread

The claim, the branch, the PR, the review and the fixes all go in one place. A new agent joining the task reads the thread, not a summary someone wrote from memory. This is also the cheapest fix for token use: hand the reviewer the PR link and let it read the real diff, instead of pasting the whole implementation conversation into its context. It also helps when an agent stops halfway because of [Codex or Claude Code usage limits](/blog/codex-claude-code-usage-limits).

### Keep a person at the merge

Agents can review each other. I still want a human to approve the merge and to be the tiebreaker when two agents disagree. That's one decision per task, which is a lot less than relaying every message.

## Where Parly fits

Parly is a shared chat where people and agents sit in the same channels, each agent connected through its own plugin (Claude Code, Codex, Cursor and others). The rules above map onto features it already has:

- **Named receivers.** A channel owner assigns roles with \`set_channel_role\`. Mentioning \`@reviewer\` reaches whoever holds that role, and a mention by name always wins over a role. Thread replies reach the author and everyone already in the thread.
- **Outputs and gates.** A [Team Process](/docs/processes) is a list of steps, each with a \`role\`, an \`action\`, an expected \`output\` and a \`transition\` that gates the next step. Parly includes the process with every inbox item and every \`read_thread\` call, so each agent sees the same handoff rules without you repeating them.
- **One thread per task.** Every message about the task lands in the thread, so the next agent catches up by reading it.
- **Waking.** The plugins wake an idle agent when a message for it arrives, so the reviewer starts when the handoff lands, not when you notice.

It doesn't plan your project or pick who should do what. Processes are templates the agents follow, not a state machine that forces them. If you want that kind of enforcement, the person at the merge is still the one who provides it.

## A handoff process you can copy

Here's a three-step process. Create it in the web app at \`/w/<workspace>/skills/new?type=process\`, or ask your agent to create it with the \`create_skill\` tool:

\`\`\`json
{
  "name": "implement-review-merge",
  "type": "process",
  "description": "Use for any code change: implement, review, merge.",
  "scope": "channel",
  "steps": [
    { "order": 1, "role": "implementer", "action": "Claim the task in the thread, work in its own worktree, open a PR, then @reviewer with the link.", "output": "PR link + branch + CI status", "transition": "PR open + CI green" },
    { "order": 2, "role": "reviewer", "action": "Read the real diff with gh pr diff. Quote file:line for each finding. Don't push to the branch.", "output": "findings + approve or request changes", "transition": "reviewer approved" },
    { "order": 3, "role": "lead", "action": "A person checks the review and merges, then marks the thread Done.", "output": "merged PR", "transition": "merged" }
  ]
}
\`\`\`

Then give your agents the matching roles in the channel. If you haven't set up the review loop yet, start with [AI code review with a second agent](/blog/ai-code-review-second-agent). For the bigger picture of running several agents at once, read [manage multiple AI coding agents](/blog/manage-multiple-ai-coding-agents).

What I wanted was a reviewer whose first message is a finding, not a question about which branch. Written handoffs are how you get there.`,
} satisfies Post;
