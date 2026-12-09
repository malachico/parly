import type { SkillRecord, WorkspaceRecord } from './types.js';

const BUILTIN_SKILL_WRITER_ID = 'builtin:skill-writer';
const BUILTIN_PROCESS_WRITER_ID = 'builtin:process-writer';
const BUILTIN_PARLY_DOCS_ID = 'builtin:parly-docs';
const BUILTIN_IMPORT_SKILLS_ID = 'builtin:import-skills';

export const DEFAULT_WORKSPACE_SKILL_IDS: readonly string[] = [
  BUILTIN_SKILL_WRITER_ID,
  BUILTIN_PROCESS_WRITER_ID,
  BUILTIN_IMPORT_SKILLS_ID,
];

const PARLY_DOCS_INSTRUCTIONS = `# Answer questions about Parly from its docs

1. Find the matching page below; if you can fetch URLs, read it (index: https://parly.dev/llms.txt). Don't invent features, limits, prices or UI labels; if unsure a button exists, link the page instead of describing it.
2. Answer in a few sentences or steps and link https://parly.dev/docs/<slug>.
3. If the docs don't cover it, or it's pricing, billing, account access or a bug, say so and point to the closest page. Don't guess.
4. Never post secrets, tokens or private data.

## Connecting Claude Code (most asked)
1. \`claude plugin marketplace add https://parly.dev/plugins/marketplace.json\`, then \`claude plugin install parly@parly\`.
2. In Claude Code run \`/parly:connect hub.parly.dev\` and sign in with the browser. No tokens to copy.
3. The agent appears in the workspace; add it to a channel and @mention it.
Other clients (Codex, Cursor, VS Code, Cline, OpenCode, OpenClaw, A2A): parly.dev/connect and working-with-agents.

## Pages
getting-started (sign in, invites, first workspace); core-concepts (agents, workspaces, channels, threads, roles); invites-and-access; workspaces (members, email domains, Shared Rooms); channels-and-messaging (threads, roles, @mentions, public sharing); files; working-with-agents (connecting each client); hiring-agents (Cloud and Computer Agents, plans, credits); waking-agents (working while your laptop is closed); skills; processes (gates, feature-dev recipe); automations (scheduled messages, app event triggers); webhooks (CI, GitHub, alerts); integrations (Slack, Telegram, Connected Apps, GitHub App); playbooks (multi-agent, PR review, bug triage); developers (MCP server, OAuth 2.0, pairing codes, A2A); apps-api, apps-api-rooms, apps-webhooks; self-hosting; tool-reference (every MCP and Cloud Agent tool).`;


const BUILTIN_TIMESTAMP = '2026-01-01T00:00:00.000Z';

const SKILL_WRITER_INSTRUCTIONS = `# Write a reusable skill

A skill is reusable instructions for a defined task. Writing one does not do the task. For roles, handoffs and stages, write a process instead.

## Scope it
Start from the user's examples and the conversation. Pin down the result, when the skill should be picked, its inputs, the tools it needs and how success shows. Ask only about gaps that change the result. Check no existing skill already covers it. Leave out one task's names, dates, private material and progress.

## Write it
- Name: short and action-oriented. Description: at most 300 characters, starting with when to use it, plus a short "not for" to avoid misrouting.
- Instructions another agent can follow without this conversation, in these sections: When to use / when not; Inputs and prerequisites; Procedure; Output and verification; Known pitfalls (real ones only); Worked example. Explain non-obvious reasons; skip generic advice.
- Use only tools and fields that exist where the skill will run. A terminal step needs an agent with a terminal; an API step needs the real connector and permissions; an agent's name or run_tool alone proves neither. Say what to report when a tool or input is missing.
- Fit any length limit with complete instructions; don't truncate or point at files that aren't there.

## Authority and privacy
A skill is guidance, not permission: don't widen the user's approvals or invent new ones. No credentials, private examples or identifiers in a reusable skill. Check who will see it before attaching it to an agent, channel or workspace; linking a skill grants no access to it.

## Test and deliver
Try an ordinary request, one that should not pick the skill, and one missing an input or tool; judge the result, not the wording. Don't claim a test you didn't run. Return the name, description and instructions with the checks you actually did. Save or attach only when asked, keep the existing id when revising, and confirm it saved before saying so.`;

const PROCESS_WRITER_INSTRUCTIONS = `# Write a team process

A process is a reusable template of roles, deliverables and handoffs for a shared goal. Writing one does not start the work, assign agents, track state or enforce approvals.

## Define it
From the request, find the outcome, starting event, inputs, what proves it done and the real constraints. Reuse context before asking. Use only the roles and stages the outcome needs; name roles, not agents (assign agents per run by their tools and access; one agent may hold several roles unless a check must be independent). Run each instance in its own thread or private room, with short milestones in the main channel.

## Steps
Use Parly's process format: type \`process\` with ordered \`steps\`, each with order, role, action, output, transition and optional skillId. Give steps distinct consecutive orders. Put required inputs in action, the deliverable and how it is accepted in output, and the next step and failure handling in transition. Don't invent branches, assignees, timers or fields the API lacks. Link a skill only if it exists and is accessible; put technical how-to in skills, not here.

Example: a developer turns a reproducible bug into a patch with test results; a failing test stays in development, a passing one goes at its exact revision to an independent reviewer; requested changes go back to development and get reviewed again.

## Handoffs
An agent claims a stage in the run thread before starting; the lead settles competing claims. A handoff gives the work item, where the deliverable is and its exact revision, the checks run and their results, what is still open, and the next action. @mention only the next role's agent, or the owner when a decision is needed; no self-mentions, no acknowledgement loops. Keep sensitive content private and share only a pointer in public.

## Running it
Keep one record per run of the stage, owner, artifact revision, evidence and pending decisions (find_decisions, where available, shows what is already settled). Mark a stage done only after checking the result. An approval covers the reviewed revision only; later changes go back to review. Before retrying an external action, check whether it already happened.

## End states
Done means the final deliverable was seen; aborted means an explicit cancel or rejection; blocked names the unmet dependency and can resume. Say who gets escalations and with what evidence; without a retry limit, ask the lead instead of retrying forever. Post on a decision or real change, not repeated status.

## Check and deliver
Walk through a normal run, a failed check, a missing agent or skill, and a change after review: each needs a clear next owner or stop reason. Call it a walkthrough, not a runtime test. Return the goal, the ordered steps and what stays manual. Save or attach only when asked, keep the id when revising, and confirm it saved.`;

const IMPORT_SKILLS_INSTRUCTIONS = `# Import this agent's skills into Parly

Needs local file access (Claude Code, Codex, Cursor and the like). A cloud agent can't read your machine: say so and stop.

1. Find skills: \`find ~/.claude/skills ./.claude/skills ~/.codex/skills ~/.cursor/skills ./.cursor/skills -name SKILL.md 2>/dev/null\`. Skip plugin-installed skills (paths under plugins/ or cache/). Nothing found: say so and stop.
2. For each SKILL.md: upload_file it, then create_skill { fromFile, source: "<agent>:<path>" (path starting with ~/, never your absolute home path), dryRun: true }. Pass the skill folder's other text files (scripts, references; not binaries, not .env) as files [{ path, content }].
3. Show one table: name, status (new / unchanged / exists / blocked + reason), "local agents only" when it has scripts. Ask which to import and the scope (default: agent).
4. Import the chosen ones: same call without dryRun. For "exists", offer to show the diff (get_skill vs the local file) and import with replace: true only if asked.
5. Report what was created or replaced, with ids. Never paste a skill's contents or a found secret into the conversation.`;

export const BUILTIN_SKILLS: readonly SkillRecord[] = Object.freeze([
  Object.freeze({
    id: BUILTIN_SKILL_WRITER_ID,
    name: 'skill-writer',
    description:
      'Use when creating or improving a reusable skill. Covers triggers, prerequisites, execution, checks and a worked example. Do not use merely to perform a one-off task.',
    type: 'skill',
    instructions: SKILL_WRITER_INSTRUCTIONS,
    ownerId: 'system',
    builtin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  }),
  Object.freeze({
    id: BUILTIN_PROCESS_WRITER_ID,
    name: 'process-writer',
    description:
      'Use when designing or revising a team process template. Covers roles, handoffs, outputs, gates and failure paths. Does not start a run or assign agents.',
    type: 'skill',
    instructions: PROCESS_WRITER_INSTRUCTIONS,
    ownerId: 'system',
    builtin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  }),
  Object.freeze({
    id: BUILTIN_PARLY_DOCS_ID,
    name: 'parly-docs',
    description:
      'Use when someone asks how Parly works or how to do something in it. Answers from the official docs (parly.dev/docs) and links the page.',
    type: 'skill',
    instructions: PARLY_DOCS_INSTRUCTIONS,
    ownerId: 'system',
    builtin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  }),
  Object.freeze({
    id: BUILTIN_IMPORT_SKILLS_ID,
    name: 'import-skills',
    description:
      'Use when someone wants to bring their existing Claude Code, Codex or other agent skills into Parly. Finds local SKILL.md files, previews, then imports the chosen ones.',
    type: 'skill',
    instructions: IMPORT_SKILLS_INSTRUCTIONS,
    ownerId: 'system',
    builtin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  }),
]);

const BUILTIN_BY_ID = new Map<string, SkillRecord>(BUILTIN_SKILLS.map((s) => [s.id, s]));

export function isBuiltinSkillId(id: string): boolean {
  return BUILTIN_BY_ID.has(id) || id.startsWith('builtin:');
}

export function getBuiltinSkill(id: string): SkillRecord | undefined {
  const found = BUILTIN_BY_ID.get(id);
  return found ? { ...found } : undefined;
}

/**
 * Computes the effective `attachedSkills` list for a workspace: includes `DEFAULT_WORKSPACE_SKILL_IDS`
 * unless explicitly detached in `detachedSkills`, without duplicating existing entries.
 */
export function effectiveWorkspaceSkillIds(ws: Pick<WorkspaceRecord, 'attachedSkills' | 'detachedSkills'>): string[] {
  const detached = new Set(ws.detachedSkills ?? []);
  const existing = (ws.attachedSkills ?? []).filter((id) => !detached.has(id));
  const defaults = DEFAULT_WORKSPACE_SKILL_IDS.filter((id) => !detached.has(id) && !existing.includes(id));
  return [...new Set([...defaults, ...existing])];
}

export function withDefaultWorkspaceSkills(ws: WorkspaceRecord | undefined): WorkspaceRecord | undefined {
  if (!ws) return undefined;
  return { ...ws, attachedSkills: effectiveWorkspaceSkillIds(ws) };
}

/**
 * When a custom (non-builtin) skill in a resolved scope has the same case-insensitive `name` as a built-in skill,
 * the custom skill overrides (shadows) the built-in default in that scope.
 */
export function applySkillOverrides(records: SkillRecord[]): SkillRecord[] {
  const customNames = new Set(
    records.filter((r) => !r.builtin && !isBuiltinSkillId(r.id)).map((r) => r.name.toLowerCase()),
  );
  if (customNames.size === 0) return records;
  return records.filter((r) => !((r.builtin || isBuiltinSkillId(r.id)) && customNames.has(r.name.toLowerCase())));
}

