/** A2A task updates read leniently, wherever they come from: a push callback body or an SSE event (#861 A12). */

/** Task states while an answer is still coming: A2A 1.0's TASK_STATE_* and v0.3's lowercase names. */
export const RUNNING = new Set(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING', 'submitted', 'working']);

/** What a task update says: its task, its state (none: no change), and its status text. */
export interface TaskEvent {
  taskId?: string;
  state?: string;
  text?: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * What a push body (or a StreamResponse's JSON) says: the SDK sends a StreamResponse ({task}, {statusUpdate}), older
 * senders a bare v0.3 Task or a `kind: "status-update"` event.
 */
export function readPush(body: unknown): TaskEvent {
  const b = obj(body) ?? {};
  const task = obj(b.task);
  const update = obj(b.statusUpdate) ?? obj(b.status_update);
  const taskId = str(task?.id) ?? str(update?.taskId) ?? str(update?.task_id) ?? str(b.taskId) ?? str(b.task_id) ?? str(b.id);
  const status = obj(task?.status) ?? obj(update?.status) ?? obj(b.status);
  const parts = obj(status?.message)?.parts;
  const text = Array.isArray(parts)
    ? parts
        .map((p) => obj(p)?.text)
        .filter((t): t is string => typeof t === 'string')
        .join(' ')
    : undefined;
  return { taskId, state: str(status?.state), text };
}
