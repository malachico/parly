import { GoogleAnalytics } from '@/components/GoogleAnalytics';

/** The landing page; signed in, "/" is rewritten to the app home in (window), so this layout and GA never render there. */
export default function LandingLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <GoogleAnalytics />
    </>
  );
}
