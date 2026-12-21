import Link from 'next/link';
import { PendingButton } from '@/components/PendingButton';
import { rehostRoom } from '@/lib/actions';
import type { Me, Workspace } from '@/lib/hub';
import { wsHref } from '@/lib/routes';

const LOST: Record<string, string> = { none: "isn't set", archived: 'is archived', not_owner: 'is no longer yours', missing: 'is missing' };

export function RoomHostBanner({ me, workspace }: { me: Me; workspace: Workspace }) {
  const room = workspace.room!;
  const hosts = me.workspaces.filter((w) => w.owner && !w.archived && !w.room);
  return (
    <div className="shrink-0 border-b border-[var(--border)] bg-[var(--warn-bg)] px-4 py-2 text-[13px] text-[var(--warn-fg)]">
      {room.appId || room.app ? (
        <p>The app&apos;s workspace is unavailable, so agents are paused.</p>
      ) : !room.opener ? (
        <p>Agents are paused until the room&apos;s opener picks a new host workspace.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p>This room&apos;s host workspace {LOST[room.host?.lost ?? ''] ?? 'is unavailable'}. Agents are paused.</p>
          {hosts.length ? (
            <form action={rehostRoom.bind(null, workspace.id)} className="flex items-center gap-2">
              <select name="billWsId" className="input py-1" aria-label="New host workspace" required>
                {hosts.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              <PendingButton className="btn-primary">Host here</PendingButton>
            </form>
          ) : (
            <p><Link href={`${wsHref(workspace.id)}?workspace=new`} className="underline">Create a workspace</Link>, then come back here to pick it as host.</p>
          )}
        </div>
      )}
    </div>
  );
}
