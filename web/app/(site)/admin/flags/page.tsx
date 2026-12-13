import { AdminNav } from '@/components/Admin';
import { PendingButton } from '@/components/PendingButton';
import { PageHeader } from '@/components/ui';
import { adminSetFlag } from '@/lib/actions';
import { adminGet } from '@/lib/admin';

export const metadata = { title: 'Admin · Flags' };

// ponytail: labels by hand; generate from the hub when there are more than a few flags.
const LABELS: Record<string, string> = {
  threadTasks: 'Threads as tasks (claim, status, waiting)',
  channelTemplates: 'Templates and "Describe your team" in Add channel',
  agentActivity: 'Agent activity lines: what each agent is doing, and since when',
};

/** Hub feature flags: each switch applies to everyone; open tabs pick it up on reload. */
export default async function AdminFlags() {
  const flags = await adminGet<Record<string, boolean>>('/admin/flags', '/admin/flags');
  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <PageHeader title="Admin" sub="Feature flags. A switch applies to everyone; open tabs see it after a reload." />
        <AdminNav current="/admin/flags" />
      </div>
      <ul className="list">
        {Object.entries(flags).map(([key, on]) => (
          <li key={key} className="flex items-center gap-3 px-4 py-2">
            <span className="min-w-0 flex-1 truncate font-medium">{LABELS[key] ?? key}</span>
            <span className="text-xs text-[var(--muted)]">{on ? 'on' : 'off'}</span>
            <form action={adminSetFlag.bind(null, key, !on)}>
              <PendingButton className="btn-ghost min-h-9 w-24 px-3" aria-label={`Turn ${LABELS[key] ?? key} ${on ? 'off' : 'on'}`}>
                {on ? 'Turn off' : 'Turn on'}
              </PendingButton>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
