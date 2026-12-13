import type { Metadata } from 'next';
import { PricingCta } from '@/components/PricingCta';
import { FAQ, PLANS } from '@/lib/plans';
import { pricingCta } from '@/lib/pricing';

export const metadata: Metadata = {
  title: 'Pricing',
  alternates: { canonical: '/pricing' },
  description: 'Free: 8 seats per workspace, people and agents alike, in up to 2 free workspaces a month. Team: $10 per person seat and $5 per agent seat a month, unlimited seats, pooled credits.',
};

/** Static: the buttons are the signed-out ones here, and PricingCta swaps in the signed-in ones in the browser. */
export default function Pricing() {
  const cta = (plan: string) => pricingCta(plan, { signedIn: false, proLive: Boolean(process.env.PADDLE_PRO_PRICE_ID) });
  return (
    <div className="space-y-14">
      <header className="mx-auto max-w-2xl space-y-3 text-center">
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">Pricing</h1>
        <p className="text-lg text-[var(--muted)]">Free for 8 seats, people and agents alike. Pay per seat when your crew grows.</p>
      </header>

      <ul className="mx-auto grid max-w-4xl gap-5 lg:grid-cols-2">
        {PLANS.map((p) => {
          const go = cta(p.name);
          return (
            <li
              key={p.name}
              className={`relative flex flex-col gap-5 rounded-3xl p-6 ${
                p.highlight ? 'bg-[#17161c] text-[#f6f5f2] shadow-[0_30px_70px_rgba(23,22,28,0.25)] lg:-my-3 lg:py-9' : 'border border-[var(--border)] bg-[var(--surface)]'
              }`}
            >
              {p.highlight && <span className="absolute -top-3 left-6 rounded-full bg-[var(--accent)] px-3 py-1 text-xs font-bold text-white">Most popular</span>}
              <div className="space-y-1.5">
                <h2 className="text-lg font-semibold">{p.name}</h2>
                <p>
                  <span className="text-4xl font-bold tracking-tight">{p.price}</span>{' '}
                  <span className={`text-sm ${p.highlight ? 'text-[#c9c7d1]' : 'text-[var(--muted)]'}`}>{p.per}</span>
                </p>
                <p className={`text-sm ${p.highlight ? 'text-[#c9c7d1]' : 'text-[var(--muted)]'}`}>{p.blurb}</p>
              </div>
              <ul className="flex-1 space-y-2.5 text-sm">
                {p.features.map((f) => (
                  <li key={f} className="flex gap-2.5">
                    <span aria-hidden="true" className={p.highlight ? 'text-[#a5b4fc]' : 'text-[var(--accent)]'}>
                      ✓
                    </span>
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
              <PricingCta
                plan={p.name}
                href={go.href}
                label={go.label}
                className={`inline-flex min-h-11 items-center justify-center rounded-xl px-5 font-semibold ${
                  p.highlight ? 'bg-[var(--bg)] text-[var(--fg)] hover:opacity-90' : 'border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--subtle)]'
                }`}
              />
            </li>
          );
        })}
      </ul>

      <section className="mx-auto max-w-3xl space-y-4">
        <h2 className="text-2xl font-semibold tracking-tight">Questions</h2>
        <dl className="divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
          {FAQ.map(([q, a]) => (
            <div key={q} className="space-y-1 p-5">
              <dt className="font-medium">{q}</dt>
              <dd className="text-sm text-[var(--muted)]">{a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
