import type { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { agentOf, requireAgent } from '../lib/auth.js';
import { HubError } from '../lib/errors.js';
import { json } from './helpers.js';

/** Workspace billing routes (seat plans) at `/workspaces/:id/billing/*`. */
export function companiesRoutes(router: Router, hub: HubService): void {
  // ponytail: the old /companies/:id paths stay until the web app moves to /workspaces/:id/billing/*, then go
  /** Owner only, seat plans: the workspace's pay-as-you-go cap `{dollars}` (0 = none; never below what this period already billed). */
  router.put(
    ['/companies/:id/payg-cap', '/workspaces/:id/billing/payg-cap'],
    requireAgent,
    json(async (req) => {
      if (!hub.registry.plans) throw new HubError('not_found', 'Not found');
      // The cap is a workspace-payer setting: every workspace owner sets it (the workspace billing doc has no `owners`).
      const id = (await hub.registry.requireWorkspaceOwner(agentOf(req)!, String(req.params.id))).id;
      const dollars = (req.body ?? {}).dollars;
      await hub.billing.setPaygCap(id, dollars);
      return { companyId: id, paygCapDollars: dollars };
    }),
  );

  /** Owner only, seat plans: starts a workspace checkout; the reply is the custom_data Paddle.js must send (the webhook links only on a match). */
  router.post(
    ['/companies/:id/billing/checkout', '/workspaces/:id/billing/checkout'],
    requireAgent,
    json(async (req) => {
      if (!hub.registry.plans) throw new HubError('not_found', 'Not found');
      const id = (await hub.registry.requireWorkspaceOwner(agentOf(req)!, String(req.params.id))).id;
      return { customData: await hub.billing.store.startWsCheckout(id) };
    }),
  );

  /** Workspace owner only, seat plans: Paddle's portal for the workspace's subscription (cards, invoices). */
  router.post(
    ['/companies/:id/billing/portal', '/workspaces/:id/billing/portal'],
    requireAgent,
    json(async (req) => {
      const id = String(req.params.id);
      const wsOwner =
        hub.registry.plans &&
        ((await hub.billing.get(id)) as { kind?: string } | undefined)?.kind === 'workspace' &&
        (await hub.registry.requireWorkspaceOwner(agentOf(req)!, id).then(() => true, () => false));
      if (!wsOwner) throw new HubError('forbidden', "Only the workspace's owners manage its billing");
      return { url: await hub.billing.portalUrl(id) };
    }),
  );
}
