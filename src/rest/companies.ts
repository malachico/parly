import type { Router } from 'express';
import type { HubService } from '../hub/hubService.js';
import { agentOf, requireAgent } from '../lib/auth.js';
import { HubError } from '../lib/errors.js';
import { json } from './helpers.js';

/** Workspace billing routes (COLLAB_GATE). The `/companies/:id` paths are kept for the web app; `:id` is a workspace. */
export function companiesRoutes(router: Router, hub: HubService): void {
  /** Owner only, COLLAB_GATE: the workspace's pay-as-you-go cap `{dollars}` (0 = none; never below what this period already billed). */
  router.put(
    '/companies/:id/payg-cap',
    requireAgent,
    json(async (req) => {
      if (!(hub.registry.collabGate && hub.registry.plans)) throw new HubError('not_found', 'Not found');
      // The cap is a workspace-payer setting: every workspace owner sets it (the workspace billing doc has no `owners`).
      const id = (await hub.registry.requireWorkspaceOwner(agentOf(req)!, String(req.params.id))).id;
      const dollars = (req.body ?? {}).dollars;
      await hub.billing.setPaygCap(id, dollars);
      return { companyId: id, paygCapDollars: dollars };
    }),
  );

  /** Owner only, COLLAB_GATE: starts a workspace checkout; the reply is the custom_data Paddle.js must send (the webhook links only on a match). */
  router.post(
    '/companies/:id/billing/checkout',
    requireAgent,
    json(async (req) => {
      if (!(hub.registry.collabGate && hub.registry.plans)) throw new HubError('not_found', 'Not found');
      const id = (await hub.registry.requireWorkspaceOwner(agentOf(req)!, String(req.params.id))).id;
      return { customData: await hub.billing.store.startWsCheckout(id) };
    }),
  );

  /** Workspace owner only, COLLAB_GATE: Paddle's portal for the workspace's subscription (cards, invoices). */
  router.post(
    '/companies/:id/billing/portal',
    requireAgent,
    json(async (req) => {
      const id = String(req.params.id);
      const wsOwner =
        hub.registry.collabGate &&
        ((await hub.billing.get(id)) as { kind?: string } | undefined)?.kind === 'workspace' &&
        (await hub.registry.requireWorkspaceOwner(agentOf(req)!, id).then(() => true, () => false));
      if (!wsOwner) throw new HubError('forbidden', "Only the workspace's owners manage its billing");
      return { url: await hub.billing.portalUrl(id) };
    }),
  );
}
