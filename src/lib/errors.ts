type HubErrorCode = 'invalid' | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'unsupported' | 'unavailable' | 'rate_limited' | 'plan_limit';

/** Transport-neutral error; the A2A, MCP and REST layers each map it to their own error shape. */
export class HubError extends Error {
  constructor(
    readonly code: HubErrorCode,
    message: string,
    // Internal-only upstream detail for catch-site decisions; never mapped to agent-facing responses (only `message`/`code` are).
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'HubError';
  }
}

export const HTTP_STATUS_FOR: Record<HubErrorCode, number> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unsupported: 501,
  /** An upstream agent could not be reached. */
  unavailable: 502,
  rate_limited: 429,
  plan_limit: 402,
};

/** Why a 'collaborators' refusal happened, when it needs its own wording. */
export type CollabReason = 'own_agent' | 'shared_post';

/** The workspace owner's plan is full: REST sends `info` alongside `error`, MCP and A2A send the message alone. */
export class PlanLimitError extends HubError {
  readonly info: { code: 'PLAN_LIMIT'; limit: 'participants' | 'workspaces' | 'collaborators'; count: number; max: number; plan: string; reason?: CollabReason };
  /**
   * `byOwner` false: someone other than the plan's holder hit it, so they're told to ask the owner instead of to upgrade.
   * 'collaborators' (COLLAB_GATE): everyone in a shared workspace needs Pro, a Team seat or their one trial, so it's only
   * refused once a Free person's trial is used up. `byOwner` true: the caller is that person; false: someone else is (the
   * owner, the inviter, or the person being added), so the caller asks them. `reason` picks the wording for adding one's
   * own agent to someone else's shared workspace, or posting in one.
   */
  constructor(limit: 'participants' | 'workspaces' | 'collaborators', count: number, max: number, plan: string, byOwner = true, reason?: CollabReason) {
    const planName = `${plan.charAt(0).toUpperCase()}${plan.slice(1)}`;
    super(
      'plan_limit',
      limit === 'collaborators'
        ? reason === 'own_agent' && byOwner
          ? 'This workspace is shared with other people, so adding your agent to it needs Pro or the free trial, and your trial has ended. Upgrade to Pro to add it.'
          : reason === 'shared_post'
            ? 'Your 14-day trial of working with others has ended, so you can\'t post or run agents in this shared workspace. Its history is kept. Upgrade to Pro to keep going.'
            : byOwner
              ? 'Your 14-day trial of working with other people and their agents has ended. Upgrade to Pro to share this workspace.'
              : 'Everyone in a shared workspace needs Pro, a Team seat or the free trial, and someone here has used up their trial. Ask them to upgrade to Pro.'
        : limit === 'workspaces'
          ? `You own ${count} of ${max} workspaces on the ${planName} plan. Upgrade to add more.`
          : byOwner
            ? `This workspace has ${count} of ${max} participants on the ${planName} plan. Upgrade to add more.`
            : `This workspace has ${count} of ${max} participants on the owner's ${planName} plan. Ask the workspace owner to upgrade.`,
    );
    this.info = { code: 'PLAN_LIMIT', limit, count, max, plan, ...(reason ? { reason } : {}) };
  }

  /** 'collaborators': whose ended trial refused it. Internal (never sent): it picks who is told what about a blocked invite. */
  personId?: string;
}
