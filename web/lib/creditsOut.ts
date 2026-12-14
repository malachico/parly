import { workspaceBillingHref } from './workspaceBilling';

/** The card a cloud agent attaches when it stops for credits (the hub's `CreditsOutCard`, src/llm/llm.ts). */
export interface CreditsOutData {
  cta: 'credits_out';
  who: string;
  reason: 'credits' | 'budget';
  action: 'upgrade' | 'topup' | 'budget';
  actors: string[];
  workspace?: true;
  /** A seat-plan workspace's own credits: its owners buy them in that workspace's section on /billing. */
  workspaceId?: string;
}

export function creditsOutOf(data: unknown[] | undefined): CreditsOutData | undefined {
  const d = data?.find((x): x is CreditsOutData => (x as CreditsOutData | null)?.cta === 'credits_out');
  return d && typeof d.who === 'string' && Array.isArray(d.actors) ? d : undefined;
}

const BUTTON = { upgrade: 'Get more credits', topup: 'Add credits', budget: 'Raise budget' } as const;

const PAUSED = 'Cloud agents paused until next month';

/** Where the button goes: the workspace's section on /billing, else the account's /billing (people and legacy company pools). */
function billingHref(d: CreditsOutData): string {
  return d.workspaceId ? workspaceBillingHref(d.workspaceId) : '/billing';
}

/**
 * What one viewer sees: everyone reads whose credits ran out; only the payer (or a pool's owners) gets the button.
 * Several people may share a thread, so others always see `who` by name; the payer reads "Your credits".
 */
export function creditsOutView(d: CreditsOutData, viewerId: string) {
  const can = d.actors.includes(viewerId);
  const title =
    d.reason === 'budget' ? `${d.who} reached its monthly budget` : can && !d.workspace ? 'Your credits ran out this month' : `${d.who}'s credits ran out this month`;
  if (can) return { title, detail: `${PAUSED}.`, button: { href: billingHref(d), label: BUTTON[d.action] } };
  const only = d.workspace ? `Only an owner of ${d.who} can ${d.reason === 'budget' ? 'raise it' : 'add credits'}.` : `Only ${d.who} can add credits.`;
  return { title, detail: `${PAUSED} · ${only}` };
}
