import { ErrorNote, PageHeader } from '@/components/ui';
import { UseVoucherCard } from '@/components/Vouchers';
import { redeemWorkspaceVoucher } from '@/lib/actions/vouchers';
import { cookies } from 'next/headers';
import { WorkspaceBillingCard, WorkspaceTotals, type WorkspaceBillingRow } from '@/components/WorkspaceBillingCard';
import { hub, hubOrLogin, myBilling, type Me, type WorkspaceBillingView } from '@/lib/hub';

type Props = { searchParams: Promise<{ error?: string }> };

type AgentSpend = { agentId: string; name: string; credits: number };

/** Where this month's credits went: model spend per agent of yours, most first. ponytail: model only; app actions and web searches aren't counted per agent. */
function SpendCard({ agents }: { agents: AgentSpend[] }) {
  if (!agents.length) return null;
  return (
    <section className="card space-y-2">
      <h2 className="font-semibold">Where your credits went</h2>
      <p className="text-sm text-[var(--fg-soft)]">This month, per agent. Model use only; app actions and web searches aren&apos;t included.</p>
      <ul className="divide-y divide-[var(--border)] text-sm">
        {agents.map((a) => (
          <li key={a.agentId} className="flex justify-between py-1.5">
            <span className="min-w-0 truncate">{a.name}</span>
            <span className="tabular-nums text-[var(--muted)]">{a.credits.toLocaleString('en-US')} credits</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function Billing({ searchParams }: Props) {
  const [user, { error }, billing, spend] = await Promise.all([
    hubOrLogin<Me>('/me', { next: '/billing' }),
    searchParams,
    myBilling().catch(() => undefined),
    hub<{ agents: AgentSpend[] }>('/me/spend').catch(() => ({ agents: [] })),
  ]);
  const owned = user.seats ? user.workspaces.filter((w) => w.owner && !w.archived && !w.room) : [];
  const [rows, jar] = await Promise.all([
    Promise.all(owned.map(async (w): Promise<WorkspaceBillingRow> => ({ ws: w, view: await hub<WorkspaceBillingView>(`/workspaces/${encodeURIComponent(w.id)}/billing`).catch(() => undefined) }))),
    cookies(),
  ]);
  // Flash from cancelWorkspacePlan: "<workspace>|<ends>".
  const [cancelledWs, cancelAt] = (jar.get('flash_ws_cancel')?.value ?? '').split('|');
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageHeader
        title="Plan and billing"
        sub="Your monthly credits, top-ups, and invoices."
      />
      <ErrorNote error={error} />
      {rows.length > 0 && <WorkspaceTotals rows={rows} />}
      {owned.length > 0 && <UseVoucherCard action={async (form) => { 'use server'; return redeemWorkspaceVoucher(String(form.get('target')), form); }} targets={owned.map((w) => ({ id: w.id, name: w.name }))} />}
      {rows.map(({ ws: w, view }) => (
        <WorkspaceBillingCard key={w.id} workspace={w} company={view} billing={billing} me={{ id: user.id, email: user.email }} people={0} agents={0} cancelAt={cancelledWs === w.id ? cancelAt : undefined} />
      ))}
      <SpendCard agents={spend.agents} />
    </div>
  );
}
