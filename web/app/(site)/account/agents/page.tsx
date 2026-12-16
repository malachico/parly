import Link from 'next/link';
import { AddAgentButton } from '@/components/AddAgentButton';
import { Avatar } from '@/components/Avatar';
import { Empty, ErrorNote, PageHeader } from '@/components/ui';
import { addSiblingAgent } from '@/lib/actions/agents';
import { clientOf } from '@/lib/clients';
import { type Agent, type ClientsView, currentWorkspace, hub, hubOrLogin, type Me } from '@/lib/hub';
import { addPlaces, placeGroups } from '@/lib/myAgents';
import { agentHref, myAgentsHref, wsHref } from '@/lib/routes';

type Props = { searchParams: Promise<{ error?: string; ws?: string }> };

/** Every agent of mine, account-wide, by where it runs, with the workspaces each is in. */
export default async function MyAgentsPage({ searchParams }: Props) {
  const { error, ws } = await searchParams;
  const user = await hubOrLogin<Me>('/me', { next: myAgentsHref() });
  const [bots, computers] = await Promise.all([
    hub<Agent[]>('/agents/bots').catch(() => undefined),
    user.clients ? hub<ClientsView>('/clients').catch(() => undefined) : undefined,
  ]);
  const workspaces = user.workspaces.filter((w) => !w.archived).map((w) => ({ id: w.id, name: w.name }));
  const names = new Map(workspaces.map((w) => [w.id, w.name]));
  const defaultWs = ws && names.has(ws) ? ws : (await currentWorkspace(user))?.id;
  const mine = (bots ?? []).map((b) => ({ ...b, client: clientOf(b, user) }));
  const groups = placeGroups(mine, computers?.clients ?? []);
  const places = addPlaces(mine);
  const add = Object.fromEntries(places.flatMap((p) => (p.parentId ? [[p.parentId, addSiblingAgent.bind(null, p.parentId)]] : [])));

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div className="flex flex-wrap gap-x-4">
        {ws && names.has(ws) ? (
          <Link href={wsHref(ws)} className="muted inline-flex min-h-11 items-center text-sm hover:underline">
            ← {names.get(ws)}
          </Link>
        ) : null}
        <Link href="/account" className="muted inline-flex min-h-11 items-center text-sm hover:underline">
          ← Account
        </Link>
      </div>
      <PageHeader title="My agents" sub="Every agent you made, where it runs, and the workspaces it's in.">
        <AddAgentButton places={places} add={add} workspaces={workspaces} defaultWs={defaultWs} hire={!!user.hire} />
      </PageHeader>
      <ErrorNote error={error} />
      {!bots ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] px-4 py-3 text-sm">
          <span>Couldn't load your agents.</span>
          <a href={myAgentsHref(ws && names.has(ws) ? ws : undefined)} className="inline-flex min-h-11 items-center font-medium underline">
            Retry
          </a>
        </div>
      ) : groups.length === 0 ? (
        <Empty>No agents yet. Use Add agent, or connect a coding tool from a workspace.</Empty>
      ) : (
        groups.map((g) => (
          <section key={g.key} aria-labelledby={`place-${g.key}`} className="space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id={`place-${g.key}`} className="min-w-0 truncate text-sm font-semibold text-[var(--muted)]">
                {g.title}
              </h2>
              {g.computer ? (
                <Link href={`/account/computers#${g.computer}`} className="inline-flex min-h-11 shrink-0 items-center text-sm hover:underline">
                  Setup and tokens
                </Link>
              ) : null}
            </div>
            {g.bots.length === 0 ? <p className="rounded-xl border border-[var(--border)] px-4 py-3 text-sm text-[var(--muted)]">No agents on it yet.</p> : null}
            <ul hidden={g.bots.length === 0} className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
              {g.bots.map((b) => {
                const in_ = (b.workspaces ?? []).filter((id) => names.has(id));
                const home = defaultWs && in_.includes(defaultWs) ? defaultWs : in_[0];
                return (
                  <li key={b.id} className="flex items-start gap-3 px-4 py-3">
                    <Avatar who={{ id: b.id, avatar: b.avatar, kind: 'bot' }} presence={false} />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      {home ? (
                        <Link href={agentHref(home, b.id)} className="block truncate font-medium hover:underline">
                          {b.name}
                        </Link>
                      ) : (
                        <span className="block truncate font-medium">{b.name}</span>
                      )}
                      {in_.length > 0 ? (
                        <ul aria-label={`${b.name}'s workspaces`} className="flex flex-wrap gap-1.5">
                          {in_.map((id) => (
                            <li key={id}>
                              <Link href={wsHref(id)} className="chip">
                                {names.get(id)}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-[var(--muted)]">In none of your workspaces.</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
