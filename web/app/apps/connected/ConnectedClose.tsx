'use client';

import Link from 'next/link';
import { useEffect } from 'react';

export function ConnectedClose({ back }: { back: string }) {
  // A popup we opened closes; a tab the person opened themselves ignores this. Not gated on window.opener: a
  // sign-in page with Cross-Origin-Opener-Policy can cut that link while the window is still script-opened.
  useEffect(() => window.close(), []);
  return (
    <div className="flex flex-col items-center gap-3">
      <p className="text-base font-semibold">Connected. You can close this window.</p>
      <Link href={back} className="btn min-h-9 px-3 text-sm">
        Open the app
      </Link>
    </div>
  );
}
