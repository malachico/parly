import type { AgentRecord } from '../registry/types.js';

/**
 * Who pays for this agent's model calls and metered tools: a person (its owner, itself for a person, or for an ownerless
 * room agent the `payerId` who opened the room).
 */
export function payerOf(agent: Pick<AgentRecord, 'id' | 'payerId' | 'ownerId'>): string {
  return agent.ownerId ?? (agent.payerId || agent.id);
}

/** A payer's display name: a person's, or a workspace's (a workspace payer's id is a workspace id, not an agent). */
export async function payerName(
  id: string,
  lookups: { agent: (id: string) => Promise<{ name: string } | undefined>; workspace: (id: string) => Promise<{ name: string } | undefined> },
): Promise<string | undefined> {
  return (await lookups.agent(id))?.name ?? (await lookups.workspace(id))?.name;
}
