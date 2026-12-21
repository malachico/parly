import type { Workspace } from '@/lib/hub';

// Plain module (not 'use client') so server components like CanvasHome can call menuWorkspace().
export type MenuWorkspace = {
  id: string;
  name: string;
  archived?: boolean;
  public?: boolean;
  /** The viewer owns this workspace (or is a co-owner). */
  owner?: boolean;
  /** The plan chip: 'free' or 'paid', and (owners only) credits left in dollars. */
  plan?: string;
  creditsLeftUsd?: number;
  /** A shared room: who's across the table, whether my side still needs setting up, and the app that opened it. */
  room?: { others: string[]; needsSetup: boolean; appId?: string; app?: { id: string; name: string; workspaceId: string }; host?: { lost?: string; workspaceId?: string; name?: string }; opener?: boolean; viewOnly?: boolean };
};

/** A workspace as the menu shows it. An app's room has the app's agents on both sides, and a host co-owner only views the room: nothing there for me to set up. */
export function menuWorkspace(w: Workspace): MenuWorkspace {
  return {
    id: w.id,
    name: w.name,
    archived: w.archived,
    ...(w.owner ? { owner: true } : {}),
    ...(w.participants?.plan ? { plan: w.participants.plan } : {}),
    ...(w.creditsLeftUsd !== undefined ? { creditsLeftUsd: w.creditsLeftUsd } : {}),
    ...(w.public || w.publicShowcase ? { public: true } : {}),
    ...(w.room ? { room: { others: w.room.sides.filter((s) => s.id !== w.room!.mySide?.id).map((s) => s.name), needsSetup: !w.room.mySide && !w.room.appId && !w.room.viewOnly, ...(w.room.appId ? { appId: w.room.appId } : {}), ...(w.room.app ? { app: w.room.app } : {}), ...(w.room.host ? { host: w.room.host } : {}), ...(w.room.opener ? { opener: true } : {}), ...(w.room.viewOnly ? { viewOnly: true } : {}) } } : {}),
  };
}

/** Hosted rooms sit under a host the viewer owns; every other room, including one with no host yet, is shared. */
export function groupRooms(spaces: MenuWorkspace[], rooms: MenuWorkspace[]): { hosted: Map<string, MenuWorkspace[]>; shared: MenuWorkspace[] } {
  const owned = new Set(spaces.filter((w) => w.owner && !w.room).map((w) => w.id));
  const hosted = new Map<string, MenuWorkspace[]>();
  const shared: MenuWorkspace[] = [];
  for (const room of rooms) {
    const hostId = room.room?.host?.workspaceId;
    if (hostId && owned.has(hostId)) hosted.set(hostId, [...(hosted.get(hostId) ?? []), room]);
    else shared.push(room);
  }
  return { hosted, shared };
}
