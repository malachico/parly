import { headers } from 'next/headers';
import Script from 'next/script';
import { GaPageViews } from './GaPageViews';

/** GA4 for the public pages only; render it from their layouts, never the root, so the app's paths and titles never load gtag. Unset or malformed GA_MEASUREMENT_ID = nothing. */
export async function GoogleAnalytics() {
  const id = process.env.GA_MEASUREMENT_ID;
  if (!id || !/^G-[A-Z0-9]+$/.test(id)) return null;
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <>
      <Script src={`https://www.googletagmanager.com/gtag/js?id=${id}`} nonce={nonce} strategy="afterInteractive" />
      <GaPageViews id={id} />
    </>
  );
}
