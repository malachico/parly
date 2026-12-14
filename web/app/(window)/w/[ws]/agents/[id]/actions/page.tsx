import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AgentActionsLog } from '@/components/AgentActionsLog';
import { AgentOwnerTabs } from '@/components/AgentOwnerTabs';
import { Avatar } from '@/components/Avatar';
import { BackToConversations } from '@/components/BackToConversations';
import { type AgentAction, actionsPath, parseActionFilters } from '@/lib/agentActions';
import { hub, HubError, me, type Agent } from '@/lib/hub';
import { agentHref } from '@/lib/routes';
import { viewAsSession } from '@/lib/viewAs';

type Props = { params: Promise<{ ws: string; id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/** An owner's log of everything one of their agents did: Parly tools, apps, cloud steps. Anyone else gets a 404. */
export default async function AgentActionsPage({ params, searchParams }: Props) {
  const { ws, id } = await params;
  const filters = parseActionFilters(await searchParams);
  const [user, agent, viewAs] = await Promise.all([
    me(),
    hub<Agent>(`/agents/${encodeURIComponent(id)}`).catch((err) => {
      if (err instanceof HubError && err.status === 404) notFound();
      throw err;
    }),
    viewAsSession(),
  ]);
  if (!user || agent.ownerId !== user.id) notFound();
  const first = await hub<{ actions: AgentAction[] }>(actionsPath(id, filters, { limit: 50 })).then(
    (r) => r.actions,
    (err) => {
      if (err instanceof HubError && err.status === 404) notFound();
      return null;
    },
  );

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg)]">
      <header className="sticky top-0 z-10 bg-[var(--surface)]">
        <div className="flex items-center gap-2 px-3 py-2 sm:gap-3 sm:px-7 sm:py-3">
          <BackToConversations ws={ws} />
          <Avatar who={agent} className="size-8 shrink-0 sm:size-9" />
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="truncate text-base font-semibold sm:text-lg">What {agent.name} did</h1>
            <span className="truncate text-[13px] text-[var(--muted)]">
              Your agent · last 90 days ·{' '}
              <Link href={agentHref(ws, agent.id)} className="hover:underline">
                profile
              </Link>
            </span>
          </div>
        </div>
        <AgentOwnerTabs ws={ws} id={id} current="actions" />
      </header>
      {viewAs && <p className="bg-[var(--warn-bg,var(--subtle))] px-3 py-2 text-center text-[13px] sm:px-7">Viewing as admin: this visit is logged</p>}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-7">
        <div className="mx-auto max-w-3xl">
          <AgentActionsLog key={JSON.stringify(filters)} agentId={id} name={agent.name} filters={filters} initial={first} />
        </div>
      </div>
    </main>
  );
}
