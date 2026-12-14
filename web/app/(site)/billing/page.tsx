import { ErrorNote, PageHeader } from '@/components/ui';
import { BillingCard } from '@/components/BillingCard';
import { UseVoucherCard } from '@/components/Vouchers';
import { redeemVoucher } from '@/lib/actions/vouchers';
import { UsageCard } from '@/components/UsageCard';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { WorkspaceBillingCard, WorkspaceTotals, type WorkspaceBillingRow } from '@/components/WorkspaceBillingCard';
import { currentWorkspace, hub, hubOrLogin, myBilling, type Me, type UsageAllowance, type WorkspaceBillingView } from '@/lib/hub';
import { wsHref } from '@/lib/routes';

type Props = { searchParams: Promise<{ error?: string; paid?: string; had?: string }> };

/** Credits for bringing people in: invite them to your workspace; once their agent answers them, you both get 100. */
function InviteCard({ referrals, ws }: { referrals: number; ws?: string }) {
  return (
    <section id="invite" className="card scroll-mt-4 space-y-2">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 font-semibold">Invite teammates, get credits</h2>
        <span className="text-xs text-[var(--muted)]">{Math.min(referrals, 10)} of 10</span>
      </div>
      <p className="text-sm text-[var(--fg-soft)]">
        Invite someone new to your workspace. Once one of their agents answers them, you both get 100 credits, kept until you use them.
      </p>
      {ws && referrals < 10 && (
        <Link href={wsHref(ws, { panel: 'workspace' })} className="btn-primary inline-flex">
          Invite someone
        </Link>
      )}
    </section>
  );
}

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
  const [user, { error, paid, had }, usage, billing, spend] = await Promise.all([
    hubOrLogin<Me>('/me', { next: '/billing' }),
    searchParams,
    hub<UsageAllowance>('/me/usage').catch(() => undefined),
    myBilling().catch(() => undefined),
    hub<{ agents: AgentSpend[] }>('/me/spend').catch(() => ({ agents: [] })),
  ]);
  const ws = await currentWorkspace(user);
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
        sub="Your monthly credits, cloud agent allowance, upgrades, and invoices."
      />
      <ErrorNote error={error} />
      {rows.length > 0 && <WorkspaceTotals rows={rows} />}
      <UseVoucherCard action={redeemVoucher} targets={[...owned.map((w) => ({ id: w.id, name: w.name })), { id: 'me', name: 'Your account' }]} />
      {rows.map(({ ws: w, view }) => (
        <WorkspaceBillingCard key={w.id} workspace={w} company={view} billing={billing} me={{ id: user.id, email: user.email }} people={0} agents={0} cancelAt={cancelledWs === w.id ? cancelAt : undefined} />
      ))}
      {rows.length > 0 && <h2 id="me" className="label scroll-mt-4 pt-2">Your account</h2>}
      {billing ? (
        <BillingCard billing={billing} me={{ id: user.id, email: user.email }} paid={paid === 'topup' ? paid : undefined} had={had} />
      ) : (
        usage && <UsageCard usage={usage} />
      )}
      <SpendCard agents={spend.agents} />
      {billing && <InviteCard referrals={billing.referrals ?? 0} ws={ws?.id} />}
    </div>
  );
}
