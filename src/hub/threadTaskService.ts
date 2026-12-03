import { channelKey, threadKey, type ThreadTask, type ThreadTaskState } from '../chat/chat.js';
import type { TaskMutate } from '../chat/store.js';
import { HubError } from '../lib/errors.js';
import { nowIso, textOf } from '../lib/wire.js';
import type { AgentRecord } from '../registry/types.js';
import type { HubService } from './hubService.js';

const STATES: ThreadTaskState[] = ['open', 'in_progress', 'waiting', 'stuck'];
const STATUS_MAX = 200;
const WAITING_MAX = 200;
const PR_MAX = 500;

/** A change to a thread's task. `null` or `''` clears a field; unset leaves it. `claim`: become its owner if it has none. `expectedVersion`: apply only if the task is at that version (0: no task yet). */
export interface ThreadTaskPatch {
  claim?: boolean;
  owner?: string | null;
  state?: ThreadTaskState;
  status?: string | null;
  waitingOn?: string | null;
  nextCheckAt?: string | null;
  pr?: string | null;
  expectedVersion?: number;
}

const FIELDS = ['claim', 'owner', 'state', 'status', 'waitingOn', 'nextCheckAt', 'pr', 'expectedVersion'] as const;

/** The task fields in a request body (REST), type-checked; undefined when there are none. */
export function taskPatchOf(body: Record<string, unknown>): ThreadTaskPatch | undefined {
  const fields = FIELDS.filter((k) => body[k] !== undefined);
  if (!fields.length) return undefined;
  for (const k of fields) {
    const v = body[k];
    const ok = k === 'claim' ? typeof v === 'boolean' : k === 'expectedVersion' ? Number.isInteger(v) : typeof v === 'string' || (v === null && k !== 'state');
    if (!ok) throw new HubError('invalid', `${k} has the wrong type`);
  }
  return Object.fromEntries(fields.map((k) => [k, body[k]])) as ThreadTaskPatch;
}

/** Threads as tasks (the `threadTasks` flag): who owns a thread's work, where it stands, what it waits on. MCP update_channel and REST PATCH threads/:post both land here. */
export class ThreadTaskService {
  constructor(
    private readonly hub: HubService,
    private readonly enabled: () => Promise<boolean>,
  ) {}

  /** Any member: the channel's thread tasks (or just `post`'s), each with its done state and root post text. `enabled: false` when the flag is off. */
  async list(caller: AgentRecord, channelId: string, post?: string): Promise<{ enabled: boolean; tasks: { post: string; task: ThreadTask; done: boolean; text?: string }[] }> {
    const { registry, chat } = this.hub;
    const channel = await registry.requireChannelMembership(caller, channelId).catch(() => registry.requireChannelOwner(caller, channelId));
    if (!(await this.enabled())) return { enabled: false, tasks: [] };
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
    if (!(await this.enabled())) throw new HubError('invalid', 'thread tasks are not enabled');
    const { registry, chat } = this.hub;
    const m = await chat.store.message(post).catch(() => undefined);
    if (!m || m.conversationId !== channelKey(channelId)) throw new HubError('not_found', `No post ${post} in this channel`);
    const isAdmin = await registry.requireChannelOwner(caller, channelId).then(() => true, () => false);
    const channel = isAdmin && !patch.claim ? (await registry.channelDoc(channelId))! : await registry.requireChannelMembership(caller, channelId);

    if (patch.state !== undefined && !STATES.includes(patch.state)) throw new HubError('invalid', `state must be one of ${STATES.join(', ')}`);
    const status = patch.status?.trim().split('\n')[0];
    if (status && status.length > STATUS_MAX) throw new HubError('invalid', `status is one line of at most ${STATUS_MAX} characters`);
    const waitingOn = patch.waitingOn?.trim();
    if (waitingOn && waitingOn.length > WAITING_MAX) throw new HubError('invalid', `waitingOn is at most ${WAITING_MAX} characters`);
    const pr = patch.pr?.trim();
    if (pr && pr.length > PR_MAX) throw new HubError('invalid', `pr is at most ${PR_MAX} characters`);
    let nextCheckAt = patch.nextCheckAt;
    if (nextCheckAt) {
      const t = Date.parse(nextCheckAt);
      if (Number.isNaN(t)) throw new HubError('invalid', 'nextCheckAt must be an ISO date');
      nextCheckAt = new Date(t).toISOString();
    }
    const newOwner = patch.owner || undefined;
    if (newOwner) {
      const a = await registry.get(newOwner);
      if (!a || a.archived || !(a.channels ?? []).includes(channelId)) throw new HubError('invalid', `${newOwner} is not an active member of this channel`);
    }

    const mutate: TaskMutate = (prev) => {
      if (patch.expectedVersion !== undefined && patch.expectedVersion !== (prev?.version ?? 0)) {
        throw new HubError('conflict', `version mismatch: the task is at version ${prev?.version ?? 0}`);
      }
      const owner = prev?.owner;
      if (patch.claim && owner && owner !== caller.id) throw new HubError('conflict', `already claimed by ${owner}`);
      if (owner && owner !== caller.id && !isAdmin) throw new HubError('forbidden', `Only the task's owner (${owner}) or a channel owner can update it`);
      let next = patch.claim ? caller.id : owner;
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
        waitingOn: keep(waitingOn, prev?.waitingOn),
        nextCheckAt: keep(nextCheckAt, prev?.nextCheckAt),
        pr: keep(pr, prev?.pr),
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
