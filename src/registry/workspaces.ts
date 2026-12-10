import { randomUUID } from 'node:crypto';
import { HubError, PlanLimitError } from '../lib/errors.js';
import { BILLING, limitsOf, trialEndsAt, trialState, TRIAL_DAYS, TRIAL_REMINDER_DAYS, type Plan } from '../lib/plans.js';
import { isOwner, isSuperAdmin } from '../lib/admin.js';
import { cleanGroupName, cleanName } from './fields.js';
import { domainOf, normalizeDomain } from '../lib/domains.js';
import { DEFAULT_WORKSPACE_SKILL_IDS, withDefaultWorkspaceSkills } from './defaultSkills.js';
import {
  isOpenChannel,
  isPublicWorkspace,
  type AgentRecord,
  type ChannelRecord,
  type InviteRecord,
  type RoomInfo,
  type WorkspaceRecord,
} from './types.js';
import { FieldValue, type Transaction } from '../db/types.js';
import { periodOf } from '../billing/store.js';
import { isShowcaseGuest, MAX_NAME, normalizeEmail, type Registry } from './registry.js';
import { MAX_ROLE } from './channels.js';

const MAX_DOMAINS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 30 * DAY_MS;
/** COLLAB_GATE: pending invites expire sooner, so stale ones don't hold a Free seat for long. */
const GATED_INVITE_TTL_MS = 14 * DAY_MS;
/** COLLAB_GATE: seats in a free workspace, and the anti-runaway cap of a paid one. */
export const FREE_MEMBERS = 5;
export const PAID_MEMBERS = 500;

/** "Ada's workspace": the default name of a workspace created for a person with no active workspaces. */
export function homeWorkspaceName(personName: string): string {
  return `${personName}'s workspace`.slice(0, 100);
}

/** A workspace by id, for server-side checks (rooms); callers check membership themselves. */
export async function workspaceById(registry: Registry, id: string): Promise<WorkspaceRecord | undefined> {
  return registry.workspaceDoc(id);
}

/** The rooms an app opened over /v1, newest first. */
export async function appRooms(registry: Registry, appId: string): Promise<WorkspaceRecord[]> {
  // ponytail: the newest 100 (Mongo index: room.appId + createdAt); add a cursor when an app needs more.
  return registry.workspaceStore.listAppRooms(appId, 100);
}

/** Records a room on a workspace, or adds a side to it, atomically. */
export async function updateRoom(registry: Registry, workspaceId: string, change: (room: RoomInfo | undefined) => RoomInfo): Promise<RoomInfo> {
  const room = await registry.workspaceStore.updateRoom(workspaceId, change);
  if (!room) throw new HubError('not_found', 'No such workspace');
  return room;
}

/** A member's side shown in a room's channel, set by the room itself (the member needn't own the channel). */
export async function setRoomRole(registry: Registry, channelId: string, memberId: string, role: string): Promise<void> {
  await registry.workspaceStore.setRoomRole(channelId, memberId, cleanName(role).slice(0, MAX_ROLE));
}

/**
 * Creates a workspace owned by (and including) `owner`, a person.
 */
export async function createWorkspace(registry: Registry, owner: AgentRecord, name: string, opts: { unchecked?: boolean } = {}): Promise<WorkspaceRecord> {
  if (owner.kind !== 'human') throw new HubError('forbidden', 'Only people make workspaces; a bot is added to one by a member');
  const workspace: WorkspaceRecord = {
    id: randomUUID(),
    name: cleanGroupName(name, 'Workspace'),
    ownerId: owner.id,
    createdAt: new Date().toISOString(),
    attachedSkills: [...DEFAULT_WORKSPACE_SKILL_IDS],
  };
  await withWorkspaceRoom(registry, opts.unchecked ? undefined : owner, workspace.id, (tx) => registry.workspaceStore.createWorkspaceForOwner(workspace, owner.id, tx));
  owner.workspaces = [...new Set([...(owner.workspaces ?? []), workspace.id])];
  return workspace;
}

type Usage = { count: number; max: number | null; plan: Plan };

/** A workspace owner's (or co-owner's) membership: in a public workspace only they and bots take a seat. */
export function takesSeat(ws: WorkspaceRecord, agent: AgentRecord): boolean {
  if (agent.kind === 'human' && isPublicWorkspace(ws)) return ws.ownerId === agent.id || (ws.ownerIds ?? []).includes(agent.id);
  return !agent.archived;
}

/** No limits shown or applied: a hub without plans, or a super-admin. */
function exempt(registry: Registry, who?: AgentRecord): boolean {
  return !registry.plans || (!!who && isSuperAdmin(who));
}

/** Seat-taking members of `ws` and its seat count; read in `tx` when given (locking agents and invites). */
async function seats(registry: Registry, ws: WorkspaceRecord, tx?: Transaction): Promise<Usage & { members: AgentRecord[] }> {
  const limits = registry.collabGate && !ws.room ? await gatedLimits(registry, ws.id, tx) : limitsOf(await registry.agentStore.billingOf(ws.ownerId, ws.id), 0);
  const members = (await registry.workspaceStore.listWorkspaceMembers(ws.id, tx)).filter((a) => takesSeat(ws, a));
  const invites = isPublicWorkspace(ws) ? 0 : (await registry.workspaceStore.listInvitesOfWorkspace(ws.id, Date.now(), tx)).length;
  return { count: members.length + invites, max: limits.maxParticipants, plan: limits.plan, members };
}

/** Whether workspace `wsId` itself pays (its `billing` doc, PR2), read in `tx` when given. */
export async function isPaidWorkspace(registry: Registry, wsId: string, tx?: Transaction): Promise<boolean> {
  const ref = registry.db.collection(BILLING).doc(wsId);
  const rec = (await (tx ? tx.get(ref) : ref.get())).data() as { kind?: string; plan?: string } | undefined;
  return rec?.kind === 'workspace' && rec.plan === 'paid';
}

/** COLLAB_GATE: a workspace's member cap comes from the workspace's own plan, not its owner's (rooms keep the old one). */
async function gatedLimits(registry: Registry, wsId: string, tx?: Transaction): Promise<{ maxParticipants: number; plan: Plan }> {
  // ponytail: a paid workspace reports plan 'team' (the closest Plan); PR5 renames plans for workspace billing.
  return (await isPaidWorkspace(registry, wsId, tx)) ? { maxParticipants: PAID_MEMBERS, plan: 'team' } : { maxParticipants: FREE_MEMBERS, plan: 'free' };
}

/**
 * Where `person` stands on working with other people (COLLAB_GATE): 'paid' (Pro, or a Team seat, which includes a
 * workspace `workspaceId` whose company pays, see billingOf), or on Free: 'eligible' (their one 14-day trial is unused and
 * starts the first time they actually collaborate), 'trial' (running) or 'ended'. Always 'paid' with the gate off, on a
 * hub without plans, and for a super admin.
 */
export async function collabStanding(registry: Registry, person: AgentRecord, workspaceId?: string): Promise<'paid' | 'trial' | 'eligible' | 'ended'> {
  if (!registry.collabGate || exempt(registry, person)) return 'paid';
  const rec = await registry.agentStore.billingOf(person.id, workspaceId, person);
  if (limitsOf(rec, 0).plan !== 'free') return 'paid';
  const trial = trialState(rec);
  return trial === 'unused' ? 'eligible' : trial === 'active' ? 'trial' : 'ended';
}

/** Whether `person` may work with other people (COLLAB_GATE): anyone but a Free person whose trial has ended. */
export async function canCollaborate(registry: Registry, person: AgentRecord, workspaceId?: string): Promise<boolean> {
  return (await collabStanding(registry, person, workspaceId)) !== 'ended';
}

/**
 * Someone other than `ws`'s owner and their own agents: another person, or another person's agent. Public (gallery) agents
 * anyone may add aren't: using one isn't working with its owner. An invite is always for a person.
 */
function isCollaborator(ws: WorkspaceRecord, adding: AgentRecord | 'invite'): boolean {
  if (adding === 'invite') return true;
  if (adding.kind === 'human') return adding.id !== ws.ownerId;
  return !!adding.ownerId && adding.ownerId !== ws.ownerId && !adding.public;
}

/** The person behind `agent`: itself, or a bot's owner. */
export async function personOf(registry: Registry, agent: AgentRecord): Promise<AgentRecord | undefined> {
  if (agent.kind === 'human' || !agent.ownerId) return agent.kind === 'human' ? agent : undefined;
  return registry.get(agent.ownerId);
}

/**
 * COLLAB_GATE: adding another person (or their agent) to `ws` makes it shared, and everyone sharing it needs Pro, a Team
 * seat or their trial: the owner, whoever adds, and whoever joins (a bot's owner; an invitee is checked when they accept,
 * with the inviter as `actor`). Each is judged by their own standing, so a super admin adding a Free person whose trial
 * ended is still refused. If anyone's trial has ended it throws before anything starts, so nobody's trial is spent on an
 * add that didn't happen. Returns the people whose trial this add would start (the caller starts them once it commits).
 * People already in stay; rooms and public workspaces (guests) are left alone.
 */
async function assertCanCollaborate(registry: Registry, ws: WorkspaceRecord, adding: AgentRecord | 'invite', actor?: AgentRecord): Promise<string[]> {
  if (!registry.collabGate || !registry.plans || ws.room || isPublicWorkspace(ws) || !isCollaborator(ws, adding)) return [];
  const actorPerson = actor && (await personOf(registry, actor));
  const owner = await registry.get(ws.ownerId);
  const joiner = adding === 'invite' ? undefined : await personOf(registry, adding);
  const starting: string[] = [];
  for (const person of [actorPerson, owner, joiner]) {
    if (!person) continue;
    const standing = await collabStanding(registry, person, ws.id);
    if (standing === 'eligible') starting.push(person.id);
    if (standing !== 'ended') continue;
    const byActor = !!actorPerson && person.id === actorPerson.id;
    // A Free member adding their own agent to someone else's shared workspace gets told why that counts as collaborating.
    const ownAgent = byActor && typeof adding === 'object' && adding.kind !== 'human' && adding.ownerId === person.id;
    const error = new PlanLimitError('collaborators', 0, 0, 'free', byActor, ownAgent ? 'own_agent' : undefined);
    error.personId = person.id;
    throw error;
  }
  return [...new Set(starting)];
}

/**
 * Whether `person` may join `ws` now (COLLAB_GATE), invited by `inviter` if given: none of them (nor the owner) has used
 * up their trial. Throws nothing and starts nothing; on true, `trials` lists whose trial joining would start.
 */
export async function joinCheck(registry: Registry, ws: WorkspaceRecord, person: AgentRecord, inviter?: AgentRecord): Promise<{ ok: true; trials: string[] } | { ok: false; error: PlanLimitError }> {
  try {
    return { ok: true, trials: await assertCanCollaborate(registry, ws, person, inviter) };
  } catch (e) {
    if (e instanceof PlanLimitError) return { ok: false, error: e };
    throw e;
  }
}

/**
 * COLLAB_GATE for a post by `sender` in `ws`: in a workspace shared by two or more people (public agents and rooms
 * aside), a sender whose trial has ended is refused ('shared_post'; history stays readable), and everyone here who hasn't used
 * theirs starts it. Returns the people here whose trial has ended: their agents aren't woken. Empty when not shared.
 */
export async function sharedPostCheck(registry: Registry, ws: WorkspaceRecord | undefined, sender: AgentRecord): Promise<Set<string>> {
  const ended = new Set<string>();
  if (!registry.collabGate || !registry.plans || !ws || ws.room || isPublicWorkspace(ws)) return ended;
  const members = (await registry.workspaceStore.listWorkspaceMembers(ws.id)).filter((a) => !a.archived);
  const people = new Set(members.map((a) => (a.kind === 'human' ? a.id : a.public ? undefined : a.ownerId)).filter((id): id is string => !!id));
  if (people.size < 2) return ended;
  const senderPerson = await personOf(registry, sender);
  const starting: string[] = [];
  // Each person in parallel: the wait stays a few round trips however many people share the workspace.
  const standings = await Promise.all(
    [...people].map(async (id) => {
      const person = id === senderPerson?.id ? senderPerson : await registry.get(id);
      return [id, person && (await collabStanding(registry, person, ws.id))] as const;
    }),
  );
  for (const [id, standing] of standings) {
    if (standing === 'ended') ended.add(id);
    else if (standing === 'eligible') starting.push(id);
  }
  if (senderPerson && ended.has(senderPerson.id)) {
    const error = new PlanLimitError('collaborators', 0, 0, 'free', true, 'shared_post');
    error.personId = senderPerson.id;
    throw error;
  }
  // Everyone here who hasn't started theirs is now working with others, so it starts for all of them, not just the
  // sender. This also covers a join whose trial write failed after the membership was written.
  if (starting.length) await registry.agentStore.startTrials(starting);
  return ended;
}

/** Whether `person` may join `ws` now (COLLAB_GATE): they and its owner can both collaborate, or it isn't shared by them joining. */
export async function canJoin(registry: Registry, ws: WorkspaceRecord, person: AgentRecord): Promise<boolean> {
  return (await joinCheck(registry, ws, person)).ok;
}

/** Seats taken in `ws` against its owner's plan: members (archived bots and public-workspace guests aside) plus live invites. max is null on a hub without plans, or for a super-admin `viewer`. */
export async function workspaceUsage(registry: Registry, ws: WorkspaceRecord, viewer?: AgentRecord): Promise<Usage> {
  const { count, max, plan } = await seats(registry, ws);
  return { count, max: exempt(registry, viewer) ? null : max, plan };
}

/**
 * Refuses adding `adding` (an agent, an invite, or 'seat': one more seat regardless, e.g. a bot about to be made or a guest made co-owner) to a full workspace,
 * or (COLLAB_GATE) to one it would share with someone whose trial has ended. Adding another person or their agent
 * starts the trial of each Free person sharing it who hasn't used theirs.
 * Over-cap workspaces keep everyone; they just can't grow. In `tx` it re-reads `ws` and its seats there, so a concurrent add conflicts and retries against the new count.
 */
export async function assertParticipantRoom(registry: Registry, ws: WorkspaceRecord, adding: AgentRecord | 'invite' | 'seat', actor?: AgentRecord, tx?: Transaction): Promise<void> {
  if (!registry.plans) return;
  if (exempt(registry, actor) && !registry.collabGate) return;
  if (tx) ws = (await registry.workspaceStore.workspaceIn(tx, ws.id)) ?? ws;
  if (adding === 'invite' ? isPublicWorkspace(ws) : adding !== 'seat' && !takesSeat(ws, adding)) return;
  const { count, max, plan, members } = await seats(registry, ws, tx);
  if (typeof adding === 'object' && members.some((m) => m.id === adding.id)) return;
  const trials = adding !== 'seat' ? await assertCanCollaborate(registry, ws, adding, actor) : [];
  if (!exempt(registry, actor)) {
    const who = actor ?? (typeof adding === 'object' ? adding : undefined);
    const byOwner = !who || who.id === ws.ownerId || who.ownerId === ws.ownerId;
    if (max !== null && count >= max) throw new PlanLimitError('participants', count, max, plan, byOwner);
  }
  // Someone actually joining starts the trial for every Free person sharing it (an invite starts nothing until accepted).
  // In `tx`, so it commits with the add; without one the add isn't atomic anyway and this runs first.
  if (adding !== 'invite' && trials.length) await registry.agentStore.startTrials(trials, tx);
}

/**
 * Checks room for `adding` in each of `workspaces` and runs `write` in one Mongo transaction. The check reads lock the
 * agents/invites/workspaces collections, so two adds racing for the last seat (on any instance) write-conflict: one
 * commits, the other retries, sees the new count and gets PLAN_LIMIT. Exempt callers just write (unless COLLAB_GATE:
 * who joins is checked whoever adds them).
 */
export async function addWithRoom(
  registry: Registry,
  workspaces: WorkspaceRecord[],
  adding: AgentRecord | 'invite' | 'seat',
  actor: AgentRecord | undefined,
  write: (tx?: Transaction) => Promise<void>,
): Promise<void> {
  if (!registry.plans || (exempt(registry, actor) && !registry.collabGate)) return write();
  await registry.db.runTransaction(async (tx) => {
    for (const ws of workspaces) await assertParticipantRoom(registry, ws, adding, actor, tx);
    await write(tx);
  });
}

/**
 * Active (not archived, not room) workspaces counted against `owner`'s plan: the ones they own. Joined ones never count,
 * on any plan. max is null on a hub without plans, or for a super-admin `viewer`.
 */
export async function ownedWorkspaceUsage(registry: Registry, owner: AgentRecord, viewer?: AgentRecord, tx?: Transaction): Promise<Usage> {
  const limits = limitsOf(await registry.agentStore.billingOf(owner.id), 0);
  const owned = (await registry.workspaceStore.getWorkspaces(owner.workspaces ?? [], tx)).filter((w) => !w.archived && !w.room && w.ownerId === owner.id);
  // COLLAB_GATE: the cap is free slots (freeSlotsHeld), not active owned workspaces, so max stays null here.
  // ponytail: the account page doesn't show slots yet; return freeSlotsHeld here when it should.
  return { count: owned.length, max: exempt(registry, viewer) || registry.collabGate ? null : limits.maxWorkspaces, plan: limits.plan };
}

/** COLLAB_GATE: the most active workspaces one person may own, on any plan. Abuse protection, not pricing: never shown as a plan limit. */
export const MAX_OWNED_WORKSPACES = 100;

/**
 * Runs `write` (one more active workspace for `owner`) after checking their workspace cap, in one transaction that
 * re-reads `owner` and their workspaces, so concurrent creates/restores conflict and the loser retries against the new count.
 * No `owner` (an unchecked create), a hub without plans or a super-admin owner just writes.
 */
async function withWorkspaceRoom(registry: Registry, owner: AgentRecord | undefined, wsId: string, write: (tx?: Transaction) => Promise<void>): Promise<void> {
  if (!owner || exempt(registry, owner)) return write();
  await registry.db.runTransaction(async (tx) => {
    const fresh = (await registry.workspaceStore.agentIn(tx, owner.id)) ?? owner;
    const { count, max, plan } = await ownedWorkspaceUsage(registry, fresh, undefined, tx);
    if (registry.collabGate) {
      // COLLAB_GATE: no plan cap on owning, only a fair-use one like MAX_LIVE_BOTS (an admin's higher maxWorkspaces wins).
      const cap = Math.max(MAX_OWNED_WORKSPACES, (await registry.agentStore.billingOf(owner.id))?.maxWorkspaces ?? 0);
      if (count >= cap) throw new HubError('conflict', `You own ${count} workspaces, the most one person can have. Archive one you don't use, or ask us for more.`);
      if (!(await isPaidWorkspace(registry, wsId, tx))) {
        const held = await freeSlotsHeld(registry, fresh, tx);
        if (!held.has(wsId) && held.size >= FREE_SLOTS) throw new PlanLimitError('workspaces', held.size, FREE_SLOTS, 'free');
        await write(tx);
        await holdSlot(registry, owner.id, wsId, tx);
        return;
      }
    } else if (max !== null && count >= max) throw new PlanLimitError('workspaces', count, max, plan);
    await write(tx);
  });
}

/** COLLAB_GATE: free workspaces one person may own a month (spec §7): the ones made, taken in or archived this month, plus the active ones. */
export const FREE_SLOTS = 2;
const slotDoc = (registry: Registry, personId: string) => registry.db.collection('ownedSlots').doc(`${personId}|${periodOf()}`);

async function freeSlotsHeld(registry: Registry, owner: AgentRecord, tx: Transaction): Promise<Set<string>> {
  const held = new Set<string>(((await tx.get(slotDoc(registry, owner.id))).data() as { wsIds?: string[] } | undefined)?.wsIds ?? []);
  const owned = (await registry.workspaceStore.getWorkspaces(owner.workspaces ?? [], tx)).filter((w) => !w.archived && !w.room && w.ownerId === owner.id);
  for (const w of owned) if (!(await isPaidWorkspace(registry, w.id, tx))) held.add(w.id);
  return held;
}

/** Marks `wsId` as one of `personId`'s free slots for this month. Never removed mid-month, so archive, delete, transfer or upgrade frees nothing. */
async function holdSlot(registry: Registry, personId: string, wsId: string, tx?: Transaction): Promise<void> {
  const data = { wsIds: FieldValue.arrayUnion(wsId) };
  if (tx) tx.set(slotDoc(registry, personId), data, { merge: true });
  else await slotDoc(registry, personId).set(data, { merge: true });
}

/** The workspaces `agent` belongs to. */
export async function workspacesOf(registry: Registry, agent: AgentRecord): Promise<WorkspaceRecord[]> {
  const ids = agent.workspaces ?? [];
  if (ids.length === 0) return [];
  const workspaces = await registry.workspaceStore.getWorkspaces(ids);
  return workspaces.map((s) => withDefaultWorkspaceSkills(s)!);
}

/** A workspace `agent` belongs to, by id or (case-insensitive) name. */
export async function resolveMemberWorkspace(registry: Registry, agent: AgentRecord, idOrName: string): Promise<WorkspaceRecord> {
  const workspace = (await registry.workspacesOf(agent)).find((w) => w.id === idOrName || w.name.toLowerCase() === idOrName.toLowerCase());
  if (!workspace) throw new HubError('not_found', `You are not a member of a workspace "${idOrName}"`);
  return workspace;
}

export async function requireWorkspaceMembership(registry: Registry, agent: AgentRecord, workspaceId: string): Promise<WorkspaceRecord> {
  const workspace = await registry.workspaceDoc(workspaceId);
  if (!workspace || !(agent.workspaces ?? []).includes(workspaceId)) throw new HubError('not_found', 'You are not a member of that workspace');
  return workspace;
}

export async function requireWorkspaceOwner(registry: Registry, agent: AgentRecord, workspaceId: string): Promise<WorkspaceRecord> {
  if (isSuperAdmin(agent)) {
    const workspace = await registry.workspaceDoc(workspaceId);
    if (!workspace) throw new HubError('not_found', 'No such workspace');
    return workspace;
  }
  const workspace = await registry.requireWorkspaceMembership(agent, workspaceId);
  if (!isOwner(workspace, agent)) throw new HubError('forbidden', 'Only a workspace owner can do that');
  return workspace;
}

/** How many agents are in each workspace (archived bots included), one count query per workspace. */
export async function workspaceMemberCounts(registry: Registry, workspaceIds: string[]): Promise<Map<string, number>> {
  return registry.countMembers('workspaces', workspaceIds);
}

/**
 * Any member adds a person to a workspace by email: a Google-signed-in human with that email
 * joins now; otherwise a pending invite waits (30 days) for their first Google sign-in. The
 * response doesn't say which happened. (Members can still infer it: a registered person appears
 * in the member list at once instead of in pending invites. That's inherent in auto-join.)
 */
export async function inviteToWorkspace(registry: Registry, inviter: AgentRecord, workspaceIdOrName: string, rawEmail: string): Promise<WorkspaceRecord> {
  const workspace = await registry.resolveMemberWorkspace(inviter, workspaceIdOrName);
  if (isShowcaseGuest(workspace, inviter)) {
    throw new HubError('forbidden', 'Only a workspace owner can invite people to a public showcase workspace');
  }
  const email = normalizeEmail(rawEmail);
  registry.inviteLimiter?.hit(inviter.id);
  const existing = await registry.workspaceStore.findAgentByEmail(email);
  const joinsNow = !!existing?.googleSub;
  const alreadyIn = joinsNow
    ? (existing!.workspaces ?? []).includes(workspace.id)
    : (await registry.workspaceStore.listInvitesOfWorkspace(workspace.id, Date.now())).some((i) => i.email === email);
  const invite: InviteRecord = {
    workspaceId: workspace.id,
    email,
    invitedBy: inviter.id,
    invitedByName: inviter.name,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + (registry.collabGate ? GATED_INVITE_TTL_MS : INVITE_TTL_MS)),
  };
  const unban = !!existing && joinsNow && (workspace.bannedAgents ?? []).includes(existing.id);
  const write = (tx?: Transaction) =>
    existing && joinsNow ? registry.workspaceStore.addAgentToWorkspace(existing.id, workspace.id, unban, tx) : registry.workspaceStore.saveInvite(invite, tx);
  if (alreadyIn) await write();
  else await addWithRoom(registry, [workspace], joinsNow ? existing! : 'invite', inviter, write);
  if (unban) workspace.bannedAgents = (workspace.bannedAgents ?? []).filter((id) => id !== existing!.id);
  // Fire and forget: a mail failure shouldn't fail the invite.
  const room = workspace.room && { goal: workspace.room.goal, workspaceId: workspace.id, ...(workspace.room.sides.find((s) => s.id === inviter.id) ? { fromSide: workspace.room.sides.find((s) => s.id === inviter.id)!.name } : {}) };
  registry.mailInvite?.({ email, workspaceName: workspace.name, invitedByName: inviter.name, ...(room ? { room } : {}) }).catch((err) => console.error('invite email failed', err));
  return workspace;
}

/**
 * Any member adds a bot they can see (one they own, a public one, or one in a workspace they
 * share) to a workspace, by id. People are invited by email instead, so nobody is pulled into a
 * workspace without signing in.
 */
export async function addToWorkspace(registry: Registry, adder: AgentRecord, workspaceIdOrName: string, agentId: string): Promise<{ workspace: WorkspaceRecord; agent: AgentRecord; pending?: boolean }> {
  const workspace = await registry.resolveMemberWorkspace(adder, workspaceIdOrName);
  if (isShowcaseGuest(workspace, adder)) {
    throw new HubError('forbidden', 'Only a workspace owner can add bots to a public showcase workspace');
  }
  const agent = await registry.requireVisible(agentId, adder);
  if (agent.kind === 'human') throw new HubError('invalid', `${agent.name} is a person: invite people to a workspace by email`);
  if (agent.archived) throw new HubError('invalid', 'Restore an archived bot before adding it');
  registry.inviteLimiter?.hit(adder.id);
  const unban = (workspace.bannedAgents ?? []).includes(agent.id);
  const write = (tx?: Transaction) => registry.workspaceStore.addAgentToWorkspace(agent.id, workspace.id, unban, tx);
  if ((agent.workspaces ?? []).includes(workspace.id)) await write();
  else if (!(await keepInsideAgent(registry, agent, adder, [workspace])).length) return { workspace, agent, pending: true };
  else await addWithRoom(registry, [workspace], agent, adder, write);
  if (unban) {
    workspace.bannedAgents = (workspace.bannedAgents ?? []).filter((id) => id !== agent.id);
  }
  agent.workspaces = [...new Set([...(agent.workspaces ?? []), workspace.id])];
  return { workspace, agent };
}

/** COLLAB_GATE (spec §8): a bot whose owner isn't a seat-holding person in `ws` (a public guest doesn't count). */
async function isOutsideAgent(registry: Registry, ws: WorkspaceRecord, bot: AgentRecord): Promise<boolean> {
  const owner = bot.ownerId ? await registry.get(bot.ownerId) : undefined;
  return !owner || owner.kind !== 'human' || !(owner.workspaces ?? []).includes(ws.id) || !takesSeat(ws, owner);
}

/** Puts `bot` in `ws`'s pendingAgents and emails its owners (best effort). No-op when it's already pending. */
async function requestApproval(registry: Registry, ws: WorkspaceRecord, bot: AgentRecord, by: AgentRecord): Promise<void> {
  if (ws.pendingAgents?.[bot.id]) return;
  const entry = { requestedBy: by.id, at: new Date().toISOString() };
  await registry.workspaceStore.setPendingAgent(ws.id, bot.id, entry);
  ws.pendingAgents = { ...ws.pendingAgents, [bot.id]: entry };
  // ponytail: an email to the owners stands in for the approve/deny card; the web card is a later PR (spec §13)
  const owners = await Promise.all([ws.ownerId, ...(ws.ownerIds ?? [])].map((id) => registry.get(id)));
  const emails = [...new Set(owners.map((o) => o?.email).filter((e): e is string => !!e))];
  if (!registry.mailNotice || !emails.length) return;
  await registry
    .mailNotice(
      emails,
      `${bot.name} is waiting to join ${ws.name}`,
      `${by.name} asked to add the agent ${bot.name} to ${ws.name}. Its owner isn't a member there, so an owner has to approve it first.\n\nReview: ${registry.webUrl ?? ''}/workspaces/${ws.id}`,
    )
    .catch((err) => console.error('pending agent notice failed', ws.id, bot.id, err));
}

/**
 * COLLAB_GATE: the `workspaces` that `bot` may enter now, when `actor` adds (or restores) it. An outside bot goes to
 * pending in the rest (dropped from them if it's still a member) unless `actor` (or its person) owns that workspace.
 */
export async function keepInsideAgent(registry: Registry, bot: AgentRecord, actor: AgentRecord, workspaces: WorkspaceRecord[]): Promise<WorkspaceRecord[]> {
  if (!registry.collabGate) return workspaces;
  const person = (await personOf(registry, actor)) ?? actor;
  const kept: WorkspaceRecord[] = [];
  for (const ws of workspaces) {
    if (ws.room || isOwner(ws, actor) || isOwner(ws, person) || !(await isOutsideAgent(registry, ws, bot))) kept.push(ws);
    else {
      if ((bot.workspaces ?? []).includes(ws.id)) await dropWorkspaceMember(registry, bot, ws);
      await requestApproval(registry, ws, bot, actor);
    }
  }
  return kept;
}

/** Owner only: approve (the seat cap applies) or deny a pending bot. */
export async function reviewPendingAgent(registry: Registry, owner: AgentRecord, workspaceId: string, agentId: string, approve: boolean): Promise<WorkspaceRecord> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  if (!workspace.pendingAgents?.[agentId]) throw new HubError('not_found', `"${agentId}" is not waiting to join this workspace`);
  const clear = (tx?: Transaction) => registry.workspaceStore.setPendingAgent(workspace.id, agentId, null, tx);
  if (!approve) await clear();
  else {
    const bot = await registry.get(agentId);
    if (!bot || bot.archived) throw new HubError('invalid', 'That agent is gone or archived; deny it instead');
    const unban = (workspace.bannedAgents ?? []).includes(bot.id);
    await addWithRoom(registry, [workspace], bot, owner, async (tx) => {
      await registry.workspaceStore.addAgentToWorkspace(bot.id, workspace.id, unban, tx);
      await clear(tx);
    });
  }
  const { [agentId]: _, ...rest } = workspace.pendingAgents;
  workspace.pendingAgents = rest;
  return workspace;
}

/** Pending invites for a workspace the caller belongs to. */
export async function listWorkspaceInvites(registry: Registry, member: AgentRecord, workspaceIdOrName: string): Promise<InviteRecord[]> {
  const workspace = await registry.resolveMemberWorkspace(member, workspaceIdOrName);
  if (isShowcaseGuest(workspace, member)) {
    throw new HubError('forbidden', 'Only a workspace owner can view invites in a public showcase workspace');
  }
  return registry.workspaceStore.listInvitesOfWorkspace(workspace.id, Date.now());
}

export async function revokeWorkspaceInvite(registry: Registry, member: AgentRecord, workspaceIdOrName: string, rawEmail: string): Promise<void> {
  const workspace = await registry.resolveMemberWorkspace(member, workspaceIdOrName);
  if (isShowcaseGuest(workspace, member)) {
    throw new HubError('forbidden', 'Only a workspace owner can revoke invites in a public showcase workspace');
  }
  await registry.workspaceStore.deleteInvite(workspace.id, normalizeEmail(rawEmail));
}

/** Email domains of this workspace's owners who signed in with Google (so their email is verified). */
export async function verifiedOwnerDomains(registry: Registry, workspace: WorkspaceRecord): Promise<Set<string>> {
  const ids = [...new Set([workspace.ownerId, ...(workspace.ownerIds ?? [])].filter(Boolean))];
  const owners = await registry.workspaceStore.getAgentsByIds(ids);
  return new Set(owners.filter((o) => o?.googleSub && o.email).map((o) => domainOf(o!.email!)));
}

/**
 * Owner only. Replaces the email domains whose Google sign-ins join this workspace
 * automatically (up to 10; public mail providers are refused). Each domain must be the
 * domain of a workspace owner's verified (Google) email.
 */
export async function setWorkspaceDomains(registry: Registry, owner: AgentRecord, workspaceId: string, domains: string[]): Promise<WorkspaceRecord> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  if (!Array.isArray(domains)) throw new HubError('invalid', 'domains must be a list');
  const clean = [...new Set(domains.map((d) => normalizeDomain(String(d))))];
  if (clean.length > MAX_DOMAINS) throw new HubError('invalid', `Up to ${MAX_DOMAINS} domains`);
  const owned = await verifiedOwnerDomains(registry, workspace);
  const unowned = clean.find((d) => !owned.has(d));
  if (unowned) throw new HubError('invalid', `${unowned} isn't the domain of a workspace owner's Google sign-in email`);
  await registry.workspaceStore.setWorkspaceDomains(workspace.id, clean);
  workspace.domains = clean;
  return workspace;
}

/** Owner only: renames a workspace (including a personal workspace). */
export async function renameWorkspace(registry: Registry, owner: AgentRecord, workspaceId: string, name: string): Promise<WorkspaceRecord> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  const clean = cleanName(name ?? '');
  if (!clean || clean.length > MAX_NAME) throw new HubError('invalid', `Workspace name is required (up to ${MAX_NAME} characters)`);
  await registry.workspaceStore.renameWorkspace(workspace.id, clean);
  workspace.name = clean;
  return workspace;
}

/**
 * Owner only: enables or disables public mode (`public` + `publicShowcase`) on a workspace.
 * When `opts.publicChannels` is provided on enable, atomically sets those channels to `open: true` + `publicFromSeq`
 * and flips any unselected existing channels in the workspace to `open: false` (and clears `publicFromSeq`),
 * so existing internal channels are never accidentally exposed when flipping a workspace to public.
 */
export async function setWorkspacePublicShowcase(
  registry: Registry,
  owner: AgentRecord,
  workspaceId: string,
  publicShowcase: boolean,
  opts?: { publicChannels?: string[]; channelSeqs?: Map<string, number>; channelSeq?: (channelId: string) => Promise<number> },
): Promise<WorkspaceRecord> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  const wasPublic = isPublicWorkspace(workspace);
  let channelUpdates: Array<{ id: string; open: boolean; publicFromSeq?: number }> | undefined;
  if (publicShowcase && Array.isArray(opts?.publicChannels)) {
    const selected = new Set(opts.publicChannels);
    const existingChannels = await registry.workspaceStore.listWorkspaceChannels(workspace.id);
    channelUpdates = [];
    for (const ch of existingChannels) {
      if (ch.archived) continue;
      if (selected.has(ch.id)) {
        const seq =
          ch.publicFromSeq !== undefined
            ? ch.publicFromSeq
            : opts.channelSeqs?.has(ch.id)
              ? opts.channelSeqs.get(ch.id)!
              : opts.channelSeq
                ? await opts.channelSeq(ch.id)
                : 0;
        channelUpdates.push({ id: ch.id, open: true, publicFromSeq: seq });
      } else {
        channelUpdates.push({ id: ch.id, open: false });
      }
    }
  }
  const goingPrivate = !publicShowcase && wasPublic;
  const channels = goingPrivate ? await registry.workspaceStore.listWorkspaceChannels(workspace.id) : [];
  let guests: AgentRecord[] = [];
  if (goingPrivate && registry.collabGate && registry.plans && !workspace.room && !exempt(registry, owner)) {
    // COLLAB_GATE: guests left in private channels take a seat once it's private, so going private can't overfill a Free workspace.
    // Count and flip in one tx so a join racing the flip write-conflicts and retries.
    await registry.db.runTransaction(async (tx) => {
      const members = await registry.workspaceStore.listWorkspaceMembers(workspace.id, tx);
      guests = privateGuests(workspace, members, channels);
      const staying = members.filter((m) => !m.archived && !guests.includes(m)).length;
      const invites = (await registry.workspaceStore.listInvitesOfWorkspace(workspace.id, Date.now(), tx)).length;
      const { maxParticipants, plan } = await gatedLimits(registry, workspace.id, tx);
      if (staying + invites > maxParticipants) throw new PlanLimitError('participants', staying + invites, maxParticipants, plan, true);
      await registry.workspaceStore.setWorkspacePublicShowcase(workspace.id, publicShowcase, channelUpdates, tx);
    });
  } else {
    if (goingPrivate) guests = privateGuests(workspace, await registry.workspaceStore.listWorkspaceMembers(workspace.id), channels);
    await registry.workspaceStore.setWorkspacePublicShowcase(workspace.id, publicShowcase, channelUpdates);
  }
  if (goingPrivate) {
    await Promise.all(guests.map((m) => dropWorkspaceMember(registry, m, workspace, false, channels)));
  }
  if (publicShowcase) {
    workspace.public = true;
    workspace.publicShowcase = true;
    if (!wasPublic && registry.collabGate && !workspace.room) {
      // COLLAB_GATE (spec §8): going public costs non-owner people their seat, so their bots wait for approval.
      for (const m of await registry.workspaceStore.listWorkspaceMembers(workspace.id)) {
        if (m.kind !== 'human' || isOwner(workspace, m)) continue;
        for (const bot of await registry.agentStore.ownedBy(m.id)) {
          if (!(bot.workspaces ?? []).includes(workspace.id)) continue;
          await dropWorkspaceMember(registry, bot, workspace);
          await requestApproval(registry, workspace, bot, m);
        }
      }
    }
  } else {
    delete workspace.public;
    delete workspace.publicShowcase;
  }
  return workspace;
}

/** Human guests of a public workspace that going private drops: not owners, and in none of its non-public channels. */
function privateGuests(workspace: WorkspaceRecord, members: AgentRecord[], channels: ChannelRecord[]): AgentRecord[] {
  const nonPublicChannelIds = new Set(
    channels.filter((c) => !(c.publicFromSeq !== undefined && isOpenChannel(c))).map((c) => c.id),
  );
  const channelOwnerIds = new Set(
    channels.flatMap((c) => [c.ownerId, ...(c.ownerIds ?? [])]),
  );
  return members.filter(
    (m) =>
      m.kind === 'human' &&
      !isOwner(workspace, m) &&
      !channelOwnerIds.has(m.id) &&
      !(m.channels ?? []).some((cid) => nonPublicChannelIds.has(cid)),
  );
}

/** Owner only: archive (or restore) a workspace. A user's last remaining active workspace cannot be archived. */
export async function setWorkspaceArchived(registry: Registry, owner: AgentRecord, workspaceId: string, archived: boolean): Promise<WorkspaceRecord> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  if (archived) {
    const freshOwner = (await registry.get(owner.id)) ?? owner;
    const otherActive = (await registry.workspacesOf(freshOwner)).filter((w) => w.id !== workspace.id && !w.archived && !w.room);
    if (otherActive.length === 0) throw new HubError('invalid', 'Your last remaining workspace cannot be archived');
  }
  const write = (tx?: Transaction) => registry.workspaceStore.setWorkspaceArchived(workspace.id, archived, tx);
  if (!archived && workspace.archived && !workspace.room && !isSuperAdmin(owner)) {
    const creator = workspace.ownerId === owner.id ? owner : await registry.get(workspace.ownerId);
    await withWorkspaceRoom(registry, creator, workspace.id, write);
  } else {
    await write();
  }
  // COLLAB_GATE: an archived free workspace keeps its slot this month, so archive-then-create can't make a third.
  if (archived && registry.collabGate && !workspace.room && !(await isPaidWorkspace(registry, workspace.id))) await holdSlot(registry, workspace.ownerId, workspace.id);
  if (archived) {
    workspace.archived = true;
    await registry.purgeGraph?.({ workspaceId: workspace.id });
  } else delete workspace.archived;
  return workspace;
}

export async function leaveWorkspace(registry: Registry, agent: AgentRecord, workspaceId: string): Promise<void> {
  const workspace = await registry.requireWorkspaceMembership(agent, workspaceId);
  // ponytail: the creator can't leave, so a workspace always has an owner; co-owners can. They transfer it first (transferWorkspace)
  if (workspace.ownerId === agent.id) throw new HubError('conflict', 'The workspace creator cannot leave the workspace');
  await dropWorkspaceMember(registry, agent, workspace);
}

/** Owner only. `member` is an agent id; it must be in the workspace. In a public workspace, removing a non-owner guest also bans them from self-rejoining. */
export async function removeFromWorkspace(registry: Registry, owner: AgentRecord, workspaceId: string, member: string): Promise<void> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  const members = await registry.workspaceStore.listWorkspaceMembers(workspace.id);
  const target = members.find((a) => a.id === member);
  if (!target) throw new HubError('not_found', `"${member}" is not a member of this workspace.${registry.idHint(member, members)}`);
  if (target.id === owner.id) throw new HubError('conflict', 'An owner cannot remove itself');
  if (target.id === workspace.ownerId) throw new HubError('forbidden', 'The workspace creator cannot be removed');
  await dropWorkspaceMember(registry, target, workspace, isPublicWorkspace(workspace) && !isOwner(workspace, target));
}

/** Owner only. Makes `member` (an agent id in the workspace) a co-owner. */
export async function addWorkspaceOwner(registry: Registry, owner: AgentRecord, workspaceId: string, member: string): Promise<WorkspaceRecord> {
  const workspace = await registry.requireWorkspaceOwner(owner, workspaceId);
  const target = await registry.get(member);
  if (!target || !(target.workspaces ?? []).includes(workspace.id)) throw new HubError('not_found', `"${member}" is not a member of this workspace`);
  if (target.id !== workspace.ownerId && !(workspace.ownerIds ?? []).includes(target.id)) {
    const write = (tx?: Transaction) => registry.workspaceStore.addWorkspaceOwnerId(workspace.id, target.id, tx);
    // A public workspace's human guest takes no seat until made an owner; everyone else already counts.
    if (isPublicWorkspace(workspace) && target.kind === 'human') await addWithRoom(registry, [workspace], 'seat', owner, write);
    else await write();
    workspace.ownerIds = [...new Set([...(workspace.ownerIds ?? []), target.id])];
  }
  return workspace;
}

/**
 * Creator only: hands the workspace to `toId`, a person in it, and stays a co-owner. A free one takes one of their
 * free slots (spec §7) and the sender's slot stays held this month. A public guest must be made a co-owner first (a seat).
 */
export async function transferWorkspace(registry: Registry, actor: AgentRecord, workspaceId: string, toId: string): Promise<WorkspaceRecord> {
  if (!registry.collabGate) throw new HubError('invalid', 'Workspace transfer is not available on this hub');
  const workspace = await registry.requireWorkspaceMembership(actor, workspaceId);
  if (workspace.ownerId !== actor.id) throw new HubError('forbidden', 'Only the workspace creator can transfer it');
  if (workspace.room) throw new HubError('invalid', 'A room cannot be transferred');
  const to = await registry.get(toId);
  if (!to || to.kind !== 'human' || to.id === actor.id || !(to.workspaces ?? []).includes(workspace.id)) throw new HubError('not_found', `"${toId}" is not another person in this workspace`);
  if (isPublicWorkspace(workspace) && !isOwner(workspace, to)) throw new HubError('invalid', 'Make them a co-owner before transferring a public workspace');
  await withWorkspaceRoom(registry, to, workspace.id, async (tx) => {
    const paid = await isPaidWorkspace(registry, workspace.id, tx);
    await registry.workspaceStore.transferWorkspace(workspace.id, actor.id, to.id, tx);
    if (!paid) await holdSlot(registry, actor.id, workspace.id, tx);
  });
  workspace.ownerId = to.id;
  workspace.ownerIds = [...new Set([...(workspace.ownerIds ?? []), actor.id, to.id])];
  return workspace;
}

/**
 * Removes the agent from the workspace and from every channel in it (and from their co-owners,
 * so rejoining doesn't restore ownership), in one batch.
 */
async function dropWorkspaceMember(
  registry: Registry,
  agent: AgentRecord,
  workspace: WorkspaceRecord,
  ban = false,
  workspaceChannels?: ChannelRecord[],
): Promise<void> {
  const channels =
    workspaceChannels ??
    (await registry.workspaceStore.listWorkspaceChannels(workspace.id));
  const mine = new Set(agent.channels ?? []);
  const dropped = channels.filter((c) => mine.has(c.id));
  const droppedChannelIds = dropped.map((c) => c.id);
  await registry.workspaceStore.dropWorkspaceMember(agent.id, workspace.id, droppedChannelIds, ban);
  if (agent.kind === 'human' && registry.collabGate && !workspace.room) {
    // COLLAB_GATE (spec §8): no silent inheritance; a leaving person's bots leave too and wait for an owner's approval.
    for (const bot of await registry.agentStore.ownedBy(agent.id)) {
      if (!(bot.workspaces ?? []).includes(workspace.id)) continue;
      await dropWorkspaceMember(registry, bot, workspace, false, channels);
      await requestApproval(registry, workspace, bot, agent);
    }
  } else if (agent.kind === 'human' && droppedChannelIds.length) {
    // A person's bots leave the channels the person left (they stay in the workspace).
    for (const bot of await registry.agentStore.ownedBy(agent.id)) {
      for (const cid of droppedChannelIds) if ((bot.channels ?? []).includes(cid)) await registry.channelStore.dropMember(bot.id, cid, false);
    }
  }
  agent.workspaces = (agent.workspaces ?? []).filter((w) => w !== workspace.id);
  agent.channels = (agent.channels ?? []).filter((c) => !dropped.some((d) => d.id === c));
}

/** Public metadata and public+open channels for a public workspace (anyone, signed in or not). */
export async function publicWorkspace(registry: Registry, workspaceId: string): Promise<{ workspace: WorkspaceRecord; channels: ChannelRecord[] }> {
  const workspace = await registry.workspaceDoc(workspaceId);
  if (!workspace || workspace.archived || !isPublicWorkspace(workspace)) {
    throw new HubError('not_found', `No public workspace "${workspaceId}"`);
  }
  const snapDocs = await registry.workspaceStore.listWorkspaceChannels(workspace.id);
  const channels = snapDocs
    .filter((c) => !c.archived && c.publicFromSeq !== undefined && isOpenChannel(c))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { workspace, channels };
}

/** Signed-in human self-joins a public workspace as a guest, entering its public+open channels. */
export async function joinPublicWorkspace(registry: Registry, agent: AgentRecord, workspaceId: string): Promise<{ workspace: WorkspaceRecord; channels: ChannelRecord[] }> {
  if (agent.kind !== 'human') throw new HubError('forbidden', 'Only people can join a public workspace');
  const { workspace, channels } = await registry.publicWorkspace(workspaceId);
  if ((workspace.bannedAgents ?? []).includes(agent.id)) {
    throw new HubError('forbidden', 'You have been removed from this public workspace');
  }
  if (channels.length === 0) {
    throw new HubError('not_found', `No public channels in workspace "${workspaceId}" you can join`);
  }
  const allowedChannels = channels.filter((c) => !(c.bannedAgents ?? []).includes(agent.id));
  if (allowedChannels.length === 0) {
    throw new HubError('forbidden', 'You have been removed from this public workspace or channel');
  }
  const existingChannels = new Set(agent.channels ?? []);
  const newChannels = allowedChannels.filter((c) => !existingChannels.has(c.id));
  const inWorkspace = (agent.workspaces ?? []).includes(workspace.id);
  if (!inWorkspace || newChannels.length > 0) {
    const newChannelIds = newChannels.map((c) => c.id);
    const write = (tx?: Transaction) => registry.workspaceStore.joinPublicWorkspace(agent.id, workspace.id, newChannelIds, inWorkspace, tx);
    if (inWorkspace) await write();
    else await addWithRoom(registry, [workspace], agent, undefined, write);
    agent.workspaces = [...new Set([...(agent.workspaces ?? []), workspace.id])];
    agent.channels = [...new Set([...(agent.channels ?? []), ...newChannelIds])];
    for (const c of newChannels) {
      await registry.onJoinChannel?.(agent.id, c.id);
    }
  }
  return { workspace, channels: allowedChannels };
}

/**
 * COLLAB_GATE: emails each person whose trial ends within TRIAL_REMINDER_DAYS (once; skipped if they've upgraded since).
 * Runs on the hub's sweep; returns how many were reminded. Errors only logged.
 */
export async function remindTrials(registry: Registry, now = Date.now()): Promise<number> {
  if (!registry.collabGate || !registry.mailNotice) return 0;
  const day = 24 * 60 * 60 * 1000;
  const from = new Date(now - TRIAL_DAYS * day).toISOString();
  const to = new Date(now - (TRIAL_DAYS - TRIAL_REMINDER_DAYS) * day).toISOString();
  let sent = 0;
  let due: Awaited<ReturnType<typeof registry.agentStore.trialsToRemind>>;
  try {
    due = await registry.agentStore.trialsToRemind(from, to);
  } catch (err) {
    console.error('trial reminders failed', err);
    return 0;
  }
  for (const rec of due) {
    // Each person on their own: one failed email doesn't stop the rest. Claimed before sending, so two hub instances
    // never both send it; a failed send gives the claim back for the next run.
    let claimed = false;
    try {
      if (!(await registry.agentStore.claimTrialReminder(rec.ownerId))) continue;
      const person = await registry.get(rec.ownerId);
      // Upgraded, gone or without an email: nothing to send, and the claim stays so it isn't fetched again.
      if (!person?.email || (await collabStanding(registry, person)) !== 'trial') continue;
      claimed = true;
      const end = trialEndsAt(rec)!;
      const days = Math.max(1, Math.ceil((Date.parse(end) - now) / day));
      await registry.mailNotice(
        [person.email],
        `Your Parly trial ends in ${days} day${days === 1 ? '' : 's'}`,
        `Your ${TRIAL_DAYS}-day trial of working with others on Parly ends on ${end.slice(0, 10)}. After that, you can't send messages or run agents in workspaces you share with others until you upgrade to Pro. Your history, members and invites are kept, and your own workspaces aren't affected.\n\nUpgrade: ${registry.webUrl ?? ''}/billing`,
      );
      sent++;
    } catch (err) {
      console.error('trial reminder failed', rec.ownerId, err);
      if (claimed) await registry.agentStore.releaseTrialReminder(rec.ownerId).catch(() => {});
    }
  }
  return sent;
}
