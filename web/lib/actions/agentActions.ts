'use server';

import { hub } from '../hub';
import { type ActionFilters, type AgentAction, actionsPath } from '../agentActions';

/** A page of an owned bot's actions, for the Actions tab's polling and "Load older". Errors come back as `error`, so the tab can say so. */
export async function listAgentActions(agentId: string, filters: ActionFilters, page: { before?: string; beforeId?: string; after?: string; limit?: number }): Promise<{ actions: AgentAction[] } | { error: true }> {
  try {
    return await hub<{ actions: AgentAction[] }>(actionsPath(agentId, filters, page));
  } catch {
    return { error: true };
  }
}
