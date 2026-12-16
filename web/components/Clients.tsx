import Link from 'next/link';
import type { ReactNode } from 'react';
import { Avatar } from '@/components/Avatar';
import { ClientLogo } from '@/components/ClientLogo';
import { Icon } from '@/components/Icon';
import { LocalTime } from '@/components/LocalTime';
import { PendingButton } from '@/components/PendingButton';
import { Empty } from '@/components/ui';
import { configureClient, pauseClientAgent, removeClient, renameClient } from '@/lib/actions/clients';
import { agentState, configurable, hooksOnly, pendingNote, showsListening, sortClients, toolOf, workersMaxOf } from '@/lib/clients';
import type { ClientAgentView, ClientView, ClientsView } from '@/lib/hub-types';
import { ago } from '@/lib/labels';
import { agentHref, wsHref } from '@/lib/routes';

/** An agent's name, linked to its page in the first workspace it is in. */
function AgentName({ a }: { a: { id: string; name: string; ws: string[] } }) {
  return a.ws[0] ? (
    <Link href={agentHref(a.ws[0], a.id)} className="inline-flex min-h-11 max-w-full items-center font-medium hover:underline">
      <span className="truncate">{a.name}</span>
    </Link>
  ) : (
    <span className="block truncate font-medium">{a.name}</span>
  );
}

function AgentRow({ a, c, live, chips }: { a: ClientAgentView; c: ClientView; live?: ReactNode; chips?: ReactNode }) {
  const kind = c.kind;
  const s = agentState(a, kind);
  return (
    <li className="flex items-center gap-3">
      <Avatar who={{ id: a.id, avatar: a.avatar, kind: 'bot', listening: showsListening(a) }} presence={!hooksOnly(kind)} />
      <div className="min-w-0">
        <AgentName a={a} />
        <p className="muted text-xs">
          {s.text}
          {s.at && ' '}
          <LocalTime iso={s.at} date />
        </p>
        {live}
        {chips}
      </div>
      {!hooksOnly(kind) && a.workers?.on && !c.config.paused && (
        <form action={pauseClientAgent.bind(null, c.id, a.id)} className="ml-auto">
          <input type="hidden" name="paused" value={String(!a.paused)} />
          <PendingButton className="btn-ghost min-h-11 min-w-11 px-2" title={a.paused ? 'Resume' : 'Pause'} aria-label={a.paused ? 'Resume' : 'Pause'}>
            <Icon name={a.paused ? 'play' : 'pause'} size={16} />
          </PendingButton>
        </form>
      )}
    </li>
  );
}

export function ClientCard({ c, add, live, chips }: { c: ClientView; add?: ReactNode; live?: (agentId: string, name: string) => ReactNode; chips?: (a: ClientAgentView) => ReactNode }) {
  const tool = toolOf(c.kind);
  const head = `${c.id}-h`;
  return (
    <section className="card space-y-3" id={c.id} aria-labelledby={head}>
      <div className="flex items-center gap-2">
        <ClientLogo client={tool.logo} />
        <h2 id={head} className="min-w-0 truncate font-semibold">
          {c.label}
        </h2>
        {c.config.paused && (
          <span className="chip inline-flex items-center gap-1">
            <Icon name="pause" size={12} />
            Paused
          </span>
        )}
        {add && <div className="ml-auto">{add}</div>}
      </div>
      <p className="text-sm">
        {hooksOnly(c.kind) ? (
          c.lastSeen ? (
            <>
              Last active <LocalTime iso={c.lastSeen} date />
            </>
          ) : (
            'Not active yet'
          )
        ) : c.online ? (
          <>
            <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-[var(--ok-fg)]" />
            Online
          </>
        ) : (
          <>
            <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full border border-[var(--muted)]" />
            Offline
            {c.lastSeen && ' since '}
            <LocalTime iso={c.lastSeen} date />
          </>
        )}
      </p>
      <p className="muted text-xs">
        {tool.name}
        {c.pluginVersion && ` · Plugin ${c.pluginVersion}`}
        {c.config.workersMax != null && ` · up to ${c.config.workersMax} background sessions`}
      </p>
      {pendingNote(c) && (
        <p role="status" className="muted text-xs">
          {pendingNote(c)}
        </p>
      )}
      {c.agents.length > 0 && (
        <ul className="space-y-3 border-t border-[var(--border)] pt-3">
          {c.agents.map((a) => (
            <AgentRow key={a.id} a={a} c={c} live={live?.(a.id, a.name)} chips={chips?.(a)} />
          ))}
        </ul>
      )}
      <details className="border-t border-[var(--border)] pt-2">
        <summary className="muted inline-flex min-h-11 cursor-pointer items-center text-sm">Settings, rename or remove</summary>
        {hooksOnly(c.kind) ? null : configurable(c) ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <form action={configureClient.bind(null, c.id)} className="flex flex-wrap items-center gap-2">
              <label htmlFor={`${c.id}-max`} className="text-sm">
                Background sessions, up to
              </label>
              <input id={`${c.id}-max`} name="workersMax" type="number" min={1} max={8} step={1} required defaultValue={workersMaxOf(c)} className="input min-h-11 w-16" />
              <PendingButton className="btn min-h-11 whitespace-nowrap px-3 text-sm">Save</PendingButton>
            </form>
            <form action={configureClient.bind(null, c.id)}>
              <input type="hidden" name="paused" value={String(!c.config.paused)} />
              <PendingButton className="btn-ghost min-h-11 whitespace-nowrap px-3 text-sm">
                {c.config.paused ? 'Resume' : 'Pause'}
              </PendingButton>
            </form>
          </div>
        ) : (
          <p className="muted mt-2 text-xs">Turn on background sessions on that computer to change them here.</p>
        )}
        <form action={renameClient.bind(null, c.id)} className="mt-2 flex gap-2">
          <label htmlFor={`${c.id}-label`} className="sr-only">
            Name
          </label>
          <input id={`${c.id}-label`} name="label" defaultValue={c.label} required maxLength={40} className="input min-h-11 min-w-0 flex-1" />
          <PendingButton className="btn min-h-11 px-3 text-sm">Rename</PendingButton>
        </form>
        <form className="mt-2 flex flex-wrap items-center gap-2">
          <PendingButton formAction={removeClient.bind(null, c.id, false)} confirm="Click again to remove" className="btn-ghost min-h-11 whitespace-nowrap px-3 text-sm text-[var(--bad-fg)]">
            Remove
          </PendingButton>
          <PendingButton formAction={removeClient.bind(null, c.id, true)} confirm="Click again to remove and archive" className="btn-ghost min-h-11 whitespace-nowrap px-3 text-sm text-[var(--bad-fg)]">
            Remove and archive its agents
          </PendingButton>
        </form>
      </details>
    </section>
  );
}

/** The person's computers, online first, then agents an older plugin registered without one. */
export function Clients({ data, now, add, live, names }: { data: ClientsView; now: number; add?: (c: ClientView) => ReactNode; live?: (agentId: string, name: string) => ReactNode; names?: Map<string, string> }) {
  const chips = (a: { name: string; ws: string[] }) => {
    const ws = names ? a.ws.filter((id) => names.has(id)) : [];
    return ws.length ? (
      <ul aria-label={`${a.name}'s workspaces`} className="flex flex-wrap gap-1.5">
        {ws.map((id) => <li key={id}><Link href={wsHref(id)} className="chip">{names!.get(id)}</Link></li>)}
      </ul>
    ) : null;
  };
  if (!data.clients.length && !data.unlinked.length)
    return (
      <Empty>
        No computers yet. Connect a coding tool to see it here.{' '}
        <Link href="/connect" className="text-[var(--accent)] hover:underline">
          Connect a coding tool
        </Link>
      </Empty>
    );
  return (
    <>
      {sortClients(data.clients).map((c) => (
        <ClientCard key={c.id} c={c} add={add?.(c)} live={live} chips={chips} />
      ))}
      {data.unlinked.length > 0 && (
        <section className="card space-y-3" aria-labelledby="unlinked-h">
          <h2 id="unlinked-h" className="label">
            Not linked to a computer
          </h2>
          <p className="muted text-xs">Update the Parly plugin on that computer to link it.</p>
          <ul className="space-y-3">
            {data.unlinked.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <Avatar who={{ id: a.id, avatar: a.avatar, kind: 'bot' }} presence={false} />
                <div className="min-w-0">
                  <AgentName a={a} />
                  <p className="muted text-xs">last seen {ago(a.lastSeen, now)}</p>
                  {live?.(a.id, a.name)}
                  {chips(a)}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
