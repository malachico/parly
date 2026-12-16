import { redirect } from 'next/navigation';
import { myAgentsHref } from '@/lib/routes';

/** The old per-workspace "What are my agents doing": My agents is account-wide now, at /account/agents. */
export default async function OldMyAgents({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  redirect(myAgentsHref(ws));
}
