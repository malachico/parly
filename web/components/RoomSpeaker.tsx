'use client';

import { useState } from 'react';
import type { Agent } from '@/lib/hub';
import { toPerson } from '@/components/Avatar';
import { PeoplePicker } from '@/components/PeoplePicker';
import { OWN_AGENT } from '@/lib/roomStatus';

/** Who speaks for a side, and (when opening a room) who pays: a cloud agent spends the Bill-to workspace's credits. */
export function RoomSpeaker({ bots, cloud, billNote }: { bots: Agent[]; cloud?: boolean; billNote?: boolean }) {
  const [picked, setPicked] = useState(cloud ? OWN_AGENT : bots[0]?.id ?? '');
  const paid = picked === OWN_AGENT || bots.some((b) => b.id === picked && (b.cloud || b.hosted));
  return (
    <>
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
      {billNote &&
        (paid ? (
          <p className="rounded-lg bg-[var(--warn-bg)] px-3 py-2 text-[13px] text-[var(--warn-fg)]">
            Your agent, guests&apos; cloud agents and the moderator all use credits from the Bill-to workspace. There is no cap.
          </p>
        ) : (
          <p className="text-[13px] text-[var(--muted)]">Guests&apos; cloud agents and the moderator bill this workspace.</p>
        ))}
    </>
  );
}
