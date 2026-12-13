import type { HubService } from '../hub/hubService.js';
import { archiveLapsedOverCap } from '../registry/workspaces.js';

/** The /tick and per-instance sweep for seat charges (behind the collab gate). Never throws. */
export async function chargeSeats(hub: HubService): Promise<number> {
  if (!(hub.registry.collabGate && hub.registry.plans)) return 0;
  return hub.billing.chargeSeats(new Date(), (ids) => archiveLapsedOverCap(hub.registry, ids)).catch((err) => {
    console.error('seat charges failed', err);
    return 0;
  });
}
