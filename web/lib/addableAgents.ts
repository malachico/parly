import type { Agent } from './hub-types';

/**
 * The bots a member may add to workspace `ws` from its panel: their own and public ones. `/agents` also returns other
 * people's bots from workspaces we share; those aren't the caller's to add elsewhere.
 */
export function addableAgents(visible: Agent[], meId: string, ws: string): Agent[] {
  return visible.filter((a) => a.kind !== 'human' && !a.archived && !a.workspaces.includes(ws) && (a.ownerId === meId || a.public));
}
