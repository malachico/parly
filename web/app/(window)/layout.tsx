import { LiveRefresh } from '@/components/LiveRefresh';
import { ReadOnlyView, ViewAsForm } from '@/components/ReadOnlyView';
import { VisibleViewport } from '@/components/VisibleViewport';
import { exitViewAs } from '@/lib/actions';
import { token } from '@/lib/hub';
import { viewAsSession } from '@/lib/viewAs';

/**
 * The chat window's shell. Each workspace (/w/<id>) adds its rail of channels and direct messages,
 * and the open conversation beside it; phones show one at a time.
 */
export default async function WindowLayout({ children }: { children: React.ReactNode }) {
  const viewAs = await viewAsSession();
  if (viewAs && viewAs.exp <= Date.now())
    return (
      <main className="grid h-dvh place-items-center p-6">
        <ViewAsForm action={exitViewAs} className="card space-y-3 text-center">
          <h1 className="label">View expired</h1>
          <p className="muted">The read-only view of {viewAs.name} has ended.</p>
          <button type="submit" className="btn">
            Back to admin
          </button>
        </ViewAsForm>
      </main>
    );
  return (
    // The visible screen's height (VisibleViewport): with a phone keyboard open, that's what's above it.
    <div className={`app-shell relative flex h-[var(--app-h,100dvh)] min-h-0 overflow-clip${viewAs ? ' flex-col' : ''}`}>
      <VisibleViewport />
      {viewAs && (
        <ViewAsForm action={exitViewAs} className="flex shrink-0 items-center justify-between gap-3 bg-amber-200 px-4 py-1.5 text-sm text-amber-950">
          <span>
            Read-only admin view of <strong>{viewAs.name}</strong>
            {viewAs.email && ` (${viewAs.email})`}
          </span>
          <button type="submit" className="underline">
            Exit
          </button>
        </ViewAsForm>
      )}
      {/* Signed out (on the way to /login) there's nothing live to follow; an admin view has no stream. */}
      {(await token()) && !viewAs && <LiveRefresh />}
      {viewAs ? (
        <div className="relative flex min-h-0 min-w-0 flex-1 overflow-clip">
          <ReadOnlyView>{children}</ReadOnlyView>
        </div>
      ) : (
        <div className="relative flex h-full min-w-0 flex-1 overflow-clip">{children}</div>
      )}
    </div>
  );
}
