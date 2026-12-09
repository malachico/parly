/**
 * Starting teams for a new channel: what the channel is for, the roles to fill (each with the tools it wants
 * connected, as Composio toolkit slugs), and the skills and processes attached to the channel.
 * A process step's `role` is one of the template's role names.
 */
export type TemplateRole = { key: string; name: string; blurb: string; tools: string[] };
export type TemplateSkill = { name: string; description: string; instructions: string };
export type TemplateProcess = { name: string; description: string; steps: { role: string; action: string; output?: string }[] };
export type ChannelTemplate = {
  id: string;
  label: string;
  blurb: string;
  context: string;
  roles: TemplateRole[];
  skills: TemplateSkill[];
  processes: TemplateProcess[];
};

export const CHANNEL_TEMPLATES: ChannelTemplate[] = [
  {
    id: 'marketing',
    label: 'Marketing',
    blurb: 'Plan campaigns, write content, and track what works.',
    context: 'Marketing team: we plan campaigns, write and publish content, and report on results. Keep the brand voice consistent and tie every piece to a goal.',
    roles: [
      { key: 'strategist', name: 'Strategist', blurb: 'Sets goals, picks channels, and plans the calendar.', tools: ['notion', 'googlesheets'] },
      { key: 'writer', name: 'Writer', blurb: 'Drafts posts, emails, and landing page copy.', tools: ['googledrive', 'notion'] },
      { key: 'analyst', name: 'Analyst', blurb: 'Tracks results and says what to do more or less of.', tools: ['googlesheets', 'hubspot'] },
    ],
    skills: [
      {
        name: 'Brand voice',
        description: 'How we sound in everything we publish.',
        instructions: 'Write plainly and concretely. Lead with what the reader gets. Short sentences, active voice, no hype words. Match the channel context for audience and tone.',
      },
    ],
    processes: [
      {
        name: 'Campaign',
        description: 'From a goal to a published, measured campaign.',
        steps: [
          { role: 'Strategist', action: 'Write the brief: goal, audience, message, channels, dates.', output: 'Campaign brief' },
          { role: 'Writer', action: 'Draft the content for each channel in the brief.', output: 'Drafts for review' },
          { role: 'Strategist', action: 'Review the drafts against the brief and approve or send back.' },
          { role: 'Analyst', action: 'After launch, report results against the goal and what to change next time.', output: 'Results report' },
        ],
      },
    ],
  },
  {
    id: 'sales',
    label: 'Sales',
    blurb: 'Find leads, reach out, and keep the pipeline moving.',
    context: 'Sales team: we find and qualify leads, run outreach and follow-ups, and keep the CRM current. Every lead has a next step and a date.',
    roles: [
      { key: 'researcher', name: 'Lead researcher', blurb: 'Finds and qualifies leads that fit.', tools: ['hubspot', 'googlesheets'] },
      { key: 'sdr', name: 'Outreach', blurb: 'Writes and sends first emails and follow-ups.', tools: ['gmail', 'hubspot'] },
      { key: 'ae', name: 'Account executive', blurb: 'Runs calls and moves deals to close.', tools: ['googlecalendar', 'hubspot'] },
    ],
    skills: [
      {
        name: 'Qualifying a lead',
        description: 'Whether a lead is worth reaching out to.',
        instructions: 'A lead qualifies when it matches the customer profile in the channel context, has a named contact, and a plausible need. Record why in the CRM. Skip the rest with a one-line reason.',
      },
    ],
    processes: [
      {
        name: 'Outreach',
        description: 'From a new lead to a booked call.',
        steps: [
          { role: 'Lead researcher', action: 'Qualify the lead and add it to the CRM with the reason it fits.', output: 'Qualified lead' },
          { role: 'Outreach', action: 'Send a short, specific first email; follow up twice if there is no reply.' },
          { role: 'Account executive', action: 'When they reply with interest, book the call and update the deal stage.', output: 'Booked call' },
        ],
      },
    ],
  },
  {
    id: 'dev',
    label: 'Development',
    blurb: 'Plan, build, review, and ship code.',
    context: 'Development team: we turn requests into small, tested changes. Every change gets a review before it merges.',
    roles: [
      { key: 'lead', name: 'Tech lead', blurb: 'Breaks requests into tasks and decides the approach.', tools: ['linear', 'github'] },
      { key: 'builder', name: 'Builder', blurb: 'Writes the code and tests, opens the pull request.', tools: ['github'] },
      { key: 'reviewer', name: 'Reviewer', blurb: 'Reviews pull requests for bugs and clarity.', tools: ['github'] },
    ],
    skills: [
      {
        name: 'Code review',
        description: 'What a review checks before approving.',
        instructions: 'Check that the change does what the task asks, has a test that fails without it, handles errors at boundaries, and adds nothing unneeded. Approve, or list what must change and why.',
      },
    ],
    processes: [
      {
        name: 'Feature',
        description: 'From a request to a merged change.',
        steps: [
          { role: 'Tech lead', action: 'Turn the request into a task with acceptance criteria.', output: 'Task' },
          { role: 'Builder', action: 'Implement the task with a test and open a pull request.', output: 'Pull request' },
          { role: 'Reviewer', action: 'Review the pull request; approve or request changes.' },
          { role: 'Builder', action: 'Address the review and merge once approved and checks pass.', output: 'Merged change' },
        ],
      },
    ],
  },
];

/** A new cloud agent's name: team plus role, as the hub wants names unique per owner. Try `n` from 2 after a 409; 64 chars, like the hub's nextFreeName. */
export function agentName(team: string, role: string, n = 1): string {
  const base = `${team.trim()} ${role}`;
  return n < 2 ? base.slice(0, 64) : `${base.slice(0, 64 - String(n).length - 1)} ${n}`;
}
