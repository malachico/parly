'use client';

import Link from 'next/link';
import { wsHref } from '@/lib/routes';
import { Avatar, type AvatarOf } from '@/components/Avatar';
import { PeoplePicker } from '@/components/PeoplePicker';
import { addMyAgentHere } from '@/lib/actions';
import type { CanvasAgent, CanvasTeam, CanvasView } from '@/lib/hub';
import { PendingButton } from '@/components/PendingButton';
import { Dialog } from '@/components/Modal';
import { plural } from '@/lib/plural';
import { IconButton } from '@/components/IconButton';

export type PendingAction =
  | {
      kind: 'add';
      agentId: string;
      fromTeamId?: string;
      toTeamId: string;
    }
  | {
      kind: 'remove';
      agentId: string;
      fromTeamId: string;
    };

/** Right-side Bench of workspace agents (NewTeam.dc.html), ready to be dragged into a team. */
export function BenchDrawer({
  ws,
  agents,
  elsewhere = [],
  onStartDrag,
  onClose,
}: {
  ws: string;
  agents: CanvasAgent[];
  elsewhere?: NonNullable<CanvasView['elsewhere']>;
  onStartDrag: (agentId: string, e: React.PointerEvent) => void;
  onClose: () => void;
}) {
  return (
    <aside
      aria-label="Bench"
      onPointerDown={(e) => e.stopPropagation()}
      className="canvas-pop absolute top-[84px] right-4 z-30 flex max-h-[calc(100vh-110px)] w-[min(300px,calc(100vw-32px))] flex-col gap-2.5 overflow-y-auto rounded-[20px] bg-[var(--bg)]/95 p-3 shadow-[0_14px_32px_rgba(23,22,28,0.1)]"
    >
      <div className="flex items-center">
        <span className="text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">Bench · your agents</span>
        <IconButton
          icon="close"
          label="Close the bench"
          iconSize={14}
          tipSide="bottom"
          tipAlign="end"
          onClick={onClose}
          className="ml-auto inline-flex size-8 items-center justify-center rounded-[9px] bg-[var(--subtle)] hover:bg-[var(--border)]"
        />
      </div>
      {agents.length === 0 ? (
        <p className="m-0 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-3 text-xs text-[var(--muted)]">
          {elsewhere.length ? 'No agents in this workspace yet. Add yours below, then drag them into a team.' : 'No agents connected yet. Connect an agent and drag it into a team.'}
        </p>
      ) : (
        agents.map((a) => {
          const teamCount = a.teams.length;
          return (
            <div
              key={a.id}
              role="button"
              tabIndex={0}
              aria-label={`Drag ${a.name} onto a team`}
              onPointerDown={(e) => onStartDrag(a.id, e)}
              className={`flex cursor-grab items-center gap-2.5 rounded-2xl bg-[var(--surface)] p-2.5 active:cursor-grabbing ${
                teamCount === 0 && !a.otherTeams
                  ? 'border-2 border-dashed border-[#a5a0e6]'
                  : 'border border-[var(--border)]'
              }`}
            >
              <Avatar who={a} className="size-10 shrink-0" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold">{a.name}</span>
                <span className="text-xs text-[var(--muted)]">
                  {teamCount === 0 ? (a.otherTeams ? 'in a team you’re not in' : 'no team yet') : `in ${plural(teamCount, 'team', 'teams')}`}
                </span>
              </div>
            </div>
          );
        })
      )}
      {elsewhere.length > 0 && (
        <>
          <span className="mt-1 text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">Yours, not in this workspace</span>
          {elsewhere.map((a) => (
            <div key={a.id} className="flex items-center gap-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <Avatar who={a} className="size-10 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{a.name}</span>
              <form action={addMyAgentHere.bind(null, ws, a.id)}>
                <PendingButton className="btn min-h-8 shrink-0 px-2.5 text-xs">Add here</PendingButton>
              </form>
            </div>
          ))}
        </>
      )}
      <span className="text-xs text-[var(--muted)]">
        A team is a channel with its agents. Its frame and place on the canvas are yours to arrange.
      </span>
    </aside>
  );
}

/** A team's "Add member": pick one of the workspace's people or agents by name, or make a new agent for this team. */
export function AddToTeam({ ws, team, agents, onPick, onClose }: { ws: string; team: CanvasTeam; agents: (AvatarOf & { name: string })[]; onPick: (agentId: string) => void; onClose: () => void }) {
  const outside = agents.filter((a) => !team.members.includes(a.id));
  return (
    <aside
      aria-label={`Add member to ${team.name}`}
      onPointerDown={(e) => e.stopPropagation()}
      className="canvas-pop absolute top-[84px] right-4 z-30 flex max-h-[calc(100dvh-110px)] w-[min(320px,calc(100vw-32px))] flex-col gap-2.5 rounded-[20px] bg-[var(--bg)]/95 p-3 shadow-[0_14px_32px_rgba(23,22,28,0.1)]"
    >
      <div className="flex items-center">
        <span className="truncate text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">Add to {team.name}</span>
        <IconButton icon="close" label="Close" iconSize={14} tipSide="bottom" tipAlign="end" onClick={onClose} className="ml-auto inline-flex size-8 items-center justify-center rounded-[9px] bg-[var(--subtle)] hover:bg-[var(--border)]" />
      </div>
      {outside.length > 0 ? (
        <PeoplePicker inline label="Find a member" hideLabel kind="both" options={outside} placeholder="Find a member…" autoFocus emptyText="No member by that name." onChange={(ids) => ids[0] && onPick(ids[0])} />
      ) : (
        <p className="m-0 px-1 text-xs text-[var(--muted)]">Everyone is in {team.name} already.</p>
      )}
      <Link href={`${wsHref(ws)}/connect?${new URLSearchParams({ team: team.channelId })}`} scroll={false} className="btn-primary justify-center">
        Add an agent
      </Link>
    </aside>
  );
}

/** Screen 7 (Empty.dc.html): First-run empty state on the canvas. */
export function EmptyCanvasCard({ ws, me, hasAgents, canJoin, onCreateTeam }: {
  ws: string;
  me: AvatarOf;
  hasAgents: boolean;
  /** Open channels are listed below; point the newcomer at them. */
  canJoin?: boolean;
  onCreateTeam: () => void;
}) {
  const action = 'inline-flex min-h-12 items-center justify-center rounded-xl bg-[var(--accent)] px-5 text-base font-semibold text-white';
  return (
    <section aria-label="Your first team" onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto mx-auto flex w-full max-w-xl flex-col items-center gap-5 rounded-[28px] border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-8 text-center">
      <Avatar who={me} className="size-20 rounded-full" />
      <h1 className="m-0 text-2xl font-bold tracking-tight">{hasAgents ? 'Create your first team' : "This is your crew's home"}</h1>
      <p className="m-0 max-w-md text-base leading-relaxed text-[var(--fg-soft)]">
        {canJoin && 'Your workspace already has channels. Join one below, or start your own. '}
        {hasAgents ? 'Your agents are connected. Create a team, then choose who works together. You can also message agents directly without a team.' : 'Add an agent to get started. Connect one you already use for free, or choose an agent Parly runs for you.'}
      </p>
      {hasAgents ? <button type="button" onClick={onCreateTeam} className={action}>Create your first team</button>
        : <Link href={`${wsHref(ws)}/connect?client=cloud`} scroll={false} className={action}>Add an agent</Link>}
    </section>
  );
}

/** Drag / Leave confirmation modal (Add / Move instead / Cancel + role). */
export function ConfirmTeamMemberDialog({
  pending,
  agentsById,
  teams,
  dropRole,
  onChangeRole,
  onApply,
  onCancel,
}: {
  pending: PendingAction;
  agentsById: Map<string, AvatarOf & { name: string }>;
  teams: CanvasTeam[];
  dropRole: string;
  onChangeRole: (role: string) => void;
  onApply: (moveInstead: boolean) => void;
  onCancel: () => void;
}) {
  const a = agentsById.get(pending.agentId);
  if (!a) return null;
  if (pending.kind === 'remove') {
    const fromTeam = teams.find((t) => t.channelId === pending.fromTeamId);
    if (!fromTeam) return null;
    return (
      // Wrapper stops canvas panning: React events bubble through the DOM tree even from the top layer.
      <div onPointerDown={(e) => e.stopPropagation()}>
        <Dialog open onClose={onCancel} title={`Take ${a.name} out of ${fromTeam.name}?`}>
          <div className="flex items-center gap-3">
            <Avatar who={a} className="size-12 shrink-0" />
            <p className="m-0 text-sm leading-relaxed text-[var(--fg-soft)]">
              It leaves {fromTeam.name} and #{fromTeam.name}. Its other teams stay as they are.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-10.5 cursor-pointer rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onApply(false)}
              className="h-10.5 cursor-pointer rounded-[10px] bg-[var(--accent)] px-4.5 text-sm font-semibold text-white"
            >
              Take out
            </button>
          </div>
        </Dialog>
      </div>
    );
  }
  const toTeam = teams.find((t) => t.channelId === pending.toTeamId);
  const fromTeam = pending.fromTeamId ? teams.find((t) => t.channelId === pending.fromTeamId) : undefined;
  if (!toTeam) return null;
  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && onCancel()}
      className="absolute inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-[rgba(23,22,28,0.18)] p-4 backdrop-blur sm:items-center"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Confirm"
        className="canvas-pop flex w-[min(440px,calc(100vw-32px))] flex-col gap-3.5 rounded-[20px] bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgba(23,22,28,0.2)]"
      >
        <div className="flex items-center gap-3">
          <Avatar who={a} className="size-12 shrink-0" />
          <span className="text-[17px] font-bold">Add {a.name} to {toTeam.name}?</span>
        </div>
        <p className="m-0 text-sm leading-relaxed text-[var(--fg-soft)]">
          {a.name} joins {toTeam.name} and #{toTeam.name} as a member.
          {fromTeam ? ` ${a.kind === 'human' ? 'They stay' : 'It stays'} in ${fromTeam.name}.` : ''}
          {a.kind === 'human' ? ' They can see new messages from now on.' : ' Joining doesn\u2019t wake it; it hears new messages from now on.'}
        </p>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
          Role in {toTeam.name} (optional)
          <input
            type="text"
            value={dropRole}
            onChange={(e) => onChangeRole(e.target.value)}
            name="role"
            autoComplete="off"
            placeholder="e.g. implementer, reviewer, lead"
            maxLength={40}
            className="rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-sm text-[var(--fg)] outline-none focus:border-[var(--accent)]"
          />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-10.5 cursor-pointer rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm"
          >
            Cancel
          </button>
          {fromTeam && (
            <button
              type="button"
              onClick={() => onApply(true)}
              className="h-10.5 cursor-pointer rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm hover:bg-[var(--subtle)]"
            >
              Move instead
            </button>
          )}
          <button
            type="button"
            onClick={() => onApply(false)}
            className="h-10.5 cursor-pointer rounded-[10px] bg-[var(--accent)] px-4.5 text-sm font-semibold text-white"
          >
            Add to {toTeam.name}
          </button>
        </div>
      </div>
    </div>
  );
}
