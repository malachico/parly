import Link from 'next/link';
import { AddAgentButton, WORKERS_HINT } from '@/components/AddAgentButton';
import { Avatar } from '@/components/Avatar';
import { Clients } from '@/components/Clients';
import { Icon } from '@/components/Icon';
import { LiveRefresh } from '@/components/LiveRefresh';
import { Empty, ErrorNote, PageHeader } from '@/components/ui';
import { addSiblingAgent } from '@/lib/actions/agents';
import { clientOf, hooksOnly } from '@/lib/clients';
import { type Agent, type ClientView, type ClientsView, currentWorkspace, hub, hubOrLogin, type Me } from '@/lib/hub';
import { formatActivityLine } from '@/lib/activityLine';
import { type AgentActivityRow, addPlaces, asActivity, leadItem, liveHref, placeGroups, whereOf } from '@/lib/myAgents';
import { agentHref, hireHref, myAgentsHref, wsHref } from '@/lib/routes';

type Props = { searchParams: Promise<{ error?: string; ws?: string }> };

/** Every agent of mine, account-wide: computers (as cards) and cloud agents, each with what it's doing now. */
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
  const now = Date.now();
  const mine = (bots ?? []).map((b) => ({ ...b, client: clientOf(b, user) }));
  const groups = placeGroups(mine, computers?.clients ?? []);
  const places = addPlaces(mine);
  const activity = await Promise.all(
    workspaces.map((w) =>
      hub<{ agents: AgentActivityRow[] }>(`/agents/activity?workspace=${encodeURIComponent(w.id)}`)
        .then(({ agents }) => agents.map((row) => ({ row, ws: w.id })))
        .catch((e) => (console.error('agents/activity', w.id, e), [])),
    ),
  );
  // ponytail: one /agents/activity call per workspace; the last workspace reporting activity wins. Upgrade: live on /agents/bots.
  const rows = new Map<string, { row: AgentActivityRow; ws: string }>();
  for (const r of activity.flat()) if (!rows.has(r.row.agentId) || leadItem(r.row, now)) rows.set(r.row.agentId, r);
  const live = (agentId: string, name: string) => {
    const r = rows.get(agentId);
    const i = r && leadItem(r.row, now);
    if (!r || !i) return <p className="muted truncate text-xs">Not working on anything</p>;
    const href = liveHref(r.ws, agentId, user.id, i);
    const text = <>● {formatActivityLine(asActivity(agentId, i), name, { now, max: 70, private: !!i.private }).text}{whereOf(i) ? ` · ${whereOf(i)}` : ''}</>;
    return <p className="truncate text-xs text-[var(--accent)]">{href ? <Link href={href} className="hover:underline">{text}</Link> : text}</p>;
  };
  const noWorkers = (
    <button type="button" disabled title={WORKERS_HINT} aria-label="Add agent" className="btn-ghost inline-flex min-h-11 min-w-11 items-center justify-center opacity-50">
      <Icon name="bot-plus" />
    </button>
  );
  const addOn = (c: ClientView) => {
    const p = places.find((x) => x.key === `client:${c.id}`);
    if (!p) return hooksOnly(c.kind) ? null : noWorkers;
    if (!p.parentId) return noWorkers;
    return <AddAgentButton places={[p]} add={{ [p.parentId]: addSiblingAgent.bind(null, p.parentId) }} workspaces={workspaces} defaultWs={defaultWs} hire={!!user.hire} />;
  };
  // Agents already shown on a computer card (or as unlinked) don't repeat below.
  const onCards = new Set([...(computers?.unlinked ?? []).map((a) => a.id), ...(computers?.clients ?? []).flatMap((c) => c.agents.map((a) => a.id))]);
  const rest = (computers ? groups.filter((g) => !g.key.startsWith('client:')) : groups)
    .map((g) => ({ ...g, bots: g.bots.filter((b) => !onCards.has(b.id)) }))
    .filter((g) => g.bots.length > 0 || g.key.startsWith('client:'));
  if (user.hire && defaultWs && !rest.some((g) => g.key === 'cloud')) rest.push({ key: 'cloud', title: 'Parly cloud', bots: [] });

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
      <LiveRefresh fallbackMs={15000} />
      <PageHeader title="My agents" sub="Every agent you made, where it runs, and what it's doing now." />
      <ErrorNote error={error} />
      {!bots ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] px-4 py-3 text-sm">
          <span>Couldn't load your agents.</span>
          <a href={myAgentsHref(ws && names.has(ws) ? ws : undefined)} className="inline-flex min-h-11 items-center font-medium underline">
            Retry
          </a>
        </div>
      ) : groups.length === 0 && !computers?.unlinked.length ? (
        <Empty>
          No agents yet.{' '}
          <Link href="/connect" className="text-[var(--accent)] hover:underline">
            Connect a coding tool
          </Link>
          {defaultWs && user.hire ? (
            <>
              {' or '}
              <Link href={hireHref(defaultWs)} className="text-[var(--accent)] hover:underline">
                add a cloud agent
              </Link>
              .
            </>
          ) : (
            '.'
          )}
        </Empty>
      ) : (
        <>
        {computers && <Clients data={computers} now={now} add={addOn} live={live} names={names} />}
        {rest.map((g) => (
          <section key={g.key} aria-labelledby={`place-${g.key}`} className="space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id={`place-${g.key}`} className="min-w-0 truncate text-sm font-semibold text-[var(--muted)]">
                {g.title}
              </h2>
              {g.key === 'cloud' && user.hire && defaultWs ? (
                <Link href={hireHref(defaultWs)} title="Add agent" aria-label="Add agent" className="btn-ghost inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center">
                  <Icon name="bot-plus" />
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
                      {live(b.id, b.name)}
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
        ))}
        </>
      )}
    </div>
  );
}
