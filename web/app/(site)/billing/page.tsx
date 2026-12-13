import { ErrorNote, PageHeader } from '@/components/ui';
import { BillingCard, CompanyPool, StartTeam } from '@/components/BillingCard';
import { RedeemVoucherForm } from '@/components/Vouchers';
import { redeemCreditVoucher } from '@/lib/actions/vouchers';
import { UsageCard } from '@/components/UsageCard';
import { CompanyCard } from '@/components/CompanyCard';
import Link from 'next/link';
import { currentWorkspace, hub, hubOrLogin, myBilling, type CompanyInviteView, type CompanyView, type Me, type UsageAllowance } from '@/lib/hub';
import { wsHref } from '@/lib/routes';

type Props = { searchParams: Promise<{ error?: string; paid?: string; had?: string; pool?: string }> };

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
  const [user, { error, paid, had, pool: paidPool }, usage, billing, company, invites, spend] = await Promise.all([
    hubOrLogin<Me>('/me', { next: '/billing' }),
    searchParams,
    hub<UsageAllowance>('/me/usage').catch(() => undefined),
    myBilling().catch(() => undefined),
    hub<CompanyView | null>('/me/company').catch(() => null),
    hub<CompanyInviteView[]>('/me/company/invites').catch(() => []),
    hub<{ agents: AgentSpend[] }>('/me/spend').catch(() => ({ agents: [] })),
  ]);
  const ws = await currentWorkspace(user);
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageHeader
        title="Plan and billing"
        sub="Your monthly credits, cloud agent allowance, upgrades, and invoices."
      />
      <ErrorNote error={error} />
      <CompanyCard company={company} invites={invites} me={{ id: user.id, email: user.email }} />
      {billing?.billedTo && !billing.company && !company?.member && (
        <p role="status" className="rounded-lg bg-[var(--subtle)] px-3 py-2 text-sm">
          Billed to {billing.billedTo.name}: your agents use your company&apos;s credits.
        </p>
      )}
      {billing &&
        company?.owned.map((c) => (
          <CompanyPool key={c.id} company={c} billing={billing} me={{ id: user.id, email: user.email }} had={paid === 'pool' && paidPool === c.id ? had : undefined} team={paid === 'team' && paidPool === c.id} sellTeam={!user.seats} />
        ))}
      {/* Seat plans replace the legacy company Team; don't sell both. */}
      {billing && !user.seats && !billing.company && !company?.member && !company?.owned.length && (
        <StartTeam billing={billing} me={{ id: user.id, email: user.email, name: user.name }} />
      )}
      {billing ? (
        <BillingCard billing={billing} me={{ id: user.id, email: user.email }} paid={paid === 'pool' || paid === 'team' ? undefined : paid} had={had} />
      ) : (
        usage && <UsageCard usage={usage} />
      )}
      <SpendCard agents={spend.agents} />
      <RedeemVoucherForm action={redeemCreditVoucher} />
      {billing && <InviteCard referrals={billing.referrals ?? 0} ws={ws?.id} />}
    </div>
  );
}
