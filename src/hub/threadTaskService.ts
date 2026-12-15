import { channelKey, threadKey, type ThreadTask, type ThreadTaskState } from '../chat/chat.js';
import type { TaskMutate } from '../chat/store.js';
import { HubError } from '../lib/errors.js';
import { nowIso, textOf } from '../lib/wire.js';
import type { AgentRecord } from '../registry/types.js';
import type { HubService } from './hubService.js';

const STATES: ThreadTaskState[] = ['open', 'in_progress', 'waiting', 'stuck'];
const STATUS_MAX = 200;

/** A change to a thread's task. `null` or `''` clears a field; unset leaves it. `claim`: become its owner if it has none (409 if someone else is). `takeIfFree`: the same, but quietly skipped when it has an owner (reply's in_progress). */
export interface ThreadTaskPatch {
  claim?: boolean;
  takeIfFree?: boolean;
  owner?: string | null;
  state?: ThreadTaskState;
  status?: string | null;
}

const FIELDS = ['claim', 'owner', 'state', 'status'] as const;

/** The task fields in a request body (REST), type-checked; undefined when there are none. */
export function taskPatchOf(body: Record<string, unknown>): ThreadTaskPatch | undefined {
  const fields = FIELDS.filter((k) => body[k] !== undefined);
  if (!fields.length) return undefined;
  for (const k of fields) {
    const v = body[k];
    const ok = k === 'claim' ? typeof v === 'boolean' : typeof v === 'string' || (v === null && k !== 'state');
    if (!ok) throw new HubError('invalid', `${k} has the wrong type`);
  }
  return Object.fromEntries(fields.map((k) => [k, body[k]])) as ThreadTaskPatch;
}

/** Threads as tasks: who owns a thread's work, where it stands. MCP update_channel and REST PATCH threads/:post both land here. */
export class ThreadTaskService {
  constructor(private readonly hub: HubService) {}

  /** Any member: the channel's thread tasks (or just `post`'s), each with its done state and root post text. `enabled` is always true (kept for older clients). */
  async list(caller: AgentRecord, channelId: string, post?: string): Promise<{ enabled: true; tasks: { post: string; task: ThreadTask; done: boolean; text?: string }[] }> {
    const { registry, chat } = this.hub;
    const channel = await registry.requireChannelMembership(caller, channelId).catch(() => registry.requireChannelOwner(caller, channelId));
    const docs = post ? [...(await chat.store.conversations([threadKey(channelId, post)])).values()] : await chat.store.tasksIn(channelId, STATES);
    const done = new Set(channel.doneThreads ?? []);
    const tasks = await Promise.all(
      docs
        .filter((c) => c.task && c.post)
        .map(async (c) => ({ post: c.post!, task: c.task!, done: done.has(c.post!), text: textOf(await chat.store.message(c.post!).catch(() => undefined)).slice(0, 200) || undefined })),
    );
    return { enabled: true, tasks: tasks.sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt)) };
  }

  /**
   * For reply's warning: who else owns `post`'s task, so an agent that posts in a thread someone else works on hears it
   * (an owner who isn't the caller, thread not done). Undefined otherwise.
   */
  async ownedByOther(caller: AgentRecord, channelId: string, post: string): Promise<string | undefined> {
    const c = await this.hub.chat.store.conversation(threadKey(channelId, post));
    const owner = c?.task?.owner;
    if (!c?.task || !owner || owner === caller.id || c.doneAt) return undefined;
    const name = (await this.hub.registry.get(owner))?.name ?? owner;
    const where = c.task.status ? `${c.task.state}: ${c.task.status}` : c.task.state;
    return `This thread's task is owned by ${name} (${owner}, ${where}): don't do its work yourself unless they ask you to.`;
  }

  /**
   * The owner, a channel or workspace admin, or (no owner yet) any member may update. Claiming is first-come: the
   * store's transaction serializes claims, and the loser hears who won. Only the owner or an admin moves ownership,
   * and only to an active member of the channel.
   */
  async update(caller: AgentRecord, channelId: string, post: string, patch: ThreadTaskPatch): Promise<ThreadTask> {
    const { workspaceId, mutate } = await this.prepare(caller, channelId, post, patch);
    return this.hub.chat.store.updateThreadTask({ channelId, workspaceId, post }, mutate);
  }

  /** Checks `patch` and returns the change it makes, to apply in a store transaction (alone, or with done). */
  async prepare(caller: AgentRecord, channelId: string, post: string, patch: ThreadTaskPatch): Promise<{ workspaceId: string; mutate: TaskMutate }> {
    const { registry, chat } = this.hub;
    const m = await chat.store.message(post).catch(() => undefined);
    if (!m || m.conversationId !== channelKey(channelId)) throw new HubError('not_found', `No post ${post} in this channel`);
    const isAdmin = await registry.requireChannelOwner(caller, channelId).then(() => true, () => false);
    const channel = isAdmin && !patch.claim ? (await registry.channelDoc(channelId))! : await registry.requireChannelMembership(caller, channelId);

    if (patch.state !== undefined && !STATES.includes(patch.state)) throw new HubError('invalid', `state must be one of ${STATES.join(', ')}`);
    const status = patch.status?.trim().split('\n')[0];
    if (status && status.length > STATUS_MAX) throw new HubError('invalid', `status is one line of at most ${STATUS_MAX} characters`);
    const newOwner = patch.owner || undefined;
    if (newOwner) {
      const a = await registry.get(newOwner);
      if (!a || a.archived || !(a.channels ?? []).includes(channelId)) throw new HubError('invalid', `${newOwner} is not an active member of this channel`);
    }

    const mutate: TaskMutate = (prev) => {
      const owner = prev?.owner;
      if (patch.claim && owner && owner !== caller.id) {
        // ponytail: a log line to see if claims ever collide; no conflicts in a couple of weeks and claim goes too.
        console.warn('thread task claim conflict', { channelId, post, owner, caller: caller.id });
        throw new HubError('conflict', `already claimed by ${owner}`);
      }
      if (owner && owner !== caller.id && !isAdmin) throw new HubError('forbidden', `Only the task's owner (${owner}) or a channel owner can update it`);
      let next = patch.claim || (patch.takeIfFree && !owner && patch.owner === undefined) ? caller.id : owner;
      if (patch.owner !== undefined && newOwner !== owner) {
        // With no owner, a member may only take it themselves; giving it to someone else (or taking it away) is the owner's or an admin's.
        if (!isAdmin && owner !== caller.id && newOwner !== caller.id) throw new HubError('forbidden', "Only the task's owner or a channel owner can set its owner");
        next = newOwner;
      }
      const keep = (v: string | null | undefined, old: string | undefined) => (v === undefined ? old : v || undefined);
      const task = {
        owner: next,
        state: patch.state ?? (patch.claim && (!prev || prev.state === 'open') ? 'in_progress' : (prev?.state ?? 'open')),
        status: keep(status === undefined ? patch.status : status, prev?.status),
      };
      // A patch that changes nothing writes nothing (and keeps the version).
      if (prev && (Object.keys(task) as (keyof typeof task)[]).every((k) => task[k] === prev[k])) return undefined;
      const stamped = {
        ...task,
        updatedAt: nowIso(),
        updatedBy: caller.id,
      };
      return Object.fromEntries(Object.entries(stamped).filter(([, v]) => v !== undefined)) as Omit<ThreadTask, 'version'>;
    };
    return { workspaceId: channel.workspaceId, mutate };
  }
}
