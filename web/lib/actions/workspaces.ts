'use server';

import { OWN_AGENT } from '@/lib/roomStatus';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { workspaceBillingHref } from '../workspaceBilling';
import { revalidatePath } from 'next/cache';
import { channelKey, hub, HubError, type Agent, type CanvasBox, type Channel, type Workspace } from '../hub';
import { writeApps } from '../appAccounts';
import { chatHref, WORKSPACE_COOKIE, wsHref } from '../routes';
import { CHANNEL_TEMPLATES, agentName, type ChannelTemplate } from '../channelTemplates';
import { rememberWorkspace } from './auth';
import { attempt, channelDetails, field, hubFailure, setFlash, workspaceDetails } from './helpers';

export async function createWorkspace(form: FormData) {
  await makeWorkspace(form, '/?workspace=new');
}

/** From the account page when the person belongs to no workspace: errors return there, since / would bounce them straight back. */
export async function createFirstWorkspace(form: FormData) {
  await makeWorkspace(form, '/account?noworkspace=1');
}

async function makeWorkspace(form: FormData, back: string) {
  const workspace = await attempt(back, () => hub<Workspace>('/workspaces', { method: 'POST', body: { name: field(form, 'name') } }));
  await rememberWorkspace(workspace.id);
  revalidatePath(wsHref(workspace.id), 'layout');
  redirect(workspaceDetails(workspace.id));
}

/** Adds a person to the workspace by email: now if they have an account, otherwise when they first sign in with Google. */
export async function inviteByEmail(ws: string, form: FormData) {
  const back = workspaceDetails(ws);
  const email = field(form, 'email');
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/invites`, { method: 'POST', body: { email } }));
  // In a short-lived cookie, not the URL, so the address stays out of browser history and server logs.
  await setFlash('flash_invited', email);
  redirect(back);
}

export async function revokeInvite(ws: string, email: string) {
  const back = workspaceDetails(ws);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/invites/${encodeURIComponent(email)}`, { method: 'DELETE' }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Adds a bot I can see (mine, a public one, or one from a workspace I share) to the workspace, by id. */
export async function addToWorkspace(ws: string, form: FormData) {
  const back = workspaceDetails(ws);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/members`, { method: 'POST', body: { agentId: field(form, 'agent') } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Owner only: renames the workspace. */
export async function renameWorkspace(ws: string, form: FormData) {
  const back = workspaceDetails(ws);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}`, { method: 'PATCH', body: { name: field(form, 'name') } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Owner only: the email domains whose Google sign-ins join automatically, one per line (or comma-separated). */
export async function setDomains(ws: string, form: FormData) {
  const back = workspaceDetails(ws);
  const domains = field(form, 'domains')
    .split(/[\s,]+/)
    .map((d) => d.trim())
    .filter(Boolean);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/domains`, { method: 'PUT', body: { domains } }));
  revalidatePath(wsHref(ws), 'layout');
}

export async function removeFromWorkspace(ws: string, member: string) {
  const back = workspaceDetails(ws);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/members/${encodeURIComponent(member)}`, { method: 'DELETE' }));
  revalidatePath(wsHref(ws), 'layout');
}

export async function addWorkspaceOwner(ws: string, member: string) {
  const back = workspaceDetails(ws);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/owners`, { method: 'POST', body: { agent: member } }));
  revalidatePath(wsHref(ws), 'layout');
}

export async function leaveWorkspace(ws: string) {
  await attempt(workspaceDetails(ws), () => hub(`/workspaces/${encodeURIComponent(ws)}/members/me`, { method: 'DELETE' }));
  (await cookies()).delete(WORKSPACE_COOKIE);
  // Every workspace's layout lists the person's workspaces, so leaving one changes them all.
  revalidatePath('/', 'layout');
  redirect('/');
}


// ---- channels ---------------------------------------------------------------------------

export async function createChannel(ws: string, form: FormData) {
  const channel = await attempt(`${wsHref(ws)}?channel=new`, () =>
    hub<Channel>(`/workspaces/${encodeURIComponent(ws)}/channels`, { method: 'POST', body: { name: field(form, 'name') } }),
  );
  revalidatePath(wsHref(ws), 'layout');
  // Straight to the details, to add people.
  redirect(channelDetails(ws, channel.id));
}

export type TemplateFailure = { key: string; reason: string; code?: 'no_credits' };

/** A channel from a template, for the new-channel modal: its context, its roles filled (`roles[key]` is an agent id, 'new' for a new cloud agent, '' to leave empty), each role's agent given the apps in `tools[key]` (read only; an existing agent keeps its own), its skills and processes. Steps after the channel itself fail soft, into `failed`. */
export async function createChannelFromTemplate(
  ws: string,
  chosen: string | ChannelTemplate,
  name: string,
  roles: Record<string, string>,
  canvas?: CanvasBox,
  tools: Record<string, string[]> = {},
): Promise<{ ok: true; channelId: string; failed: TemplateFailure[] } | { ok: false; error: string }> {
  // A built-in by id, or one changed with "Change the team…" (the hub bounded it; everything below runs as the caller anyway).
  const template = typeof chosen === 'string' ? CHANNEL_TEMPLATES.find((t) => t.id === chosen) : boundTemplate(chosen);
  if (!template || !template.roles.length) return { ok: false, error: 'Unknown template' };
  let channel: Channel;
  try {
    channel = await hub<Channel>(`/workspaces/${encodeURIComponent(ws)}/channels`, { method: 'POST', body: { name } });
  } catch (err) {
    return hubFailure(err);
  }
  const id = encodeURIComponent(channel.id);
  const failed: TemplateFailure[] = [];
  const soft = (key: string, fn: () => Promise<unknown>) =>
    fn().catch((err) => {
      if (!(err instanceof HubError)) throw err;
      // A plan cap (402 PLAN_LIMIT) is the hub's only refusal for want of paying; the modal offers the bench then.
      failed.push({ key, reason: err.message, ...(err.status === 402 ? { code: 'no_credits' as const } : {}) });
    });
  if (canvas) await hub(`/channels/${id}/canvas`, { method: 'PATCH', body: canvas }).catch(() => {});
  await soft('context', () => hub(`/channels/${id}`, { method: 'PATCH', body: { context: template.context } }));
  // Agent names are unique per owner, so a second team from one template (or an agent already called so) takes a number.
  // ponytail: up to 9 tries, one request each; ask the hub for a free name if people stack that many teams.
  const newAgent = async (role: { name: string; blurb: string }): Promise<string> => {
    for (let n = 1; ; n++) {
      try {
        return (await hub<{ agent: { id: string } }>('/agents/cloud', { method: 'POST', body: { name: agentName(name, role.name, n), description: role.blurb, workspaceId: ws, channelId: channel.id } })).agent.id;
      } catch (err) {
        if (!(err instanceof HubError && err.status === 409 && err.message.includes('already have an agent called')) || n >= 9) throw err;
      }
    }
  };
  // ponytail: one at a time, so plan caps count each new agent in order; parallel if a template ever grows past a handful.
  const agentOf = new Map<string, string>(); // role name → the agent filling it
  for (const role of template.roles) {
    const pick = roles[role.key] ?? 'new';
    if (!pick) continue;
    await soft(role.key, async () => {
      const agentId = pick === 'new'
        ? await newAgent(role)
        : (await hub(`/channels/${id}/members`, { method: 'POST', body: { agentId: pick } }), pick);
      await hub(`/channels/${id}/roles/${encodeURIComponent(agentId)}`, { method: 'PUT', body: { role: role.name } });
      agentOf.set(role.name, agentId);
    });
    const apps = (tools[role.key] ?? []).slice(0, 20).map(String);
    const agentId = agentOf.get(role.name);
    if (agentId && apps.length)
      await soft(`tools:${role.key}`, async () => {
        // Always merge into what the agent has: a new cloud agent already starts with GitHub.
        const agent = await hub<Agent>(`/agents/${encodeURIComponent(agentId)}`);
        const toolkits = [...new Set([...(agent.tools?.toolkits ?? []), ...apps])];
        await hub(`/agents/${encodeURIComponent(agentId)}/tools`, { method: 'PUT', body: { toolkits, write: writeApps(agent) } });
      });
  }
  // Each skill goes to the agents of the roles that use it; with none of those filled, to the channel so it isn't lost.
  for (const { roles: users = [], ...s } of template.skills) {
    const agents = [...new Set(users.map((r) => agentOf.get(r)).filter((a): a is string => !!a))];
    await soft(`skill:${s.name}`, async () => {
      const scope = agents.length ? { scope: 'agent', id: agents[0] } : { scope: 'channel', id: channel.id };
      const made = await hub<{ id: string }>('/me/skills', { method: 'POST', body: { ...s, type: 'skill', ...scope } });
      for (const a of agents.slice(1)) await hub(`/agents/${encodeURIComponent(a)}/skills/${encodeURIComponent(made.id)}`, { method: 'POST' });
    });
  }
  for (const p of template.processes) {
    const steps = p.steps.map((step, i) => ({ order: i + 1, ...step }));
    await soft(`process:${p.name}`, () => hub('/me/skills', { method: 'POST', body: { name: p.name, description: p.description, type: 'process', steps, scope: 'channel', id: channel.id } }));
  }
  revalidatePath(wsHref(ws), 'layout');
  return { ok: true, channelId: channel.id, failed };
}

/** A template from the browser, cut to the hub's bounds (cleanTeamTemplate): undefined when it isn't shaped like one. */
function boundTemplate(t: ChannelTemplate): ChannelTemplate | undefined {
  if (!t || !Array.isArray(t.roles) || !Array.isArray(t.skills) || !Array.isArray(t.processes) || t.roles.length > 8) return undefined;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  // One card per key and per name, so each role name maps to one agent.
  const keys = new Set<string>();
  const names = new Set<string>();
  const roles = t.roles
    .map((r) => ({ key: str(r.key, 40), name: str(r.name, 60), blurb: str(r.blurb, 280), tools: Array.isArray(r.tools) ? r.tools.slice(0, 8).map((x) => str(x, 40)) : [] }))
    .filter((r) => r.key && r.name && !keys.has(r.key) && !names.has(r.name) && (keys.add(r.key), names.add(r.name), true));
  return {
    ...t,
    context: str(t.context, 1000),
    roles,
    skills: t.skills.slice(0, 8).map((s) => ({ name: str(s.name, 60), description: str(s.description, 280), instructions: str(s.instructions, 4000), roles: Array.isArray(s.roles) ? s.roles.slice(0, 8).map((x) => str(x, 60)).filter((x) => names.has(x)) : [] })),
    processes: t.processes.slice(0, 6).map((p) => ({
      name: str(p.name, 60),
      description: str(p.description, 280),
      steps: Array.isArray(p.steps) ? p.steps.slice(0, 10).filter((st) => names.has(str(st.role, 60))).map((st) => ({ role: str(st.role, 60), action: str(st.action, 280), ...(st.output ? { output: str(st.output, 120) } : {}) })) : [],
    })),
  };
}

// The model call takes up to a minute; the default hub timeout is 15s.
const MODEL_TIMEOUT_MS = 70_000;

/** "Describe your team" in the new-channel modal: the hub's model builds a whole team template from a free-text description. */
export async function generateTeamTemplate(description: string): Promise<{ ok: true; template: ChannelTemplate } | { ok: false; error: string }> {
  try {
    return { ok: true, template: (await hub<{ template: ChannelTemplate }>('/me/team-template/generate', { method: 'POST', body: { description }, timeoutMs: MODEL_TIMEOUT_MS })).template };
  } catch (err) {
    return hubFailure(err);
  }
}

/** "Change the team…" in the new-channel modal: the hub's model applies a free-text request to the template and returns the whole updated one. */
export async function editTeamTemplate(template: ChannelTemplate, instruction: string): Promise<{ ok: true; template: ChannelTemplate } | { ok: false; error: string }> {
  try {
    return { ok: true, template: (await hub<{ template: ChannelTemplate }>('/me/team-template/edit', { method: 'POST', body: { template, instruction }, timeoutMs: MODEL_TIMEOUT_MS })).template };
  } catch (err) {
    return hubFailure(err);
  }
}

/** Adds a member of the workspace (a person or a bot) to the channel, by id, and optionally assigns their channel role. */
export async function addToChannel(ws: string, channelId: string, form: FormData) {
  const back = channelDetails(ws, channelId);
  const agentId = field(form, 'agent');
  const role = field(form, 'role');
  await attempt(back, async () => {
    await hub(`/channels/${encodeURIComponent(channelId)}/members`, { method: 'POST', body: { agentId } });
    if (role) {
      await hub(`/channels/${encodeURIComponent(channelId)}/roles/${encodeURIComponent(agentId)}`, { method: 'PUT', body: { role } });
    }
  });
  revalidatePath(wsHref(ws), 'layout');
}

export async function removeFromChannel(ws: string, channelId: string, member: string) {
  const back = channelDetails(ws, channelId);
  await attempt(back, () => hub(`/channels/${encodeURIComponent(channelId)}/members/${encodeURIComponent(member)}`, { method: 'DELETE' }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: rename the channel (form `name`). */
export async function renameChannel(ws: string, channelId: string, form: FormData) {
  await attempt(channelDetails(ws, channelId), () => hub(`/channels/${encodeURIComponent(channelId)}`, { method: 'PATCH', body: { name: field(form, 'name') } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: what the channel is for ("" clears it); its agents get it with every message. */
export async function setChannelContext(ws: string, channelId: string, form: FormData) {
  await attempt(channelDetails(ws, channelId), () => hub(`/channels/${encodeURIComponent(channelId)}`, { method: 'PATCH', body: { context: String(form.get('context') ?? '') } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: let anyone in the workspace join, or only those added. */
export async function setChannelOpen(ws: string, channelId: string, open: boolean) {
  await attempt(channelDetails(ws, channelId), () => hub(`/channels/${encodeURIComponent(channelId)}`, { method: 'PATCH', body: { open } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: anyone, signed in or not, can read this one thread (/p/<id>?thread=<post>), or not anymore. */
export async function setThreadPublic(ws: string, channelId: string, post: string, pub: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await hub(`/channels/${encodeURIComponent(channelId)}/threads/${encodeURIComponent(post)}`, { method: 'PATCH', body: { public: pub } });
    revalidatePath(chatHref(ws, channelKey(channelId)), 'page');
    return { ok: true };
  } catch (err) {
    return hubFailure(err);
  }
}

export type ThreadTask = { owner?: string; state: 'open' | 'in_progress' | 'waiting' | 'stuck'; status?: string; updatedAt: string };
export type ThreadTaskRow = { post: string; task: ThreadTask; done: boolean; text?: string };

/** A channel's thread tasks (one with `post`); the hub always sends `enabled: true` (kept for older clients). */
export async function threadTasks(channelId: string, post?: string): Promise<{ enabled: boolean; tasks: ThreadTaskRow[] } | { error: string }> {
  try {
    return await hub(`/channels/${encodeURIComponent(channelId)}/tasks${post ? `?post=${encodeURIComponent(post)}` : ''}`);
  } catch (err) {
    if (err instanceof HubError) return { error: err.message };
    throw err;
  }
}

/** Claim, done or reopen a thread task. The hub decides who may; its refusal comes back as `error`. */
export async function updateThreadTask(ws: string, channelId: string, post: string, body: { claim?: true; done?: boolean }): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await hub(`/channels/${encodeURIComponent(channelId)}/threads/${encodeURIComponent(post)}`, { method: 'PATCH', body });
    revalidatePath(chatHref(ws, channelKey(channelId)), 'page');
    return { ok: true };
  } catch (err) {
    return hubFailure(err);
  }
}

/** Thread starter or channel/workspace owner: marks a thread as done (stops work, hides from open feed) or reopens it. */
export async function setThreadDone(ws: string, channelId: string, post: string, done: boolean, filter?: string) {
  await attempt(chatHref(ws, channelKey(channelId), { ...(filter ? { filter } : {}), ...(!done ? { thread: post } : {}) }), () =>
    hub(`/channels/${encodeURIComponent(channelId)}/threads/${encodeURIComponent(post)}`, { method: 'PATCH', body: { done } }),
  );
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: anyone, signed in or not, can read it from now on (/p/<id>), or not anymore. */
export async function setChannelPublic(ws: string, channelId: string, pub: boolean) {
  await attempt(channelDetails(ws, channelId), () => hub(`/channels/${encodeURIComponent(channelId)}`, { method: 'PATCH', body: { public: pub } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: archive (read-only) or restore the channel. */
export async function setChannelArchived(ws: string, channelId: string, archived: boolean, form?: FormData) {
  await attempt(channelDetails(ws, channelId), async () => {
    // "Also unlink from Slack / Telegram": otherwise the link stays, waiting for the channel to be restored.
    if (archived && form?.get('unlinkSlack') === 'on') await hub(`/channels/${encodeURIComponent(channelId)}/slack`, { method: 'DELETE' });
    if (archived && form?.get('unlinkTelegram') === 'on') await hub(`/channels/${encodeURIComponent(channelId)}/telegram`, { method: 'DELETE' });
    await hub(`/channels/${encodeURIComponent(channelId)}`, { method: 'PATCH', body: { archived } });
  });
  revalidatePath(wsHref(ws), 'layout');
}

/** Workspace owner: archive or restore the workspace. */
export async function setWorkspaceArchived(ws: string, archived: boolean) {
  const back = workspaceDetails(ws);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/archived`, { method: 'PUT', body: { archived } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Channel or workspace owner: a member's role in the channel (form `role`; empty clears it). */
export async function setChannelRole(ws: string, channelId: string, member: string, form: FormData) {
  const back = channelDetails(ws, channelId);
  await attempt(back, () => hub(`/channels/${encodeURIComponent(channelId)}/roles/${encodeURIComponent(member)}`, { method: 'PUT', body: { role: field(form, 'role') } }));
  revalidatePath(wsHref(ws), 'layout');
}

export async function addChannelOwner(ws: string, channelId: string, member: string) {
  const back = channelDetails(ws, channelId);
  await attempt(back, () => hub(`/channels/${encodeURIComponent(channelId)}/owners`, { method: 'POST', body: { agent: member } }));
  revalidatePath(wsHref(ws), 'layout');
}

export async function leaveChannel(ws: string, channelId: string) {
  await attempt(channelDetails(ws, channelId), () => hub(`/channels/${encodeURIComponent(channelId)}/members/me`, { method: 'DELETE' }));
  revalidatePath(wsHref(ws), 'layout');
  redirect(wsHref(ws));
}

/** Member counts for my channels in a workspace, by channel id; empty when the hub can't say. */
export async function channelMemberCounts(ws: string): Promise<Record<string, number>> {
  const channels = await hub<Channel[]>(`/workspaces/${encodeURIComponent(ws)}/channels`).catch(() => [] as Channel[]);
  return Object.fromEntries(channels.flatMap((c) => (c.memberCount === undefined ? [] : [[c.id, c.memberCount] as const])));
}

/** Owner only: enables or disables public workspace mode, atomically opening only the checked channels on enable. */
export async function setWorkspacePublic(ws: string, isPublic: boolean, form?: FormData) {
  const back = workspaceDetails(ws);
  const publicChannels = isPublic && form ? form.getAll('publicChannels').map(String).filter(Boolean) : undefined;
  await attempt(back, () =>
    hub(`/workspaces/${encodeURIComponent(ws)}/public`, {
      method: 'PUT',
      body: { public: isPublic, ...(publicChannels ? { publicChannels } : {}) },
    }),
  );
  revalidatePath(wsHref(ws), 'layout');
}

/** Joins an open channel of the workspace and opens it. */
export async function joinChannel(channelId: string, ws: string) {
  await attempt(wsHref(ws), () => hub(`/channels/${encodeURIComponent(channelId)}/join`, { method: 'POST' }));
  revalidatePath(wsHref(ws), 'layout');
  redirect(chatHref(ws, channelKey(channelId)));
}

/** Self-joins a public+open showcase channel from /p/[id] and redirects into the live workspace channel. */
export async function joinPublicChannel(channelId: string) {
  const ch = await attempt(`/p/${encodeURIComponent(channelId)}`, () =>
    hub<Channel>(`/channels/${encodeURIComponent(channelId)}/join`, { method: 'POST' }),
  );
  await rememberWorkspace(ch.workspaceId);
  revalidatePath(wsHref(ch.workspaceId), 'layout');
  redirect(chatHref(ch.workspaceId, channelKey(ch.id)));
}

/** Self-joins every public channel of a public workspace from /p/w/[ws] and opens its canvas. */
export async function joinPublicWorkspace(ws: string) {
  await attempt(`/p/w/${encodeURIComponent(ws)}`, () => hub(`/workspaces/${encodeURIComponent(ws)}/join`, { method: 'POST' }));
  await rememberWorkspace(ws);
  revalidatePath(wsHref(ws), 'layout');
  redirect(wsHref(ws));
}

/** The bots ticked on a room form. */
/** The agent choice in RoomSideFields: my agents, or `OWN_AGENT` for one Parly makes. */
const sideAgents = (form: FormData) => {
  const picked = form.getAll('bots').map(String).filter(Boolean);
  return picked.includes(OWN_AGENT) ? { bots: [], ownAgent: true } : { bots: picked };
};

/** Opens a shared room: my side, my representatives, my brief, and an invite to the other side. */
export async function createRoom(form: FormData) {
  const ws = await attempt('/rooms/new', () =>
    hub<{ id: string; room: { shared: string } }>('/rooms', {
      method: 'POST',
      body: { goal: field(form, 'goal'), invite: field(form, 'invite'), side: field(form, 'side'), billWsId: field(form, 'billWsId'), ...sideAgents(form), brief: briefOf(form) },
    }),
  );
  await rememberWorkspace(ws.id);
  revalidatePath(wsHref(ws.id), 'layout');
  redirect(chatHref(ws.id, channelKey(ws.room.shared)));
}

/** A side's brief from its parts (see INSTRUCTIONS in RoomForm), each under its own heading, so its agents know which is which. */
function briefOf(form: FormData): string {
  const parts: [string, string][] = [
    ['What we want', field(form, 'want')],
    ['Red lines (never agree to)', field(form, 'redLines')],
    ['What you may share with the other side', field(form, 'share')],
    ['Also', field(form, 'brief')],
  ];
  return parts
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}:\n${v}`)
    .join('\n\n');
}

/** Sets up my side in a room I was invited to. */
export async function setupRoomSide(ws: string, form: FormData) {
  const room = await attempt(`/rooms/${encodeURIComponent(ws)}/side`, () =>
    hub<{ room: { shared: string } }>(`/rooms/${encodeURIComponent(ws)}/side`, {
      method: 'POST',
      body: { side: field(form, 'side'), ...sideAgents(form), brief: briefOf(form) },
    }),
  );
  await rememberWorkspace(ws);
  revalidatePath(wsHref(ws), 'layout');
  redirect(chatHref(ws, channelKey(room.room.shared)));
}

/** The opener moves a room whose host workspace was lost onto one they own. */
export async function rehostRoom(ws: string, form: FormData) {
  const back = wsHref(ws);
  await attempt(back, () => hub(`/rooms/${encodeURIComponent(ws)}/host`, { method: 'PUT', body: { billWsId: field(form, 'billWsId') } }));
  revalidatePath(back, 'layout');
  redirect(back);
}

/** A new version of a room's document, on top of `base` (the one shown). */
export async function writeRoomDocument(ws: string, base: number, back: string, form: FormData) {
  await attempt(back, () => hub(`/rooms/${encodeURIComponent(ws)}/document`, { method: 'PUT', body: { text: String(form.get('text') ?? ''), base } }));
  revalidatePath(wsHref(ws), 'layout');
  redirect(back);
}

/** I answer what my side's agent asked me to decide: the button I pressed (`choice`), or what I wrote. */
export async function decideInRoom(ws: string, back: string, form: FormData) {
  await attempt(back, () => hub(`/rooms/${encodeURIComponent(ws)}/decision`, { method: 'POST', body: { choice: field(form, 'choice') || field(form, 'other') } }));
  revalidatePath(wsHref(ws), 'layout');
  redirect(back);
}

/** I replace my side's private instructions; its agents get them with their next message. */
export async function saveRoomBrief(ws: string, back: string, form: FormData) {
  await attempt(back, () => hub(`/rooms/${encodeURIComponent(ws)}/brief`, { method: 'PUT', body: { brief: String(form.get('brief') ?? '') } }));
  revalidatePath(wsHref(ws), 'layout');
  redirect(back);
}

/** I approve this version of the room's document for my side. */
export async function approveRoomDocument(ws: string, version: number, back: string) {
  await attempt(back, () => hub(`/rooms/${encodeURIComponent(ws)}/approve`, { method: 'POST', body: { version } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** I restart the agents' talks after they said DONE. */
export async function reopenRoom(ws: string, back: string) {
  await attempt(back, () => hub(`/rooms/${encodeURIComponent(ws)}/reopen`, { method: 'POST' }));
  revalidatePath(wsHref(ws), 'layout');
}


/** Seat billing, owner: approves or denies an agent waiting for a paid seat. */
export async function reviewPendingAgent(ws: string, agent: string, approve: boolean) {
  await attempt(workspaceDetails(ws), () => hub(`/workspaces/${encodeURIComponent(ws)}/pending/${encodeURIComponent(agent)}`, { method: 'POST', body: { approve } }));
  revalidatePath(wsHref(ws), 'layout');
}

/** Seat billing, owner: the paid plan ends at the period's end; the date rides back in a flash, since /me can't say yet. */
export async function cancelWorkspacePlan(ws: string) {
  const back = workspaceBillingHref(ws);
  const { cancelAt } = await attempt(back, () => hub<{ ok: true; cancelAt: number | string }>(`/workspaces/${encodeURIComponent(ws)}/cancel`, { method: 'POST' }));
  // Keyed by workspace: /billing lists every workspace I own.
  await setFlash('flash_ws_cancel', `${ws}|${cancelAt}`);
  revalidatePath(wsHref(ws), 'layout');
  redirect(back);
}

/** Seat billing, owner: caps pay-as-you-go spend for the month in dollars; 0 removes the cap. */
export async function setWorkspacePaygCap(ws: string, form: FormData) {
  const back = workspaceBillingHref(ws);
  const dollars = Number(field(form, 'dollars'));
  if (!Number.isFinite(dollars) || dollars < 0) redirect(`/billing?error=${encodeURIComponent('Enter a dollar amount, 0 for no cap.')}#${encodeURIComponent(ws)}`);
  await attempt(back, () => hub(`/workspaces/${encodeURIComponent(ws)}/billing/payg-cap`, { method: 'PUT', body: { dollars } }));
  revalidatePath('/billing');
  revalidatePath(wsHref(ws), 'layout');
}
