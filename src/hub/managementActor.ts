import type { Delegation } from '../lib/auth.js';
import { COLLECTIONS } from '../db/types.js';
import { HubError } from '../lib/errors.js';
import type { Registry } from '../registry/registry.js';
import type { AgentRecord, ChannelRecord } from '../registry/types.js';

/**
 * A bot that may manage as its owner once the owner approves it over OAuth: a person's own local
 * coding tool (followsOwner, a mailbox), and nothing woken or run by the hub: not cloud, hosted,
 * a webhook, an endpoint, or a bot with a wake (each wake type is remote).
 */
export function eligibleForDelegation(agent: AgentRecord): boolean {
  return (
    agent.kind === 'mailbox' &&
    agent.followsOwner === true &&
    !!agent.ownerId &&
    !agent.archived &&
    !agent.cloud &&
    !agent.hosted &&
    !agent.webhookChannel &&
    !agent.url &&
    !agent.wake
  );
}

/**
 * Who a management action (workspaces, channels, owned bots, hiring, triggers) acts as.
 * Without a delegation it's the caller, as always. With one (an OAuth grant the owner approved,
 * still live since its token just verified) it's the owner, re-checked now: a live person who
 * still owns this bot, which is still eligible. Messages stay the bot's; callers record a delegated
 * action once it succeeds (recordDelegated).
 */
export async function managementActor(
  registry: Registry,
  caller: AgentRecord,
  delegated: Delegation | undefined,
  action: string,
): Promise<{ person: AgentRecord; via?: AgentRecord }> {
  if (!delegated || caller.kind === 'human') return { person: caller };
  const [bot, owner] = await Promise.all([registry.get(caller.id), registry.get(delegated.ownerId)]);
  if (
    !bot ||
    !owner ||
    owner.kind !== 'human' ||
    owner.archived ||
    bot.ownerId !== owner.id ||
    !eligibleForDelegation(bot)
  ) {
    console.warn(`[delegated] ${action} refused: bot=${caller.id} owner=${delegated.ownerId}`);
    throw new HubError('forbidden', 'This connection can no longer act for its owner. Sign in again from your agent.');
  }
  return { person: owner, via: bot };
}

/**
 * Persists a delegated action that succeeded, as "Person (via Bot)" with what it touched (delegated_actions).
 * A failed write is logged, never thrown: the action already happened.
 */
export async function recordDelegated(registry: Registry, action: string, person: AgentRecord, via: AgentRecord, resource: string): Promise<void> {
  const by = `${person.name} (via ${via.name})`;
  console.info(`[delegated] ${action} ${resource} person=${person.id} via=${via.id}`);
  try {
    await registry.db.collection(COLLECTIONS.delegatedActions).add({ at: Date.now(), action, personId: person.id, viaId: via.id, by, resource });
  } catch (err) {
    console.error('[delegated] could not record', action, err);
  }
}

/**
 * An owner-checked action on something the bot may already manage itself (a channel it made, a workspace
 * it owns): its own rights first, then, only for a valid delegation, its owner's. `asOwner` runs just
 * before the owner attempt, so only that one is recorded as delegated. An invalid delegation threw in
 * managementActor already, so it never escalates.
 */
export async function botThenOwner<T>(actor: { person: AgentRecord; via?: AgentRecord }, fn: (who: AgentRecord) => Promise<T>, asOwner: () => void): Promise<T> {
  if (!actor.via) return fn(actor.person);
  try {
    return await fn(actor.via);
  } catch (e) {
    if (!(e instanceof HubError) || (e.code !== 'forbidden' && e.code !== 'not_found')) throw e;
  }
  asOwner();
  return fn(actor.person);
}

/**
 * The bot that created a channel for its owner joins it, entering the workspace first when it is
 * not a member (visibility, seat caps and rate limits apply as for any add). If any step fails the
 * create is undone: no channel without its bot, and no workspace seat taken for nothing.
 */
export async function joinCreatedChannel(registry: Registry, person: AgentRecord, bot: AgentRecord, channel: ChannelRecord): Promise<ChannelRecord> {
  const addedWs = !bot.workspaces?.includes(channel.workspaceId);
  try {
    if (addedWs) await registry.addToWorkspace(person, channel.workspaceId, bot.id);
    return (await registry.addToChannel(person, channel.id, bot.id)).channel;
  } catch (e) {
    // addToChannel commits the bot's membership before its cursor: undo both (no-ops if it never got there).
    await registry.channelStore.dropMember(bot.id, channel.id, false);
    await Promise.all([bot.id, person.id].map((id) => registry.onUnjoinChannel?.(id, channel.id)));
    await registry.channelStore.deleteWithOwner(channel.id, person.id);
    if (addedWs) await registry.workspaceStore.dropWorkspaceMember(bot.id, channel.workspaceId, [], false);
    throw e;
  }
}

export interface DelegatedAction { at: number; action: string; personId: string; viaId: string; by: string; resource: string }

/** A person's delegated actions, newest first (GET /me/delegated-actions). */
export async function delegatedActions(registry: Registry, personId: string, limit: number): Promise<DelegatedAction[]> {
  const snap = await registry.db.collection(COLLECTIONS.delegatedActions).where('personId', '==', personId).orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map((d) => d.data() as DelegatedAction);
}
