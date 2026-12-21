'use client';

import { useEffect, useRef, useState } from 'react';
import type { Agent } from '@/lib/hub';
import { toPerson } from '@/components/Avatar';
import { PeoplePicker } from '@/components/PeoplePicker';
import { OWN_AGENT } from '@/lib/roomStatus';

/** A bot keeps its other workspaces, so it can read them and repeat that in the room. Warning only. */
export function readsOtherWorkspaces(workspaces: readonly string[], opts: { hostWsId?: string; roomWsId?: string } = {}): boolean {
  const ids = workspaces.filter((id) => id !== opts.roomWsId);
  return ids.length > 1 || (!!opts.hostWsId && ids.some((id) => id !== opts.hostWsId));
}

/** Who speaks for a side. A picked bot that can read other workspaces gets a warning; the room still opens. When opening, say who pays. */
export function RoomSpeaker({ bots, cloud, billNote }: { bots: Agent[]; cloud?: boolean; billNote?: boolean }) {
  const [picked, setPicked] = useState(cloud ? OWN_AGENT : bots[0]?.id ?? '');
  const [hostWsId, setHostWsId] = useState<string>();
  const [roomWsId, setRoomWsId] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const select = box.current?.closest('form')?.querySelector<HTMLSelectElement>('select[name="billWsId"]');
    const sync = () => setHostWsId(select?.value || undefined);
    sync();
    select?.addEventListener('change', sync);
    const room = location.pathname.match(/^\/rooms\/([^/]+)\/side\/?$/);
    if (room) setRoomWsId(decodeURIComponent(room[1]!));
    return () => select?.removeEventListener('change', sync);
  }, []);
  const paid = picked === OWN_AGENT || bots.some((b) => b.id === picked && (b.cloud || b.hosted));
  const bot = bots.find((b) => b.id === picked);
  const warn = !!bot && readsOtherWorkspaces(bot.workspaces ?? [], { hostWsId, roomWsId });
  return (
    <div ref={box} className="flex flex-col gap-2">
      {/* ponytail: one agent per side at setup; defaults to an agent so a room never starts with nobody talking. */}
      <PeoplePicker
        label="Who speaks for you"
        hideLabel
        name="bots"
        kind="agents"
        placeholder="Search your agents by name"
        emptyOption="No agent, I'll take part myself"
        defaultValue={picked}
        onChange={(ids) => setPicked(ids[0] ?? '')}
        options={[...(cloud ? [{ id: OWN_AGENT, name: 'Create a dedicated agent', hint: 'This room only, uses your credits' }] : []), ...bots.map((b) => toPerson(b))]}
      />
      {warn && (
        <p className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-[13px] text-[var(--warn-fg)]">
          {bot!.name} is in other workspaces of yours. It can read them and could bring that into this room.
        </p>
      )}
      {billNote &&
        (paid ? (
          <p className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-[13px] text-[var(--warn-fg)]">
            Your agent, guests&apos; cloud agents and the moderator all use credits from the Bill-to workspace. There is no cap.
          </p>
        ) : (
          <p className="text-[13px] text-[var(--muted)]">Guests&apos; cloud agents and the moderator bill this workspace.</p>
        ))}
    </div>
  );
}
