import { HUB_FETCH_TIMEOUT_MS, HUB_URL, token } from '@/lib/hub';
import { viewAsHeaders } from '@/lib/viewAs';

export const dynamic = 'force-dynamic';

/** The hub's GET /conversations for one workspace (what the canvas counts unread from), with the person's token added here. */
export async function GET(req: Request) {
  const t = await token();
  if (!t) return Response.json({ error: 'Not signed in' }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const workspace = params.get('workspace') ?? '';
  // `?unread=1`: only conversations with something unread (what the canvas opens with); else the full recent list (⌘K).
  const path = params.get('unread') ? '/conversations/unread' : '/conversations';
  const res = await fetch(`${HUB_URL}${path}?${new URLSearchParams({ limit: '100', workspace })}`, {
    headers: { authorization: `Bearer ${t}`, ...(await viewAsHeaders()) },
    cache: 'no-store',
    signal: AbortSignal.timeout(HUB_FETCH_TIMEOUT_MS),
  }).catch(() => undefined);
  if (!res) return Response.json({ error: 'Hub unreachable' }, { status: 502 });
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
}
