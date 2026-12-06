'use server';

import { agentKey, channelKey, hub, HubError, me, type Agent, type MessageView } from '../hub';

type SendResult = { ok: true; key: string; message?: MessageView } | { ok: false; error: string };

/**
 * Says something in a conversation, from the composer or the agent picker: to an agent (`to`), in a channel
 * (`channelId`), or in a post's `thread` there. Returns the conversation key and created message without
 * triggering a competing server-action `revalidatePath` render: `Composer` renders the message optimistically
 * and the live stream (`lib/live.ts`) refreshes the view when the hub event arrives, so an in-flight send never
 * flashes a stale thread while switching threads.
 */
export async function sendInConversation(input: {
  replyTo?: string;
  workspaceId?: string;
  to?: string;
  channelId?: string;
  text: string;
  /** Channel messages: reply in the thread of this post. */
  thread?: string;
  /** Ids of files this person uploaded (startUpload + completeUpload). */
  files?: string[];
}): Promise<SendResult> {
  const text = input.text.trim();
  const files = input.files?.length ? input.files : undefined;
  if (!text && !files) return { ok: false, error: 'Write a message first' };
  const key = input.channelId && !input.to ? channelKey(input.channelId) : input.to ? agentKey(input.to) : undefined;
  if (!key) return { ok: false, error: 'Choose who to message' };
  const target = input.channelId && input.thread ? `thread:${input.channelId}:${input.thread}` : key;
  try {
    const message = await hub<MessageView>(`/conversations/${encodeURIComponent(target)}/messages`, { method: 'POST', body: { text, files, replyTo: input.replyTo } });
    return { ok: true, key, message };
  } catch (err) {
    if (err instanceof HubError) return { ok: false, error: err.message };
    throw err;
  }
}

/** Ask Parly: the person's assistant (made on first ask) gets `text` as a DM. Returns its id so the canvas opens that DM. */
export async function askParly(text: string): Promise<{ ok: true; agentId: string } | { ok: false; error: string }> {
  if (!text.trim()) return { ok: false, error: 'Write a message first' };
  try {
    const { agent } = await hub<{ agent: Agent }>('/assistant', { method: 'POST' });
    const sent = await sendInConversation({ to: agent.id, text });
    return sent.ok ? { ok: true, agentId: agent.id } : sent;
  } catch (err) {
    // Any failure stays in the box (with the text kept), not the error boundary.
    return { ok: false, error: err instanceof HubError ? err.message : 'Could not reach Parly. Try again.' };
  }
}

/** One row of the Find dialog: who you can message. */
export type DirectoryEntry = Pick<Agent, 'id' | 'name' | 'description' | 'kind' | 'avatar' | 'public' | 'lastSeen' | 'listening' | 'wakes' | 'workspaces' | 'owner'> & {
  skills: string[];
};

/** The directory as the Find dialog shows it: public agents and everyone in my workspaces, without me. */
export async function searchDirectory(q: string): Promise<{ ok: true; agents: DirectoryEntry[] } | { ok: false; error: string }> {
  try {
    const [agents, user] = await Promise.all([hub<Agent[]>(`/agents?${new URLSearchParams(q.trim() ? { q: q.trim() } : {})}`), me()]);
    return {
      ok: true,
      agents: agents
        .filter((a) => a.id !== user?.id && !a.archived && !a.webhookChannel)
        .map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          kind: a.kind,
          avatar: a.avatar,
          public: a.public,
          lastSeen: a.lastSeen,
          listening: a.listening,
          wakes: a.wakes,
          workspaces: a.workspaces,
          owner: a.owner,
          skills: a.skills.map((s) => s.name),
        })),
    };
  } catch (err) {
    if (err instanceof HubError) return { ok: false, error: err.status === 401 ? 'Your session ended. Sign in again.' : err.message };
    throw err;
  }
}

/** The open conversation is read up to now; the hub updates the viewer's cursor without triggering a full layout refetch. */
export async function markConversationRead(key: string): Promise<void> {
  try {
    await hub(`/conversations/${encodeURIComponent(key)}/read`, { method: 'POST' });
  } catch (err) {
    if (err instanceof HubError) return;
    throw err;
  }
}

/** The open thread has been read: next time it opens at whatever comes after now. */
export async function markThreadRead(channelId: string, thread: string): Promise<void> {
  await markConversationRead(`thread:${channelId}:${thread}`);
}

/** A message search hit: where it lives (conversation, and the thread for a channel reply) and the message. */
export type MessageHit = { key: string; title: string; thread?: string; message: MessageView };

/** Messages containing `q` in my recent conversations, newest first. Fewer than 2 characters: none. */
export async function searchMessages(q: string): Promise<MessageHit[]> {
  if (q.trim().length < 2) return [];
  return hub<MessageHit[]>(`/search?${new URLSearchParams({ q: q.trim(), limit: '20' })}`).catch(() => []);
}

/**
 * Starts a browser upload. The hub answers with a signed URL locked to this size, type and MD5;
 * the browser PUTs the bytes straight to storage (they never pass through this server).
 */
export async function startUpload(input: { name: string; mediaType: string; size: number; md5: string }): Promise<
  { ok: true; id: string; url: string; headers: Record<string, string> } | { ok: false; error: string }
> {
  try {
    const res = await hub<{ file: { id: string }; upload: { url: string; headers: Record<string, string> } }>('/files', { method: 'POST', body: input });
    return { ok: true, id: res.file.id, url: res.upload.url, headers: res.upload.headers };
  } catch (err) {
    if (err instanceof HubError) return { ok: false, error: err.message };
    throw err;
  }
}

/** After the PUT: the hub checks the stored bytes and makes the file attachable. */
export async function completeUpload(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    // The hub may wait up to 30s for a voice-note transcript (src/files/files.ts), so outlast it.
    await hub(`/files/${encodeURIComponent(id)}/complete`, { method: 'POST', timeoutMs: 45_000 });
    return { ok: true };
  } catch (err) {
    if (err instanceof HubError) return { ok: false, error: err.message };
    throw err;
  }
}
