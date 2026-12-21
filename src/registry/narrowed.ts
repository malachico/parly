import { parseKey } from '../chat/chat.js';
import type { Registry } from './registry.js';
import type { AgentRecord } from './types.js';

/** Copies made for a room turn's reads; code that would re-fetch the agent by id keeps the copy instead. */
const narrowed = new WeakSet<AgentRecord>();

/** `agent` as seen from inside one room: that workspace and its channels only. */
export function narrowTo(agent: AgentRecord, wsId: string, channelIds: string[]): AgentRecord {
  const copy = { ...agent, workspaces: [wsId], channels: (agent.channels ?? []).filter((c) => channelIds.includes(c)) };
  narrowed.add(copy);
  return copy;
}

export const isNarrowed = (agent: AgentRecord): boolean => narrowed.has(agent);

/** The room workspace a conversation is in, with its channel ids; undefined outside rooms. A bad key throws. */
export async function roomScope(registry: Registry, conversationId: string | undefined): Promise<{ wsId: string; channelIds: string[] } | undefined> {
  const p = conversationId ? parseKey(conversationId) : undefined;
  if (!p || p.kind === 'dm') return undefined;
  const channel = (await registry.channelsById([p.channelId])).get(p.channelId);
  const ws = channel ? await registry.workspaceDoc(channel.workspaceId) : undefined;
  if (!ws?.room) return undefined;
  const channels = await registry.workspaceStore.listWorkspaceChannels(ws.id);
  return { wsId: ws.id, channelIds: channels.map((c) => c.id) };
}
