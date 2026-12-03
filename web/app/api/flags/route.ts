import { hub } from '@/lib/hub';

export const dynamic = 'force-dynamic';

/** The hub's feature flags for the signed-in person (GET /flags); all off when that can't be read. */
export async function GET() {
  const flags = await hub<{ agentStatus?: boolean }>('/flags').catch(() => ({}));
  return Response.json(flags);
}
