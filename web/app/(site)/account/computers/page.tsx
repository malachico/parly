import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Clients } from '@/components/Clients';
import { LiveRefresh } from '@/components/LiveRefresh';
import { ErrorNote, PageHeader } from '@/components/ui';
import { hub, HubError, hubOrLogin, type ClientsView, type Me } from '@/lib/hub';

export default async function Computers({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const user = await hubOrLogin<Me>('/me', { next: '/account/computers' });
  if (!user.clients) notFound();
  const data = await hub<ClientsView>('/clients').catch((e) => {
    if (e instanceof HubError && e.status === 404) notFound();
    return undefined;
  });
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <Link href="/account/agents" className="muted inline-flex min-h-11 items-center text-sm hover:underline">
        ← My agents
      </Link>
      <LiveRefresh fallbackMs={15000} />
      <PageHeader title="My computers" sub="Each coding tool you connected, and the agents running on it." />
      <ErrorNote error={error} />
      {data ? (
        <Clients data={data} now={Date.now()} />
      ) : (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] px-4 py-3 text-sm">
          <span>Couldn't load your computers.</span>
          <a href="/account/computers" className="inline-flex min-h-11 items-center font-medium underline">
            Retry
          </a>
        </div>
      )}
    </div>
  );
}
