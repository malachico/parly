import { ConnectedClose } from './ConnectedClose';

/** Where an app's sign-in comes back to. In the new team dialog's popup it closes itself (the dialog then shows ✓); opened any other way, it says so and links to the app. */
export default async function AppConnected({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <main className="flex h-dvh items-center justify-center bg-[var(--bg)] p-6 text-center">
      <ConnectedClose back={sameSitePath(next)} />
    </main>
  );
}

/** Only a path on this site: parse it the way a browser would (which drops tabs/newlines, treats \\ as / and resolves dot segments) and keep it only if it stays on our origin. */
function sameSitePath(next: string | undefined): string {
  const base = 'https://same.invalid';
  try {
    const u = new URL(next ?? '/', base);
    // A dot segment can normalize to a leading `//` (`/.//evil.com`), which is protocol-relative again.
    return u.origin === base && !u.pathname.startsWith('//') ? u.pathname + u.search + u.hash : '/';
  } catch {
    return '/';
  }
}
