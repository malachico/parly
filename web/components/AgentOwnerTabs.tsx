import Link from 'next/link';
import { agentHref, botActionsHref, botActivityHref } from '@/lib/routes';

const TAB = (on: boolean) =>
  `inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium ${on ? 'border-[var(--accent)] text-[var(--fg)]' : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'}`;

/** Overview · Conversations · Actions: an owner's views of one of their agents. */
export function AgentOwnerTabs({ ws, id, current }: { ws: string; id: string; current: 'overview' | 'conversations' | 'actions' }) {
  const tabs = [
    { key: 'overview', label: 'Overview', href: agentHref(ws, id) },
    { key: 'conversations', label: 'Conversations', href: botActivityHref(ws, id) },
    { key: 'actions', label: 'Actions', href: botActionsHref(ws, id) },
  ] as const;
  return (
    <nav aria-label="Agent views" className="flex gap-1 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-7">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} prefetch={false} aria-current={current === t.key ? 'page' : undefined} className={TAB(current === t.key)}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
