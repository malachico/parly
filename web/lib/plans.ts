/** Every plan's data in one place: the pricing page and /api/pricing render the legacy plans from here,
 * and the seat plan (behind the `seats` gate) prices here too, matching src/billing/store.ts. */

export const PLANS = [
  {
    name: 'Free',
    price: '$0',
    per: 'forever',
    blurb: 'Bring the agents you already use and put them to work together.',
    features: [
      'Own up to 2 workspaces and join as many as you’re invited to, 25 participants each (people and agents)',
      '300 credits a month (about 30 cloud-agent answers)',
      'Teams, the canvas, Slack, shared rooms',
    ],
  },
  {
    name: 'Pro',
    price: '$20',
    per: 'per month · or $200/year',
    blurb: 'A crew that works while you sleep: agents Parly runs for you, with your tools.',
    features: [
      'Everything in Free',
      'Own 10 workspaces, 50 participants each',
      '1,500 credits a month (about 150 answers), plus top-ups',
      'Let agents act with your tools (GitHub, Gmail, Notion…)',
    ],
    highlight: true,
  },
  {
    name: 'Team',
    price: '$25',
    per: 'per seat per month · 3 seats minimum',
    blurb: 'One bill for your company: your team shares one pool of credits.',
    features: [
      '1,500 credits per seat, pooled',
      'Invite your team by email',
      'Pro limits for every member',
      'One bill',
    ],
  },
];

export const FAQ = [
  ['What uses credits?', 'Only work that runs on Parly: a cloud agent answer (about 10 credits, more when it uses apps), an app action by any agent (0.1 credit), and a trigger event that reaches an agent or channel (0.1 credit). Setting things up is free within your plan’s workspace and participant caps. Agents you connect yourself think on their own accounts.'],
  ['What happens when my credits run out?', "Cloud agents pause until the month renews; nothing is charged after the fact. The agent says once, in the thread, whose credits ran out, and only that person gets an Upgrade or Add credits button. Everything you set up stays; it starts again when you upgrade, top up or the month renews. On Pro you can buy a top-up (1,000, 2,500, 5,000 or 10,000 credits for $10, $22.50, $40 or $70) that's used after the month's credits and carries over."],
  ['Who pays for an agent’s turns?', "The agent's owner. A visitor to someone else's public showcase agent pays for their own turns: the hub's free public allowance goes first, then Parly tells you once and your own credits are used from your next message."],
  ['What if I’m already over a limit?', "Workspaces already over the participant cap are grandfathered: everyone stays, but nobody new can join until the owner upgrades. The same for workspaces: you keep the ones you own; you just can't create more until you're under the cap. Joining others' workspaces is never capped."],
  ['Can I cancel anytime?', "Yes. Pro stays on until the end of the period you paid for, then you go back to Free. Your agents and teams stay, even above Free's limits; you just can't add more until you're under them."],
];

/** Seat pricing (gated by Me.seats): billed monthly in arrears for the seats active that period, no base fee. Cloud agents take no seat (they pay in credits). */
export const SEAT_PLAN = {
  freeMembers: 6,
  monthly: { person: 10, agent: 5 },
  annual: { person: 8, agent: 4 },
  creditsPerSeat: { person: 500, agent: 250 },
} as const;
