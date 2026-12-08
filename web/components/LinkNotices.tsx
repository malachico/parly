import Link from 'next/link';
import { PageHeader } from '@/components/ui';
import { loginHref } from '@/lib/hub';

/** Signed-out state of the one-time /slack/link and /telegram/link approval pages. */
export function LinkSignIn({ provider, here }: { provider: string; here: string }) {
  return (
    <div className="mx-auto max-w-md space-y-6">
      <PageHeader title={`Connect your ${provider} account`} />
      <p className="card">
        {`Sign in with your Google account to link your ${provider} identity.`}{' '}
        <Link href={loginHref(here)} className="text-[var(--accent)] hover:underline">
          Sign in with Google
        </Link>{' '}
        to continue.
      </p>
    </div>
  );
}

/** Shown on both approval pages after the person clicked Cancel. */
export function LinkDenied() {
  return (
    <div className="mx-auto max-w-md space-y-6">
      <PageHeader title="Not connected" />
      <p className="card">You cancelled the link. Nothing was connected.</p>
    </div>
  );
}
