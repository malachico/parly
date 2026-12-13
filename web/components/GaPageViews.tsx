'use client';
import { usePathname } from 'next/navigation';
import { useLayoutEffect } from 'react';

declare global {
  interface Window {
    dataLayer?: unknown[];
    [key: `ga-disable-${string}`]: boolean;
  }
}

/** gtag's standard queue: gtag.js reads the arguments objects off dataLayer, so calls made before it loads still count. */
function gtag(..._args: unknown[]) {
  window.dataLayer = window.dataLayer || [];
  // biome-ignore lint/complexity/noArguments: gtag.js expects the arguments object itself, not an array.
  window.dataLayer.push(arguments);
}

let configured = false;

/** One page_view per public page. Mounted only by the public layouts; leaving them (into the app) turns on GA's kill switch so nothing more is sent. */
// ponytail: enhanced-measurement history page views must also be off on the GA stream (see .env.example); the kill switch is the second line.
export function GaPageViews({ id }: { id: string }) {
  const path = usePathname();
  // biome-ignore lint/correctness/useExhaustiveDependencies: path is the trigger, one page_view per navigation.
  useLayoutEffect(() => {
    window[`ga-disable-${id}`] = false;
    if (!configured) {
      configured = true;
      gtag('js', new Date());
      gtag('config', id, { send_page_view: false });
    }
    gtag('event', 'page_view', { page_location: location.href, page_title: document.title });
    return () => {
      window[`ga-disable-${id}`] = true;
    };
  }, [id, path]);
  return null;
}
