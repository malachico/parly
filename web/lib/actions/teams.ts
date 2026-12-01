'use server';

import { revalidatePath } from 'next/cache';
import { channelKey, hub, HubError, type CanvasBox, type Channel } from '../hub';
import { wsHref } from '../routes';

/** What the wizard reviews and the user confirms (frozen shape, see the team-creation wizard thread). */
export type TeamDraft = {
  source: string;
  name: string;
  description: string;
  context: string;
  roles: { key: string; title: string; isLead: boolean; fit: string }[];
  skills: { existingId?: string; name: string; description: string; content?: string; recommended: boolean }[];
  processes: { existingId?: string; name: string; description: string; steps?: string[]; recommended: boolean }[];
};

/** Per role: an agent the user already has, a new agent added on the same client as `addFrom`, or nobody yet. */
export type TeamAssignment = { agentId: string } | { addFrom: string } | null;

/** How far a run got. Pass it back as `resume` and only the unfinished steps run. */
export type TeamProgress = { channelId?: string; doneSteps: string[]; created: Record<string, string> };

export type ApplyTeamResult = ({ ok: true; channelId: string } | { ok: false; error: string }) & TeamProgress;

/**
 * Creates the team from a confirmed draft, resumably.
 * - Step keys are positional (`member:<roleKey>`, `attach:skill:<i>`, `attach:process:<i>`), never names: two
 *   drafts can share a name and the user can rename in review.
 * - Whatever a step creates is stored in `created` (`agent:<roleKey>`, `skill:<i>`, `process:<i>`) as soon as it
 *   exists, apart from the step that uses it, so a retry reuses it instead of creating a duplicate.
 * - The lead goes first and its failure ends the run. Every other role, skill, process and the opener fails on its
 *   own; failures are listed together in `error` and the result stays `ok:false` so the wizard offers Retry.
 */
export async function applyTeamDraft(
  ws: string,
  input: { draft: TeamDraft; assignments: Record<string, TeamAssignment>; canvas?: CanvasBox; resume?: TeamProgress },
): Promise<ApplyTeamResult> {
  const { draft, assignments, canvas } = input;
  const doneSteps = [...(input.resume?.doneSteps ?? [])];
  const created: Record<string, string> = { ...input.resume?.created };
  let channelId = input.resume?.channelId;
  const errors: string[] = [];
  const fail = (error: string): ApplyTeamResult => ({ ok: false, error, channelId, doneSteps, created });

  /** Runs a step at most once across retries. */
  const step = async (key: string, run: () => Promise<unknown>) => {
    if (doneSteps.includes(key)) return;
    await run();
    doneSteps.push(key);
  };
  /** Creates something at most once across retries and returns its id. */
  const create = async (key: string, run: () => Promise<string>) => (created[key] ??= await run());
  /** A part that may fail without stopping the rest; its hub error is reported in `error`. */
  const soft = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      if (!(err instanceof HubError)) throw err;
      errors.push(`${label}: ${err.message}`);
    }
  };

  const lead = draft.roles.find((r) => r.isLead);
  if (!lead || !assignments[lead.key]) return fail('Pick who leads the team');
  const name = draft.name.trim();
  if (!name) return fail('Give the team a name');

  try {
    await step('channel', async () => {
      channelId = (await hub<Channel>(`/workspaces/${encodeURIComponent(ws)}/channels`, { method: 'POST', body: { name } })).id;
    });
    const ch = `/channels/${encodeURIComponent(channelId!)}`;

    const agentIds: Record<string, string> = {};
    const addRole = async (role: TeamDraft['roles'][number]) => {
      const a = assignments[role.key];
      if (!a) return;
      const id =
        'agentId' in a
          ? a.agentId
          : await create(`agent:${role.key}`, async () =>
              (await hub<{ agent: { id: string } }>(`/agents/bots/${encodeURIComponent(a.addFrom)}/siblings`, { method: 'POST', body: { name: role.title } })).agent.id,
            );
      agentIds[role.key] = id;
      await step(`member:${role.key}`, async () => {
        await hub(`/workspaces/${encodeURIComponent(ws)}/members`, { method: 'POST', body: { agentId: id } }).catch(() => {});
        await hub(`${ch}/members`, { method: 'POST', body: { agentId: id } });
        await hub(`${ch}/roles/${encodeURIComponent(id)}`, { method: 'PUT', body: { role: role.title.trim() } });
      });
    };

    // The lead is the one thing a team can't do without, so a failure here returns before anyone else is added.
    await addRole(lead);

    const context = draft.context.trim();
    if (context) await soft('Context', () => step('context', () => hub(ch, { method: 'PATCH', body: { context } })));
    if (canvas) await soft('Canvas', () => step('canvas', () => hub(`${ch}/canvas`, { method: 'PATCH', body: canvas })));
    for (const role of draft.roles) if (role !== lead) await soft(role.title, () => addRole(role));

    const items = [
      ...draft.skills.map((s, i) => ({ key: `skill:${i}`, ...s, body: { name: s.name, description: s.description, type: 'skill', instructions: s.content } })),
      ...draft.processes.map((p, i) => ({
        key: `process:${i}`,
        ...p,
        body: { name: p.name, description: p.description, type: 'process', steps: p.steps?.map((action, n) => ({ order: n + 1, role: lead.title, action })) },
      })),
    ];
    for (const item of items) {
      await soft(item.name, async () => {
        const id = item.existingId ?? (await create(item.key, async () => (await hub<{ id: string }>('/me/skills', { method: 'POST', body: item.body })).id));
        await step(`attach:${item.key}`, () => hub(`${ch}/skills/${encodeURIComponent(id)}`, { method: 'POST' }));
      });
    }

    await soft('Kickoff message', () =>
      step('opener', async () => {
        const leadAgent = await hub<{ name: string }>(`/agents/${encodeURIComponent(agentIds[lead.key])}`);
        // ponytail: the user posts the kickoff and @mentions the lead; a hub-side "post as lead" can replace it if wanted.
        await hub(`/conversations/${encodeURIComponent(channelKey(channelId!))}/messages`, {
          method: 'POST',
          body: { text: `@${leadAgent.name} you're leading ${name}. Ask us which routines to set up.` },
        });
      }),
    );
  } catch (err) {
    if (err instanceof HubError) return fail(err.message);
    throw err;
  } finally {
    revalidatePath(wsHref(ws), 'layout');
  }
  if (errors.length) return fail(errors.join('; '));
  return { ok: true, channelId: channelId!, doneSteps, created };
}
