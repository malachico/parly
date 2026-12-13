import { AdminNav } from '@/components/Admin';
import { CreateVoucherForm, DisableVoucherButton } from '@/components/Vouchers';
import { PageHeader } from '@/components/ui';
import { adminGet } from '@/lib/admin';
import { createCreditVoucher, disableCreditVoucher } from '@/lib/actions/vouchers';
import type { CreditVoucher } from '@/lib/vouchers';

export default async function Vouchers() {
  const { vouchers } = await adminGet<{ vouchers: CreditVoucher[] }>('/admin/vouchers', '/admin/vouchers');
  return <div className="space-y-6">
    <PageHeader title="Vouchers" sub="Grant usage credits or free months with a code, an optional redeem-by date and a use limit." />
    <AdminNav current="/admin/vouchers" />
    <CreateVoucherForm action={createCreditVoucher} />
    <section className="space-y-3"><h2 className="font-semibold">Latest 100 vouchers</h2>
      {!vouchers.length && <p className="text-sm text-[var(--muted)]">No vouchers yet.</p>}
      <ul className="space-y-3">{vouchers.map((v) => {
        const expired = v.redeemBefore <= new Date().toISOString();
        const status = !v.active ? 'Disabled' : expired ? 'Expired' : v.usedCount >= v.maxUses ? 'Full' : 'Active';
        return <li key={v.code} className="card flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1"><h3 className="break-all font-mono font-semibold">{v.code}</h3><p className="text-sm">{v.kind === 'comp' ? `${v.months} free month${v.months === 1 ? '' : 's'}` : `+${v.credits.toLocaleString()} credits`} · {v.usedCount} / {v.maxUses} used · {Math.max(0, v.maxUses - v.usedCount)} remaining</p><p className="text-xs text-[var(--muted)]">{v.redeemBefore.startsWith('9999') ? 'No expiry' : `Redeem by ${new Date(Date.parse(v.redeemBefore) - 1).toISOString().slice(0, 10)} (end of day UTC)`} · {status}{v.note ? ` · ${v.note}` : ''}</p></div>
          {v.active && <DisableVoucherButton action={disableCreditVoucher.bind(null, v.code)} />}
        </li>;
      })}</ul>
    </section>
  </div>;
}
