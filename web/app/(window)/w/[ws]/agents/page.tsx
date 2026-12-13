import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { AvatarOf } from '@/components/Avatar';
import { BackToConversations } from '@/components/BackToConversations';
import { EscClose } from '@/components/EscClose';
import { MyAgents } from '@/components/MyAgents';
import { Empty, PageHeader } from '@/components/ui';
import { agentActivityEnabled } from '@/lib/actions/workspaces';
import { type Agent, hub, meOrLogin } from '@/lib/hub';
import type { AgentActivityRow } from '@/lib/myAgents';
import { hireHref, myAgentsHref, wsHref } from '@/lib/routes';

type Props = { params: Promise<{ ws: string }> };

/** #861 B4, "What are my agents doing": every agent in the workspace, working first. Behind the agentActivity flag. */
export default async function MyAgentsPage({ params }: Props) {
  const { ws } = await params;
  const [user, on] = await Promise.all([meOrLogin(), agentActivityEnabled()]);
  const workspace = user.workspaces.find((w) => w.id === ws);
  if (!workspace || !on) notFound();

  const q = `workspace=${encodeURIComponent(ws)}`;
  const [activity, agents] = await Promise.all([
    hub<{ agents: AgentActivityRow[] }>(`/agents/activity?${q}`).catch(() => undefined),
    hub<Agent[]>(`/agents?${q}`).catch(() => [] as Agent[]),
  ]);
  const people: Record<string, AvatarOf & { name: string }> = Object.fromEntries(agents.map((a) => [a.id, { id: a.id, name: a.name, avatar: a.avatar, kind: a.kind }]));

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg)]">
      <EscClose href={wsHref(ws)} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-7">
        <BackToConversations ws={ws} inset />
        <div className="mx-auto max-w-xl space-y-6">
          <PageHeader title="What are my agents doing" sub={`Every agent in ${workspace.name}: what it's working on, or when it was last seen.`} />
          {!activity ? (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] px-4 py-3 text-sm">
              <span>Couldn't load agent activity.</span>
              <a href={myAgentsHref(ws)} className="font-medium underline">
                Retry
              </a>
            </div>
          ) : activity.agents.length === 0 ? (
            <Empty>
              No agents in this workspace yet.
              {user.hire && (
                <>
                  {' '}
                  <Link href={hireHref(ws)} className="font-medium underline">
                    Hire an agent
                  </Link>
                </>
              )}
            </Empty>
          ) : (
            <MyAgents ws={ws} meId={user.id} rows={activity.agents} people={people} />
          )}
        </div>
      </div>
    </main>
  );
}
