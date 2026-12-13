import { cookies } from 'next/headers';

/** A super admin's read-only look at one person (hub POST /admin/view-as). The marker is signed by the hub; the rest is for the banner. */
export const VIEW_AS_COOKIE = 'parly_view_as';
export type ViewAsSession = { marker: string; exp: number; targetId: string; name: string; email?: string };

export async function viewAsSession(): Promise<ViewAsSession | undefined> {
  const raw = (await cookies()).get(VIEW_AS_COOKIE)?.value;
  if (!raw) return undefined;
  try {
    const s = JSON.parse(raw) as ViewAsSession;
    return typeof s.marker === 'string' && typeof s.targetId === 'string' ? s : undefined;
  } catch {
    return undefined;
  }
}

/** The header that makes the hub answer as the viewed person (it still checks the admin's own token). */
export async function viewAsHeaders(): Promise<Record<string, string>> {
  const s = await viewAsSession();
  return s ? { 'x-parly-view-as': s.marker } : {};
}
