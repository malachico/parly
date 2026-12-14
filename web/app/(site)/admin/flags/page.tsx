import { AdminNav } from '@/components/Admin';
import { PageHeader } from '@/components/ui';
import { adminSetFlag } from '@/lib/actions';
import { adminGet } from '@/lib/admin';
import { PendingButton } from '@/components/PendingButton';

export const metadata = { title: 'Admin · Flags' };

/** Feature flags: each switch applies hub-wide within about 15 seconds. */
export default async function AdminFlags() {
  const { flags } = await adminGet<{ flags: { key: string; description: string; on: boolean }[] }>('/admin/flags', '/admin/flags');
  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <PageHeader title="Admin" sub="Feature flags. A switch applies to the whole hub within about 15 seconds; off is today's behaviour." />
        <AdminNav current="/admin/flags" />
      </div>
      <ul className="list">
        {flags.map((f) => (
          <li key={f.key} className="flex items-center gap-3 px-4 py-2">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{f.key}</span>
              <span className="block text-xs text-[var(--muted)]">{f.description}</span>
            </span>
            <span className="text-xs text-[var(--muted)]">{f.on ? 'on' : 'off'}</span>
            <form action={adminSetFlag.bind(null, f.key, !f.on)}>
              <PendingButton className="btn-ghost min-h-9 w-20 px-3" aria-label={`Turn ${f.key} ${f.on ? 'off' : 'on'}`}>
                {f.on ? 'Turn off' : 'Turn on'}
              </PendingButton>
            </form>
          </li>
        ))}
      </ul>
    </div>
  );
}
