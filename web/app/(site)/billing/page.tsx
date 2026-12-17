import { ErrorNote, PageHeader } from '@/components/ui';
import { UseVoucherCard } from '@/components/Vouchers';
import { redeemWorkspaceVoucher } from '@/lib/actions/vouchers';
import { cookies } from 'next/headers';
import { WorkspaceBillingCard, WorkspaceTotals, type WorkspaceBillingRow } from '@/components/WorkspaceBillingCard';
import { hub, hubOrLogin, type Me, type WorkspaceBillingView } from '@/lib/hub';

type Props = { searchParams: Promise<{ error?: string }> };

export default async function Billing({ searchParams }: Props) {
  const [user, { error }] = await Promise.all([hubOrLogin<Me>('/me', { next: '/billing' }), searchParams]);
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
        <WorkspaceBillingCard key={w.id} workspace={w} company={view} me={{ id: user.id, email: user.email }} people={0} agents={0} cancelAt={cancelledWs === w.id ? cancelAt : undefined} />
      ))}
    </div>
  );
}
