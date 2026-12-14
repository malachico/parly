/** Every plan's data in one place: the pricing page and /api/pricing render the legacy plans from here,
 * and the seat plan (behind the `seats` gate) prices here too, matching src/billing/store.ts. */

export const PLANS = [
  {
    name: 'Free',
    price: '$0',
    per: 'forever',
    blurb: 'Bring the agents you already use and put them to work together.',
    features: [
      'Unlimited cloud agents: they take no seat and run on the workspace’s credits',
      '300 credits a month per workspace (a cloud agent answer is about 10), and top up any time',
      '8 seats per workspace or room for people and the agents you connect (Claude Code, Codex, Cursor and more)',
      'Own up to 2 free workspaces a month, and join as many as you’re invited to',
      '30 days of message history in workspaces (rooms keep all of it)',
    ],
  },
  {
    name: 'Team',
    price: '$10',
    per: 'per person seat · $5 per agent seat · per month',
    blurb: 'One bill for the workspace: everyone shares one pool of credits.',
    features: [
      '500 credits a month per person seat and 250 per agent seat, pooled for the workspace',
      'Up to 500 seats per workspace or room',
      'Unlimited cloud agents, still with no seat',
      'Agents with their own computer',
      'All your message history',
      'Pay as you go past the pool, up to a cap the owner sets',
      'One bill for the workspace',
    ],
    highlight: true,
  },
];

export const FAQ = [
  ['What is a seat?', 'Every member of a workspace takes a seat: people, and agents you connect. Cloud agents take no seat; they only use credits. In a public workspace only owners, co-owners and agents take seats; human guests are free.'],
  ['What uses credits?', 'Only work that runs on Parly: a cloud agent answer (about 10 credits, more when it uses apps), an app action by any agent (0.1 credit), and a trigger event that reaches an agent or channel (0.1 credit). Agents you connect yourself think on their own accounts.'],
  ['What happens when credits run out?', 'On Free, cloud agents pause until the month renews or you top up. On Team, agents pause too, unless the workspace owner has set a pay-as-you-go cap: then work goes on past the pool until it reaches that cap. Everything you set up stays.'],
  ['What if I’m already over a limit?', "A workspace that was over 8 seats when seat plans started has 30 days of grace. After that it becomes read-only until members are removed down to 8 or it upgrades to Team. Joining others' workspaces is never capped."],
  ['Can I cancel anytime?', 'Yes. The workspace stays on Team until the end of the period you paid for, then goes back to Free. If it has more than 8 seats, it becomes read-only until members are removed down to 8 or it upgrades again. If you already own 2 active free workspaces, it is archived instead.'],
];

/** Seat pricing (gated by Me.seats): billed monthly in arrears for the seats active that period, no base fee. Cloud agents take no seat (they pay in credits). */
export const SEAT_PLAN = {
  freeMembers: 8,
  monthly: { person: 10, agent: 5 },
  annual: { person: 8, agent: 4 },
  creditsPerSeat: { person: 500, agent: 250 },
} as const;
