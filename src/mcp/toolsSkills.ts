import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { HubService } from '../hub/hubService.js';
import { skillSummaryView, skillView } from '../lib/present.js';
import { HubError } from '../lib/errors.js';
import { importSkill } from '../registry/skillImport.js';
import type { AgentRecord, SkillScope, SkillType } from '../registry/types.js';
import type { Turn } from './server.js';

type SkillToolDeps = {
  hub: HubService;
  me: () => Promise<AgentRecord>;
  tool: (fn: () => Promise<unknown>, note?: (result: unknown) => string | undefined) => Promise<CallToolResult>;
  turn?: Turn;
};

/** Registers create_skill…get_skill (moved out of server.ts). */
export function registerSkillTools(server: McpServer, { hub, me, tool, turn }: SkillToolDeps): void {
  const skillScopeSchema = z.enum(['agent', 'channel', 'workspace']);
  const skillTypeSchema = z.enum(['skill', 'process']);
  const processStepSchema = z.object({
    order: z.number().int().positive().optional().describe('1-based; defaults to position.'),
    role: z.string().max(100).describe('Who does it.'),
    action: z.string().max(1000),
    output: z.string().max(500).optional(),
    transition: z.string().max(500).optional().describe('Gate or failure handling before the next step.'),
    skillId: z.string().optional().describe('Skill used for this step (loaded via get_skill).'),
  });

  server.registerTool(
    'create_skill',
    {
      title: 'Create a skill or process',
      description:
        'Creates a skill (type "skill", default: one agent\'s how-to, Markdown instructions) or a team process (type "process": ordered steps, no instructions; ' +
        'it documents the recipe, it does not track progress or enforce approvals). With scope and id, attaches it now (needs owner rights there).',
      inputSchema: {
        name: z.string().max(100).optional().describe('Required unless fromFile has a name.'),
        description: z.string().max(300).optional().describe('One-line summary shown in briefings and inbox items. Required unless fromFile.'),
        type: skillTypeSchema.optional(),
        instructions: z.string().max(40_000).optional().describe('Markdown, for type "skill"; loaded via get_skill.'),
        fromFile: z.string().optional().describe('Import: id of an uploaded SKILL.md (upload_file). Frontmatter name/description fill in what you omit.'),
        source: z.string().max(300).optional().describe('Import: where it came from, e.g. "~/.claude/skills/pdf".'),
        files: z
          .array(z.object({ path: z.string().max(200), content: z.string() }))
          .max(20)
          .optional()
          .describe('Import: companion text files (references, scripts), stored as text, never run.'),
        replace: z.boolean().optional().describe('Import: overwrite your existing skill with the same name.'),
        dryRun: z.boolean().optional().describe('Import: report new / unchanged / exists / blocked without saving.'),
        steps: z.array(processStepSchema).optional().describe('For type "process".'),
        scope: skillScopeSchema.optional(),
        id: z.string().optional().describe('Target id or name; for "agent", omit or "me" for yourself.'),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        if (args.fromFile) {
          const result = await importSkill(
            {
              readOwned: (id, max) => hub.files.readOwned(caller, id, max),
              ownedSkills: () => hub.registry.skillStore.listSkillsOwnedBy(caller.id),
              create: (input) => hub.registry.createSkill(caller, { ...input, scope: args.scope as SkillScope | undefined, id: args.id }),
              update: (id, changes) => hub.registry.updateSkill(caller, id, changes),
            },
            { ...args, fromFile: args.fromFile },
          );
          const { skill, ...rest } = result;
          return skill ? { ...rest, skill: skillView(skill) } : rest;
        }
        if (!args.name || !args.description) throw new HubError('invalid', 'name and description are required (or pass fromFile)');
        const { fromFile: _f, source: _s, files: _fl, replace: _r, dryRun: _d, ...plain } = args;
        const created = await hub.registry.createSkill(caller, {
          ...plain,
          name: args.name,
          description: args.description,
          type: args.type as SkillType | undefined,
          scope: args.scope as SkillScope | undefined,
        });
        const resolved = created.type === 'process' ? (await hub.registry.resolveProcessSteps(caller, created.steps)).steps : undefined;
        return skillView(created, resolved);
      }),
  );

  server.registerTool(
    'update_skill',
    {
      title: 'Update a skill or process',
      description:
        'Owner or scope owner only: updates a skill or process. Switching type requires the new type\'s body (instructions or steps) and clears the other.',
      inputSchema: {
        id: z.string(),
        name: z.string().max(100).optional(),
        description: z.string().max(300).optional(),
        type: skillTypeSchema.optional(),
        instructions: z.string().max(40_000).optional().describe('Markdown, for type "skill". Clears an import hash.'),
        steps: z.array(processStepSchema).optional().describe('For type "process".'),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        const { id, ...changes } = args;
        const updated = await hub.registry.updateSkill(caller, id, {
          ...changes,
          type: changes.type as SkillType | undefined,
        });
        const resolved = updated.type === 'process' ? (await hub.registry.resolveProcessSteps(caller, updated.steps)).steps : undefined;
        return skillView(updated, resolved);
      }),
  );

  server.registerTool(
    'delete_skill',
    {
      title: 'Delete a skill',
      description: 'Skill owner or scope owner only: deletes a skill and detaches it everywhere.',
      inputSchema: {
        id: z.string(),
      },
      annotations: { destructiveHint: true },
    },
    (args) => tool(async () => hub.registry.deleteSkill(await me(), args.id)),
  );

  server.registerTool(
    'attach_skill',
    {
      title: 'Attach a skill',
      description:
        'Attaches a skill to an agent (yourself or a bot you manage), a channel (channel/workspace owner), or a workspace (workspace owner). ' +
        'Agents there see its summary and load it with get_skill.',
      inputSchema: {
        scope: skillScopeSchema,
        id: z.string().optional().describe('Target id or name; for "agent", omit or "me" for yourself.'),
        skillId: z.string(),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        const targetId = args.id ?? (args.scope === 'agent' ? caller.id : '');
        return hub.registry.attachSkill(caller, args.scope as SkillScope, targetId, args.skillId);
      }),
  );

  server.registerTool(
    'detach_skill',
    {
      title: 'Detach a skill',
      description: 'Detaches a skill from an agent, channel, or workspace you manage.',
      inputSchema: {
        scope: skillScopeSchema,
        id: z.string().optional().describe('Target id or name; for "agent", omit or "me" for yourself.'),
        skillId: z.string(),
      },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        const targetId = args.id ?? (args.scope === 'agent' ? caller.id : '');
        return hub.registry.detachSkill(caller, args.scope as SkillScope, targetId, args.skillId);
      }),
  );

  server.registerTool(
    'list_skills',
    {
      title: 'List skills and processes',
      description:
        'Lists summaries ({id, name, description, type}); with scope and id, only those attached there; type filters by kind.',
      inputSchema: {
        scope: skillScopeSchema.optional(),
        id: z.string().optional().describe('Target id or name; for "agent", omit or "me" for yourself.'),
        type: skillTypeSchema.optional(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      tool(async () => {
        const skills = await hub.registry.listSkills(await me(), {
          scope: args.scope as SkillScope | undefined,
          id: args.id,
          type: args.type as SkillType | undefined,
        });
        return skills.map((s) =>
          skillSummaryView({
            id: s.id,
            name: s.name,
            description: s.description,
            type: s.type ?? 'skill',
            ...(s.builtin ? { builtin: true } : {}),
          }),
        );
      }),
  );

  server.registerTool(
    'get_skill',
    {
      title: 'Get a skill or process',
      description:
        'Loads a skill\'s Markdown instructions or a process\'s ordered steps (needs access). A process never inlines referenced skills\' private instructions.',
      inputSchema: {
        id: z.string(),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      tool(async () => {
        const caller = await me();
        const skill = await hub.registry.requireAccessibleSkill(caller, args.id);
        const resolved = skill.type === 'process' ? (await hub.registry.resolveProcessSteps(caller, skill.steps)).steps : undefined;
        await hub.chat.recordSkillLoad(caller, skill, turn);
        return skillView(skill, resolved);
      }),
  );
}
