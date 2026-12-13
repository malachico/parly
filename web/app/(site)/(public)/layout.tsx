import { GoogleAnalytics } from '@/components/GoogleAnalytics';

/** The public pages (blog, docs, pricing, directory, legal): the only place GA runs, besides the landing page. */
export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <GoogleAnalytics />
    </>
  );
}
