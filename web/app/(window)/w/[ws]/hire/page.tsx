import { notFound } from 'next/navigation';
import { BackToConversations } from '@/components/BackToConversations';
import { HireAgentForm } from '@/components/HireAgentDialog';
import { ErrorNote, PageHeader } from '@/components/ui';
import { UsageCard } from '@/components/UsageCard';
import { meOrLogin, workspaceBilling } from '@/lib/hub';
import { hireHref } from '@/lib/routes';
import { canvasBilling } from '@/lib/workspaceBilling';

type Props = {
  params: Promise<{ ws: string }>;
  searchParams: Promise<{ error?: string }>;
};

export default async function HireAgentPage({ params, searchParams }: Props) {
  const { ws } = await params;
  const { error } = await searchParams;
  const user = await meOrLogin();
  const workspace = user.workspaces.find((w) => w.id === ws);
  if (!workspace || !user.hire) notFound();
  const billing = workspace.owner ? await workspaceBilling(ws) : undefined;
  const state = billing && canvasBilling(billing);

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[var(--bg)]">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-7">
        <BackToConversations ws={ws} inset />
        <div className="mx-auto max-w-xl space-y-6">
          <PageHeader
            title="Hire an agent"
            sub={`Create a hosted agent with its own computer on Parly in ${workspace.name}.`}
          />
          <ErrorNote error={error} />
          <div className="card">
            <HireAgentForm workspaceId={workspace.id} workspaceName={workspace.name} back={hireHref(workspace.id)} />
          </div>
          {state && <UsageCard usage={{ used: state.used, period: billing.period, resetsAt: '' }} blocked={state.blockedBy === 'budget' ? undefined : state.blockedBy} payg={state.payg} />}
        </div>
      </div>
    </main>
  );
}
