import type { AgentRecord } from '../registry/types.js';

/** A bot brought into a room keeps its other workspaces, so it can read them and repeat that in the room. Warning only: the join still succeeds. */
export function botWarnings(bots: Pick<AgentRecord, 'name' | 'workspaces'>[], roomWsId: string): string[] {
  return bots.flatMap((bot) => {
    const others = (bot.workspaces ?? []).filter((id) => id !== roomWsId).length;
    if (!others) return [];
    return [`${bot.name} is also in ${others} other workspace(s). It can read them and could bring what it reads into this room.`];
  });
}

/** Warnings for the bots a side just brought. Missing ids are skipped; the side was already checked. */
export async function warningsForBots(ids: string[], roomWsId: string, get: (id: string) => Promise<AgentRecord | undefined>): Promise<string[]> {
  const bots = (await Promise.all(ids.map((id) => get(id)))).filter((bot): bot is AgentRecord => !!bot);
  return botWarnings(bots, roomWsId);
}
