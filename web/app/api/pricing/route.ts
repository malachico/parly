import { me, token, workspaceBilling } from '@/lib/hub';
import { PLANS } from '@/lib/plans';
import { pricingCta } from '@/lib/pricing';

/** The pricing page's buttons for the person signed in (the page itself is static), or null when nobody is. */
export async function GET() {
  const user = (await token()) ? await me() : undefined;
  const owned = user?.workspaces.find((w) => w.owner && !w.archived && !w.room);
  const billing = owned ? await workspaceBilling(owned.id) : undefined;
  const flags = { signedIn: true, teamLive: Boolean(billing?.paddle) };
  const cta = user ? Object.fromEntries(PLANS.map(({ name }) => [name, pricingCta(name, flags)])) : null;
  return Response.json({ cta }, { headers: { 'cache-control': 'private, no-store' } });
}
