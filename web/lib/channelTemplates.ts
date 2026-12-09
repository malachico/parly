/**
 * Starting teams for a new channel: what the channel is for, the roles to fill (each with the tools it wants
 * connected, as Composio toolkit slugs), and the skills and processes attached to the channel.
 * A process step's `role` is one of the template's role names.
 */
export type TemplateRole = { key: string; name: string; blurb: string; tools: string[] };
/** `roles`: the names of the roles that use it; on create it's attached to their agents (to the channel when none is filled). */
export type TemplateSkill = { name: string; description: string; instructions: string; roles: string[] };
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
    blurb: 'Plan campaigns, produce content, and report on what drives pipeline.',
    context:
      'This team runs marketing for [company]. We plan campaigns, write and publish content, run email and social, and report on what each effort brings in.\n\nAudience: [ideal customer], mainly reached through [main channels, e.g. email, LinkedIn, blog].\n\nGoals and metrics:\n- Qualified leads per month (target: [number])\n- Email open and click rates, website sign-ups, cost per lead on paid campaigns\n- Every piece of content ties to one campaign goal\n\nWorking rules:\n- The content calendar is planned a month ahead and reviewed every [weekly planning day].\n- Anything published externally (posts, emails, ads, landing pages) is posted in this channel as a draft first and goes out only after the owner approves it.\n- Spending money (ads, tools, sponsorships) always needs the owner\'s sign-off, with the amount stated.\n- Claims about customers, pricing, or results must be checked against a source before publishing.\n- The weekly results report goes out every [weekly report day].\n\nWhere things live: the content calendar and campaign briefs in Notion, drafts and brand assets in Google Drive, results in a Google Sheet, contacts and lead sources in HubSpot.',
    roles: [
      { key: 'strategist', name: 'Strategist', blurb: 'Owns the campaign plan and content calendar. Decides goals, audience, channels, and dates, and approves drafts against the brief before they go to the owner.', tools: ['notion', 'googlesheets', 'googlecalendar'] },
      { key: 'writer', name: 'Writer', blurb: 'Drafts posts, emails, ads, and landing page copy in the brand voice. Decides wording and structure within the brief; revises on feedback.', tools: ['googledrive', 'notion'] },
      { key: 'publisher', name: 'Publisher', blurb: 'Schedules and sends approved content, keeps email lists clean in HubSpot, and confirms each item went out correctly.', tools: ['hubspot', 'gmail', 'notion'] },
      { key: 'analyst', name: 'Analyst', blurb: 'Tracks results per campaign and channel, keeps the results sheet current, and recommends what to do more or less of.', tools: ['googlesheets', 'hubspot'] },
    ],
    skills: [
      {
        name: 'Brand voice',
        roles: ['Writer', 'Strategist'],
        description: 'How we sound in everything we publish, and the checks a draft must pass.',
        instructions:
          '1. Lead with what the reader gets in the first sentence. No warm-up.\n2. Use short sentences, active voice, and plain words. Cut hype words such as revolutionary, game-changing, or best-in-class.\n3. Write for [ideal customer]: name their problem in their words, not ours.\n4. One message and one call to action per piece. The call to action says exactly what happens when they click.\n5. Check every number, customer name, and claim against a source; link the source in the draft notes.\n6. Match the format of the channel: subject line under 50 characters for email, first line hooks on social, headline plus one-line subhead on landing pages.\n\nDone when: the draft has one goal, one call to action, no unsupported claims, and reads aloud cleanly.\n\nEscalate to the owner: anything that mentions pricing, a named customer, a competitor, or a legal or health claim.',
      },
      {
        name: 'Campaign brief',
        roles: ['Strategist'],
        description: 'What every campaign brief must contain before anyone writes.',
        instructions:
          '1. State the goal as one measurable outcome with a number and a date (for example, 40 demo requests by [date]).\n2. Name the audience segment and the one problem this campaign speaks to.\n3. Write the core message in one sentence.\n4. List the channels and the pieces needed for each, with due dates.\n5. Note the budget, if any, and mark it as needing owner approval.\n6. Define how results will be measured and where (which sheet, which HubSpot report).\n7. Save the brief in Notion and link it in the channel.\n\nDone when: someone who has not seen the conversation could produce the content from the brief alone.\n\nEscalate to the owner: any spend, any new channel we have not used before, and any date that conflicts with a launch or event.',
      },
      {
        name: 'Results report',
        roles: ['Analyst'],
        description: 'How to report campaign results so they lead to a decision.',
        instructions:
          '1. Pull numbers for the period from HubSpot and the results sheet; note the exact date range.\n2. Compare each campaign against its goal from the brief, not against gut feel.\n3. Show the three numbers that matter most first: leads, conversion rate, and cost per lead where paid.\n4. Call out what worked and what did not, with the likely reason in one line each.\n5. End with up to three recommendations: what to do more of, less of, or test next.\n6. Flag any number that looks wrong (tracking gaps, sudden spikes) instead of reporting it as fact.\n\nDone when: the report fits on one screen, every number has a source, and each recommendation has an owner.\n\nEscalate to the owner: results more than 30 percent below goal, or tracking that is broken.',
      },
    ],
    processes: [
      {
        name: 'Campaign',
        description: 'From a goal to a published, measured campaign with owner approval before launch.',
        steps: [
          { role: 'Strategist', action: 'Write the campaign brief in Notion using the Campaign brief skill and post it in the channel for the owner to approve the goal and any budget.', output: 'Approved campaign brief' },
          { role: 'Writer', action: 'Draft every piece listed in the brief, following Brand voice, and save drafts in Google Drive. Hand off to the Strategist with links.', output: 'Content drafts' },
          { role: 'Strategist', action: 'Review drafts against the brief; send back with specific notes or post the final set in the channel for the owner to approve.', output: 'Approved content set' },
          { role: 'Publisher', action: 'Schedule and send the approved pieces on the planned dates, then confirm in the channel with links to what went live.', output: 'Launch confirmation' },
          { role: 'Analyst', action: 'Two weeks after launch, compare results to the brief goal and post findings with recommendations.', output: 'Campaign results report' },
        ],
      },
      {
        name: 'Weekly marketing review',
        description: 'Every [weekly report day]: results, calendar check, and next week\'s plan.',
        steps: [
          { role: 'Analyst', action: 'Update the results sheet from HubSpot and write the weekly report using the Results report skill. Post it in the channel.', output: 'Weekly results report' },
          { role: 'Strategist', action: 'Review the report and the content calendar; adjust next week\'s plan and flag anything at risk of missing its date.', output: 'Updated content calendar' },
          { role: 'Publisher', action: 'Confirm what is scheduled for next week and list any approved pieces still waiting on assets or links.', output: 'Next week schedule' },
        ],
      },
    ],
  },
  {
    id: 'sales',
    label: 'Sales',
    blurb: 'Find and qualify leads, run outreach, and keep every deal moving with a clear next step.',
    context:
      'This team runs sales for [company]. We find and qualify leads, run outreach and follow-ups, hold discovery calls, send proposals, and keep the CRM accurate.\n\nWho we sell to: [ideal customer], typically [company size / industry], where the buyer is [buyer title]. Average deal size is about [deal size].\n\nGoals and metrics:\n- Meetings booked per week (target: [number])\n- Pipeline value created and win rate by stage\n- Reply rate on outreach and time from first contact to booked call\n- Every open deal has a next step and a date in HubSpot\n\nWorking rules:\n- First outreach emails use approved templates; any new template is posted in this channel for the owner to approve before use.\n- Pricing, discounts, contract terms, and proposals need owner sign-off before they are sent.\n- Do not contact anyone who opted out or is marked do-not-contact. Two follow-ups maximum, then close the lead.\n- The pipeline review runs every [weekly report day].\n\nWhere things live: leads, deals, and activity in HubSpot; prospect lists in Google Sheets; email in Gmail; calls on Google Calendar; proposal templates in Google Drive.',
    roles: [
      { key: 'researcher', name: 'Lead researcher', blurb: 'Builds prospect lists and qualifies each lead against the customer profile. Decides who is worth contacting and records why in HubSpot.', tools: ['hubspot', 'googlesheets'] },
      { key: 'sdr', name: 'Outreach', blurb: 'Writes and sends first emails and follow-ups, handles replies, and books calls for the account executive. Owns reply rate and meetings booked.', tools: ['gmail', 'hubspot', 'googlecalendar'] },
      { key: 'ae', name: 'Account executive', blurb: 'Runs discovery and demo calls, drafts proposals, and moves deals to close. Decides deal stage and next step; proposals go to the owner first.', tools: ['hubspot', 'googlecalendar', 'googledrive'] },
      { key: 'ops', name: 'Sales ops', blurb: 'Keeps the CRM clean, runs the weekly pipeline report, and flags stale deals, missing next steps, and duplicates.', tools: ['hubspot', 'googlesheets'] },
    ],
    skills: [
      {
        name: 'Qualifying a lead',
        roles: ['Lead researcher'],
        description: 'Whether a lead is worth reaching out to, and how to record the decision.',
        instructions:
          '1. Check fit against the customer profile in the channel context: industry, company size, and region.\n2. Find a named contact with the right title and a work email. No generic inboxes.\n3. Look for a reason to reach out now: hiring, funding, a new product, a stated pain, or a tool change.\n4. Check HubSpot for duplicates, existing deals, and do-not-contact flags.\n5. Score the lead A (strong fit and trigger), B (fit, no trigger), or C (weak fit). Only A and B go to outreach.\n6. Record the score and a one-line reason on the HubSpot contact.\n\nDone when: every lead on the list has a score, a reason, and an owner, and C leads are closed with a reason.\n\nEscalate to the owner: leads at existing customers, competitors, partners, or anyone the owner knows personally.',
      },
      {
        name: 'Outreach email',
        roles: ['Outreach'],
        description: 'How to write first emails and follow-ups that get replies.',
        instructions:
          '1. Subject line: under 6 words, specific to them, no clickbait.\n2. First line: the reason you are writing to them now, from the qualification note.\n3. One or two sentences on the problem we solve for people like them, with one concrete result.\n4. One clear ask: a 20-minute call, with two proposed times or a booking link.\n5. Keep it under 120 words. No attachments on first contact.\n6. Follow up after 3 business days, then after 7, each adding one new piece of value. After that, close the lead in HubSpot.\n7. Log every email and reply in HubSpot.\n\nDone when: the email is sent from an approved template, logged, and the next follow-up date is set.\n\nEscalate to the owner: angry replies, legal or privacy requests, and any reply asking about pricing or contracts.',
      },
      {
        name: 'Deal hygiene',
        roles: ['Sales ops', 'Account executive'],
        description: 'The minimum every open deal needs in HubSpot.',
        instructions:
          '1. Every open deal has an amount, a stage, a close date, and a named contact.\n2. Every deal has a next step written as an action plus a date (for example, send proposal by Friday).\n3. Update the stage within one business day of any call or reply.\n4. A deal with no activity in 14 days is stale: either set a new next step or move it to closed lost with a reason.\n5. Close dates in the past must be updated, not left.\n6. Notes from each call include the problem, budget, decision maker, and timeline.\n\nDone when: the pipeline view has no blank next steps, no past close dates, and no stale deals without a decision.\n\nEscalate to the owner: deals above [deal size] that slip a stage, and any deal where the buyer asks for non-standard terms.',
      },
    ],
    processes: [
      {
        name: 'Lead to booked call',
        description: 'From a new prospect to a booked discovery call.',
        steps: [
          { role: 'Lead researcher', action: 'Qualify the lead with the Qualifying a lead skill, add it to HubSpot with score and reason, and hand A and B leads to Outreach.', output: 'Qualified lead in HubSpot' },
          { role: 'Outreach', action: 'Send the first email from an approved template, follow up twice if there is no reply, and log every touch in HubSpot.', output: 'Outreach sequence log' },
          { role: 'Outreach', action: 'When the lead replies with interest, book a call on the account executive\'s calendar and hand off with a short summary.', output: 'Booked call with handoff note' },
          { role: 'Account executive', action: 'Run discovery, write call notes, set the deal stage and next step in HubSpot.', output: 'Discovery notes and deal' },
        ],
      },
      {
        name: 'Proposal',
        description: 'From a qualified opportunity to a sent proposal approved by the owner.',
        steps: [
          { role: 'Account executive', action: 'Draft the proposal from the Google Drive template with scope, price, and timeline based on discovery notes.', output: 'Proposal draft' },
          { role: 'Account executive', action: 'Post the draft in the channel for the owner to approve price and terms; revise on feedback.', output: 'Approved proposal' },
          { role: 'Outreach', action: 'Send the approved proposal to the buyer, log it in HubSpot, and set a follow-up for 3 business days later.', output: 'Sent proposal' },
          { role: 'Account executive', action: 'Follow up, handle questions, and move the deal to won or lost with a reason.', output: 'Closed deal' },
        ],
      },
      {
        name: 'Weekly pipeline review',
        description: 'Every [weekly report day]: pipeline health, stale deals, and the forecast.',
        steps: [
          { role: 'Sales ops', action: 'Check every open deal against the Deal hygiene skill and list gaps by owner.', output: 'Hygiene gap list' },
          { role: 'Account executive', action: 'Fix the gaps on owned deals and give a commit and best-case forecast for the month.', output: 'Forecast' },
          { role: 'Sales ops', action: 'Post the pipeline report in the channel: new pipeline, meetings booked, wins, losses, and forecast versus target.', output: 'Weekly pipeline report' },
        ],
      },
    ],
  },
  {
    id: 'dev',
    label: 'Development',
    blurb: 'Plan, build, review, and ship small tested changes on a steady cadence.',
    context:
      'This team builds and maintains [product]. We turn requests and bug reports into small, tested changes, review every change before it merges, and ship on a steady cadence.\n\nStakeholders: the owner sets priorities; requests also come from support and customers via [request source].\n\nGoals and metrics:\n- Lead time from task start to merge (target: under [number] days)\n- Change failure rate: share of releases that need a fix or rollback\n- Open bugs by severity, and time to fix critical bugs\n\nWorking rules:\n- Every change starts as a Linear issue with acceptance criteria.\n- Work in small pull requests; anything over about 400 changed lines is split.\n- Every pull request gets a review and passing checks before merge. No direct pushes to [main branch].\n- Production deploys, database migrations, changes to auth, billing, or data deletion, and new third-party dependencies need the owner\'s approval in this channel.\n- Critical bugs (data loss, security, site down) jump the queue and are announced here immediately.\n- Release notes go out every [release day].\n\nWhere things live: code and pull requests in GitHub, issues and the sprint board in Linear, design notes and runbooks in Notion.',
    roles: [
      { key: 'lead', name: 'Tech lead', blurb: 'Turns requests into scoped Linear issues, decides the approach, sets priorities with the owner, and runs the weekly planning.', tools: ['linear', 'github', 'notion'] },
      { key: 'builder', name: 'Builder', blurb: 'Implements issues with tests, opens small pull requests, addresses review, and merges once approved and green.', tools: ['github', 'linear'] },
      { key: 'reviewer', name: 'Reviewer', blurb: 'Reviews pull requests for correctness, tests, security, and clarity. Decides approve or request changes.', tools: ['github'] },
      { key: 'release', name: 'Release manager', blurb: 'Prepares releases, writes release notes, gets owner approval to deploy, and watches for problems after.', tools: ['github', 'linear', 'notion'] },
    ],
    skills: [
      {
        name: 'Code review',
        roles: ['Reviewer'],
        description: 'What a review checks before approving a pull request.',
        instructions:
          '1. Read the linked Linear issue first; confirm the change does what the acceptance criteria ask and nothing more.\n2. Check there is a test that would fail without the change, and that CI is green.\n3. Look for errors at boundaries: input validation, null and empty cases, failed network calls, permission checks.\n4. Check for secrets, logged personal data, and unsafe queries.\n5. Check naming and structure: could a new reader follow it without the author?\n6. Leave comments as must-fix or suggestion, each with the reason.\n7. Approve, or request changes with the must-fix list.\n\nDone when: every must-fix is resolved, checks pass, and the review is recorded on the pull request.\n\nEscalate to the owner: migrations, auth or billing changes, new dependencies, and anything that deletes data.',
      },
      {
        name: 'Writing an issue',
        roles: ['Tech lead'],
        description: 'How to turn a request into a Linear issue someone can build without asking.',
        instructions:
          '1. Title: what changes for the user, in under 10 words.\n2. Context: who asked, why it matters, and links to the source thread or ticket.\n3. Acceptance criteria: a numbered list of observable behaviors, including the error and empty cases.\n4. Out of scope: what this issue does not cover.\n5. Estimate: small (under a day), medium (up to 3 days), or large. Split anything large.\n6. For bugs: steps to reproduce, expected versus actual, environment, and severity.\n7. Set priority and assign it.\n\nDone when: a builder could start without asking a question.\n\nEscalate to the owner: requests that conflict with current priorities, or that need a decision on product behavior.',
      },
      {
        name: 'Release checklist',
        roles: ['Release manager'],
        description: 'Steps to ship a release safely and tell people what changed.',
        instructions:
          '1. List merged pull requests since the last release and link their Linear issues.\n2. Confirm CI is green on the release commit and no critical bugs are open against it.\n3. Note any migrations, config changes, or feature flags and the order they must run.\n4. Write a rollback plan in one or two lines.\n5. Post the release summary in the channel for the owner to approve the deploy.\n6. After deploy, check error rates and key flows for 30 minutes.\n7. Publish release notes in Notion and close the shipped issues.\n\nDone when: the deploy is approved, live, verified, and the notes are published.\n\nEscalate to the owner: any spike in errors after deploy, a failed migration, or a rollback.',
      },
    ],
    processes: [
      {
        name: 'Feature',
        description: 'From a request to a merged, reviewed change.',
        steps: [
          { role: 'Tech lead', action: 'Write the Linear issue with the Writing an issue skill, set priority, and assign it to the Builder.', output: 'Scoped Linear issue' },
          { role: 'Builder', action: 'Implement the issue with tests on a branch and open a small pull request linked to the issue.', output: 'Pull request' },
          { role: 'Reviewer', action: 'Review with the Code review skill; approve or request changes with a must-fix list. Flag owner-approval items in the channel.', output: 'Review decision' },
          { role: 'Builder', action: 'Address the review, get approval and green checks, merge, and move the issue to done.', output: 'Merged change' },
        ],
      },
      {
        name: 'Critical bug',
        description: 'From a reported critical bug to a verified fix in production.',
        steps: [
          { role: 'Tech lead', action: 'Confirm severity, announce it in the channel, and open an urgent Linear issue with repro steps.', output: 'Urgent bug issue' },
          { role: 'Builder', action: 'Reproduce, write a failing test, fix, and open a pull request marked urgent.', output: 'Fix pull request' },
          { role: 'Reviewer', action: 'Review the fix the same day; approve or list must-fix items.', output: 'Approved fix' },
          { role: 'Release manager', action: 'Post the hotfix in the channel for the owner to approve, deploy, verify, and write a short incident note.', output: 'Incident note' },
        ],
      },
      {
        name: 'Weekly release',
        description: 'Every [release day]: ship what is merged and tell people what changed.',
        steps: [
          { role: 'Release manager', action: 'Run the Release checklist and post the release summary in the channel for the owner to approve.', output: 'Release summary' },
          { role: 'Release manager', action: 'Deploy after approval, verify key flows, and publish release notes in Notion.', output: 'Release notes' },
          { role: 'Tech lead', action: 'Review the Linear board, re-prioritize for next week, and post the plan in the channel.', output: 'Weekly plan' },
        ],
      },
    ],
  },
  {
    id: 'support',
    label: 'Customer support',
    blurb: 'Answer tickets fast and well, escalate bugs cleanly, and turn repeat questions into docs.',
    context:
      'This team runs customer support for [company]. We answer customer questions by email, escalate bugs to engineering with clear reproduction steps, and keep the help center current so the same question is not asked twice.\n\nCustomers: [who our customers are], writing in to [support email].\n\nGoals and metrics:\n- First response time under [number] business hours\n- Time to resolution and share of tickets solved on first reply\n- Customer satisfaction on solved tickets\n- Number of tickets per week on topics that already have a help article\n\nWorking rules:\n- Every ticket is triaged within [number] hours: topic, urgency, and whether it is a bug.\n- Urgent means a customer cannot use the product, data is wrong or lost, or there is a security or billing error. Urgent tickets are posted in this channel right away.\n- Refunds, credits, account deletions, exceptions to policy, and replies to legal or press inquiries need the owner\'s approval before sending.\n- Never share another customer\'s data or promise a fix date engineering has not confirmed.\n- The weekly support report goes out every [weekly report day].\n\nWhere things live: tickets in Gmail, bugs in Jira, help articles and saved replies in Notion.',
    roles: [
      { key: 'triager', name: 'Triager', blurb: 'Reads every new ticket, tags topic and urgency, routes it, and files bugs in Jira with repro steps. Decides what is urgent.', tools: ['gmail', 'jira'] },
      { key: 'agent', name: 'Support agent', blurb: 'Writes replies and solves what it can, follows up until the customer confirms, and closes tickets. Drafts needing approval go to the owner.', tools: ['gmail', 'notion', 'jira'] },
      { key: 'docs', name: 'Docs writer', blurb: 'Turns repeat questions into help articles and saved replies, and keeps existing articles accurate after product changes.', tools: ['notion'] },
      { key: 'lead', name: 'Support lead', blurb: 'Watches response times and the queue, writes the weekly report, and follows up with engineering on open bugs.', tools: ['gmail', 'jira', 'googlesheets'] },
    ],
    skills: [
      {
        name: 'Support reply',
        roles: ['Support agent', 'Support lead'],
        description: 'How we answer a customer, and what a good reply contains.',
        instructions:
          '1. Use their name and thank them once, briefly.\n2. Answer the question in the first line. If you need more information, ask for exactly what you need in one list.\n3. Give exact steps, numbered, with the names of buttons and screens as they appear.\n4. Link the help article if one exists.\n5. Say what happens next and when: solved, waiting on them, or filed as a bug with when they will hear back.\n6. Check before sending: no other customer\'s data, no promised fix dates, no guesses stated as facts.\n7. Keep a calm, plain tone, even if the customer is upset.\n\nDone when: the customer has an answer or a clear next step, and the ticket status matches.\n\nEscalate to the owner: refunds, credits, policy exceptions, threats to cancel from large accounts, legal or press inquiries.',
      },
      {
        name: 'Filing a bug',
        roles: ['Triager'],
        description: 'How to escalate a bug to engineering so it can be fixed without back and forth.',
        instructions:
          '1. Try to reproduce the problem yourself. Note whether you could.\n2. Write a title that names the broken behavior, not the customer.\n3. List steps to reproduce, expected result, and actual result.\n4. Add environment: browser, device, account ID, time it happened, screenshots or error text.\n5. Set severity: critical (cannot use the product, data loss, security), high (major feature broken, no workaround), normal, or low.\n6. Link every ticket from affected customers, and add a count.\n7. Tell the customer the bug is filed and give the workaround if there is one.\n\nDone when: the Jira issue has repro steps, severity, and linked tickets, and the customer has been told.\n\nEscalate to the owner: every critical bug, immediately, in the channel.',
      },
      {
        name: 'Help article',
        roles: ['Docs writer'],
        description: 'How to write a help article that answers the question in one read.',
        instructions:
          '1. Title the article with the question customers actually ask, in their words.\n2. Answer in the first two sentences.\n3. Give numbered steps with exact screen and button names.\n4. Cover the two or three most common variations or errors.\n5. Link related articles at the end.\n6. Check every step against the current product before publishing.\n7. Add a saved reply in Notion that links to the article.\n\nDone when: the article is published, linked from the saved reply, and tagged by topic.\n\nEscalate to the owner: articles about billing, security, data retention, or anything that states a policy.',
      },
    ],
    processes: [
      {
        name: 'Ticket',
        description: 'From a new ticket to solved, with bugs and approvals routed correctly.',
        steps: [
          { role: 'Triager', action: 'Tag the ticket by topic and urgency. Post urgent ones in the channel. File a Jira bug with the Filing a bug skill if needed.', output: 'Triaged ticket' },
          { role: 'Support agent', action: 'Reply using the Support reply skill. For refunds, credits, or exceptions, post the draft in the channel for the owner to approve first.', output: 'Sent reply' },
          { role: 'Support agent', action: 'Follow up after 2 business days if there is no response; close once the customer confirms or after a second follow-up.', output: 'Solved ticket' },
          { role: 'Docs writer', action: 'If the question has come up before, write or update the help article and saved reply.', output: 'Help article' },
        ],
      },
      {
        name: 'Bug escalation',
        description: 'From a customer-reported bug to a fix and a reply to every affected customer.',
        steps: [
          { role: 'Triager', action: 'File the bug in Jira with repro steps and severity, link the ticket, and post critical bugs in the channel.', output: 'Jira bug' },
          { role: 'Support lead', action: 'Confirm engineering has picked it up and get an expected fix window; update the Jira issue.', output: 'Confirmed fix window' },
          { role: 'Support agent', action: 'When the fix ships, reply to every linked customer and close their tickets.', output: 'Customer follow-ups sent' },
        ],
      },
      {
        name: 'Weekly support report',
        description: 'Every [weekly report day]: volume, speed, quality, and the top issues.',
        steps: [
          { role: 'Support lead', action: 'Pull ticket counts, response and resolution times, and satisfaction for the week into the Google Sheet.', output: 'Weekly metrics sheet' },
          { role: 'Support lead', action: 'List the top five topics and open bugs by severity, with ticket counts.', output: 'Top issues list' },
          { role: 'Docs writer', action: 'Name which top topics lack a help article and commit to writing them this week.', output: 'Docs plan' },
          { role: 'Support lead', action: 'Post the weekly report in the channel with metrics, top issues, and the docs plan.', output: 'Weekly support report' },
        ],
      },
    ],
  },
  {
    id: 'success',
    label: 'Customer success',
    blurb: 'Onboard customers to first value, check in on a schedule, and catch churn before renewal.',
    context:
      'This team runs customer success for [company]. We get new customers to their first result quickly, check in on a schedule, watch account health, and prepare renewals well before they are due.\n\nCustomers: [who our customers are], each with a main contact (the champion) and a decision maker who signs the renewal.\n\nGoals and metrics:\n- Time from signed to first value (target: under [number] days)\n- Gross and net revenue retention\n- Share of accounts at risk, and how many were saved\n- Renewals prepared at least [number] days before the renewal date\n\nWorking rules:\n- Every new account gets a kickoff call within [number] business days of signing.\n- Check-in cadence depends on account size: [cadence by tier, e.g. monthly for large accounts, quarterly for others].\n- Discounts, credits, contract changes, and renewal pricing need the owner\'s approval in this channel.\n- An account marked at risk gets a save plan within two business days.\n- The account health review runs every [weekly report day].\n\nWhere things live: accounts, contacts, and renewal dates in HubSpot; usage and health scores in Google Sheets; email in Gmail; calls on Google Calendar; onboarding guides in Google Drive.',
    roles: [
      { key: 'onboarder', name: 'Onboarding guide', blurb: 'Runs kickoff and setup for new customers and owns time to first value. Decides when an account is ready to hand to the account manager.', tools: ['gmail', 'googlecalendar', 'googledrive'] },
      { key: 'manager', name: 'Account manager', blurb: 'Owns the relationship after onboarding: check-ins, account plans, expansions, and renewals. Decides next steps for each account.', tools: ['hubspot', 'gmail', 'googlecalendar'] },
      { key: 'health', name: 'Health analyst', blurb: 'Tracks usage and health signals, keeps the health sheet current, and flags accounts at risk with the reason.', tools: ['googlesheets', 'hubspot'] },
    ],
    skills: [
      {
        name: 'Account health',
        roles: ['Health analyst'],
        description: 'How to score an account and decide when it is at risk.',
        instructions:
          '1. Check usage for the last four weeks against the account\'s own baseline.\n2. Check the risk signals: usage down for two weeks in a row, champion left or went quiet, support tickets doubled, a missed check-in, late payment, or a stated complaint.\n3. Score green (no signals), yellow (one signal), or red (two or more, or any explicit threat to cancel).\n4. For yellow and red, write the signal, since when, and the evidence.\n5. Propose one next step with an owner and a date.\n6. Update the score in the health sheet and on the HubSpot company.\n\nDone when: every account has a current score, and every red account has a save plan owner.\n\nEscalate to the owner: red accounts above [account size], any cancellation notice, and any request for a discount or credit.',
      },
      {
        name: 'Check-in call',
        roles: ['Account manager', 'Onboarding guide'],
        description: 'How to prepare, run, and follow up on a customer check-in.',
        instructions:
          '1. Before the call, review the account plan, health score, open tickets, and last notes in HubSpot.\n2. Send an agenda the day before: their goals, progress, open issues, and next steps.\n3. On the call, ask what has changed in their business and what result they need next.\n4. Confirm the goals in the account plan are still right; update them if not.\n5. Within one business day, send a recap email with decisions and next steps, each with an owner and date.\n6. Log notes and update the next check-in date in HubSpot.\n\nDone when: the recap is sent, HubSpot is updated, and the next check-in is booked.\n\nEscalate to the owner: requests for pricing changes, expansions that need a quote, or a complaint about the product or team.',
      },
      {
        name: 'Renewal prep',
        roles: ['Account manager'],
        description: 'What to prepare before a renewal so there are no surprises.',
        instructions:
          '1. Start [number] days before the renewal date in HubSpot.\n2. Summarize the value delivered: goals met, usage trend, and any results the customer has shared.\n3. Check health score, open issues, and whether the decision maker is still the same person.\n4. Draft the renewal proposal: term, seats or plan, price, and any change from last year.\n5. Post the draft in the channel for the owner to approve pricing.\n6. Send it to the decision maker and book a call to discuss.\n\nDone when: the renewal is signed, or the outcome and reason are recorded in HubSpot.\n\nEscalate to the owner: any request for a discount, a downgrade, or a cancellation.',
      },
    ],
    processes: [
      {
        name: 'Onboarding',
        description: 'From a signed customer to first value and a handoff to the account manager.',
        steps: [
          { role: 'Onboarding guide', action: 'Send the welcome email with the onboarding guide and book the kickoff call within the agreed window.', output: 'Booked kickoff' },
          { role: 'Onboarding guide', action: 'Run kickoff: confirm their goal and first milestone, run setup, and record both in HubSpot.', output: 'Onboarding plan' },
          { role: 'Onboarding guide', action: 'Confirm the customer reached the first milestone; hand off to the Account manager with a summary of goals and contacts.', output: 'Handoff note' },
          { role: 'Account manager', action: 'Write the account plan, set the check-in cadence, and book the first check-in.', output: 'Account plan' },
          { role: 'Health analyst', action: 'After 30 days, score health against the goal and post the result in the channel.', output: '30-day health report' },
        ],
      },
      {
        name: 'Weekly health review',
        description: 'Every [weekly report day]: score accounts, flag risk, and assign save plans.',
        steps: [
          { role: 'Health analyst', action: 'Update usage and health scores in the sheet and HubSpot using the Account health skill.', output: 'Updated health sheet' },
          { role: 'Health analyst', action: 'Post the list of yellow and red accounts with signals and evidence in the channel.', output: 'At-risk list' },
          { role: 'Account manager', action: 'For each red account, write a save plan with owner and date; post any discount or credit request for the owner to approve.', output: 'Save plans' },
          { role: 'Account manager', action: 'List renewals due in the next [number] days and their prep status.', output: 'Renewal outlook' },
        ],
      },
      {
        name: 'Renewal',
        description: 'From renewal prep to a signed renewal approved by the owner.',
        steps: [
          { role: 'Health analyst', action: 'Prepare the value summary and usage trend for the account.', output: 'Value summary' },
          { role: 'Account manager', action: 'Draft the renewal proposal with the Renewal prep skill and post it in the channel for the owner to approve pricing.', output: 'Approved renewal proposal' },
          { role: 'Account manager', action: 'Send the proposal to the decision maker, run the renewal call, and record the outcome in HubSpot.', output: 'Renewal outcome' },
        ],
      },
    ],
  },
  {
    id: 'product',
    label: 'Product',
    blurb: 'Turn customer feedback into clear specs, a roadmap people trust, and measured releases.',
    context: 'Product team for [company]. We own the roadmap for [product]: deciding what to build next, writing specs engineering can build from, and checking whether what shipped changed anything for customers.\n\nStakeholders: customers in [ideal customer segment], the engineering team that builds from our specs, sales and support who bring us feedback, and the owner who approves roadmap changes.\n\nGoals and metrics:\n- Every roadmap item is tied to a customer problem with evidence (counts, quotes, revenue at stake).\n- Specs are ready before sprint planning: problem, acceptance criteria, out of scope, success metric with a baseline.\n- Each release is measured against its metric within [4] weeks of shipping.\n- Metrics we are judged by: [activation rate], [retention], feature adoption, and time from spec to ship.\n\nWorking rules:\n- Feedback is triaged weekly; the product review is posted every [weekly report day].\n- Adding, dropping, or reordering anything in the top [5] roadmap items needs the owner\'s approval in the channel.\n- Never promise a date or feature to a customer; route those requests to the owner.\n- Specs are not handed to engineering until the owner approves them.\n\nWhere things live: specs and the feedback log in Notion, the build backlog in Linear, customer and deal context in HubSpot, metrics in Google Sheets.',
    roles: [
      { key: 'pm', name: 'Product manager', blurb: 'Owns the roadmap and the specs. Decides which problem to work on next, writes acceptance criteria, and brings roadmap changes to the owner for approval.', tools: ['linear', 'notion'] },
      { key: 'researcher', name: 'Feedback researcher', blurb: 'Collects feedback from support, sales calls, and the CRM, tags it to problems, and keeps counts and quotes current in the feedback log.', tools: ['notion', 'hubspot', 'gmail'] },
      { key: 'analyst', name: 'Product analyst', blurb: 'Sets baselines and success metrics for each spec, measures releases after launch, and says whether a feature worked.', tools: ['googlesheets', 'notion'] },
      { key: 'release', name: 'Release coordinator', blurb: 'Turns approved specs into Linear issues, tracks progress against the plan, and writes release notes for customers and the team.', tools: ['linear', 'slack', 'notion'] },
    ],
    skills: [
      {
        name: 'Writing a spec',
        roles: ['Product manager'],
        description: 'What a spec must contain before engineering starts work on it.',
        instructions: '1. State the problem in one or two sentences and name who has it (segment, role, how many accounts).\n2. Add the evidence: feedback count from the log, two or three verbatim quotes, and revenue or deals affected if known.\n3. Describe the proposed solution at the level of behavior, not pixels or code.\n4. Write acceptance criteria as testable statements ("Given ..., when ..., then ...").\n5. List what is out of scope and the open questions.\n6. Add the success metric with a baseline and target from the Product analyst.\n7. Check: every criterion is testable, no unanswered questions block the first sprint, and the metric can actually be measured with current data.\n\nDone when all sections are filled, the checks pass, and the owner has approved it in the channel. Escalate to a human if the spec needs a pricing change, a legal or security review, or a commitment to a specific customer.',
      },
      {
        name: 'Feedback triage',
        roles: ['Feedback researcher'],
        description: 'How to log and group incoming customer feedback so it can drive decisions.',
        instructions: '1. Pull new feedback since the last triage from support threads, sales notes in HubSpot, and email.\n2. For each item, record the source, customer, date, and a verbatim quote in the feedback log.\n3. Tag it to an existing problem, or create a new problem only if none fits. Do not create a problem per feature request; describe the underlying need.\n4. Update counts per problem and note any paying customer at risk.\n5. Check: no item is logged twice, every item has a source link, and each problem has a one-line description a stranger could understand.\n\nDone when every new item is logged and tagged and the top ten problems by count are listed in the channel. Escalate to a human immediately if feedback mentions a churn threat, a data or security issue, or a request from a top [10] account.',
      },
      {
        name: 'Release measurement',
        roles: ['Product analyst'],
        description: 'How to judge whether a shipped feature did what the spec said it would.',
        instructions: '1. Read the spec\'s success metric, baseline, and target.\n2. Confirm the feature has been live for at least the agreed window (default [4] weeks) and note the ship date.\n3. Pull the metric for the same window before and after release; note anything else that changed in that period (pricing, campaigns, outages).\n4. Report adoption: how many eligible accounts used the feature at least once.\n5. Give a verdict: met target, partial, or no change, with the numbers.\n6. Recommend keep, iterate, or remove, with one sentence of reasoning.\n\nDone when the measurement is posted in the channel and linked from the spec. Escalate to a human if the data is missing or unreliable, or if the result suggests removing a feature customers pay for.',
      },
    ],
    processes: [
      {
        name: 'Feature spec',
        description: 'Per request: from a customer problem to an approved spec in the build backlog.',
        steps: [
          { role: 'Feedback researcher', action: 'Pull the feedback for the requested problem from the log and HubSpot; summarize counts, quotes, and affected accounts, and hand it to the Product manager.', output: 'Problem evidence summary' },
          { role: 'Product manager', action: 'Write the spec using the Writing a spec skill, including acceptance criteria and out of scope, then ask the Product analyst for the metric.', output: 'Draft spec' },
          { role: 'Product analyst', action: 'Add the success metric, the current baseline, and a target to the spec; flag if the metric cannot be measured today.', output: 'Success metric with baseline' },
          { role: 'Product manager', action: 'Post the spec in the channel for the owner to approve; revise and repost if changes are requested.', output: 'Approved spec' },
          { role: 'Release coordinator', action: 'Break the approved spec into Linear issues linked to the spec and post the plan with a target sprint in the channel.', output: 'Linear issues and plan' },
        ],
      },
      {
        name: 'Weekly product review',
        description: 'Recurring every [weekly report day]: feedback trends, roadmap status, and release results in one post.',
        steps: [
          { role: 'Feedback researcher', action: 'Triage the week\'s feedback and post the top problems by count with changes from last week.', output: 'Weekly feedback digest' },
          { role: 'Release coordinator', action: 'Report what shipped, what is in progress, and anything slipping against the plan, with Linear links.', output: 'Delivery status' },
          { role: 'Product analyst', action: 'Post measurements for any release that reached its measurement window this week.', output: 'Release results' },
          { role: 'Product manager', action: 'Combine the three into the weekly review and propose any roadmap changes; post it for the owner to approve the changes.', output: 'Weekly product review' },
        ],
      },
      {
        name: 'Release notes',
        description: 'Per release: tell customers and the team what changed and why it matters.',
        steps: [
          { role: 'Release coordinator', action: 'List the Linear issues closed for the release and draft plain-language notes grouped by customer benefit.', output: 'Draft release notes' },
          { role: 'Product manager', action: 'Check the notes against the specs for accuracy and remove anything not yet live; post for the owner to approve.', output: 'Approved release notes' },
          { role: 'Release coordinator', action: 'After approval, publish the notes to the changelog in Notion and share them with support and sales in Slack.', output: 'Published changelog entry' },
        ],
      },
    ],
  },
  {
    id: 'design',
    label: 'Design',
    blurb: 'Explore options, critique against the goal, and hand developers specs with every state covered.',
    context: 'Design team for [company]. We own how [product] looks, reads, and behaves: exploring options for each brief, critiquing them against the goal, writing the interface copy, and handing developers specs they can build without guessing.\n\nStakeholders: users in [ideal customer segment], the product manager who writes briefs, the developers who build from our handoffs, and the owner who approves final designs.\n\nGoals and metrics:\n- Every handoff covers all states (empty, loading, error, success, permission denied) and all breakpoints.\n- Designs meet WCAG 2.1 AA for contrast, target size, and keyboard access.\n- Few build questions after handoff; we track questions per handoff and rework requests.\n- Design system components are reused before new ones are created.\n\nWorking rules:\n- Each brief gets two or three options before one is chosen.\n- Every design gets a written critique before it is finalized.\n- The owner approves the chosen direction and the final handoff in the channel; new components and changes to brand colors or type need owner sign-off.\n- Design QA happens on the built version before release.\n- A weekly design review is posted every [weekly report day].\n\nWhere things live: briefs, critiques, and handoff specs in Notion, design files in [design tool] linked from Notion, build work in Linear, assets in Google Drive.',
    roles: [
      { key: 'designer', name: 'Designer', blurb: 'Explores options for each brief, makes the screens, and writes the handoff spec. Decides layout and interaction within the design system.', tools: ['notion', 'googledrive', 'linear'] },
      { key: 'critic', name: 'Design critic', blurb: 'Reviews options and finished designs for clarity, consistency, and accessibility, and recommends which option to take forward.', tools: ['notion'] },
      { key: 'writer', name: 'UX writer', blurb: 'Writes labels, buttons, errors, empty states, and onboarding copy, and keeps terms consistent across the product.', tools: ['notion', 'linear'] },
      { key: 'qa', name: 'Design QA', blurb: 'Checks the built version against the handoff, files mismatches in Linear, and keeps the design system documentation current.', tools: ['linear', 'notion', 'github'] },
    ],
    skills: [
      {
        name: 'Design critique',
        roles: ['Design critic'],
        description: 'How to critique a design against its goal, with issues ranked by severity.',
        instructions: '1. Restate the brief\'s goal and primary user in one sentence.\n2. Check the primary action is obvious within five seconds and there is only one per screen.\n3. Check every state exists: empty, loading, error, success, and no permission.\n4. Check accessibility: text contrast at least 4.5:1, touch targets at least 44 by 44, visible focus order, nothing conveyed by color alone.\n5. Check consistency with the design system: spacing, type, and existing components reused.\n6. Check copy is plain and matches product terms.\n7. List issues as blocker, major, or minor, each with the screen, the problem, and a suggested fix.\n\nDone when every check is answered and the critique ends with a clear recommendation. Escalate to a human when the design conflicts with the brief\'s goal, needs a new component, or changes brand elements.',
      },
      {
        name: 'Handoff spec',
        roles: ['Designer'],
        description: 'What a handoff must include so developers can build without guessing.',
        instructions: '1. Link the final design file and the approved brief.\n2. List every screen and state, with a screenshot or frame link for each.\n3. For each component, name the design system component and its variant, or mark it new and describe it.\n4. Give spacing, sizes, and colors as design tokens, not raw values.\n5. Describe interactions: hover, focus, pressed, disabled, transitions, and keyboard behavior.\n6. Cover responsive behavior at [mobile], [tablet], and [desktop] widths.\n7. Include final copy for every state from the UX writer.\n8. List edge cases: long text, missing data, slow network.\n\nDone when a developer could build it without asking a question and the owner has approved it. Escalate to a human if the build needs a new component or a technical constraint changes the design.',
      },
      {
        name: 'Interface copy',
        roles: ['UX writer'],
        description: 'How to write labels, errors, and empty states that are short and clear.',
        instructions: '1. Read the screen and its states, and list every string that needs copy.\n2. Buttons start with a verb and say what happens ("Save changes", not "OK").\n3. Errors say what went wrong and what to do next, without blaming the user.\n4. Empty states say what will appear here and give one action to start.\n5. Use the product glossary terms; never introduce a new name for an existing thing.\n6. Keep labels under [3] words and messages under [2] sentences where possible.\n7. Check reading level and remove jargon.\n\nDone when every string on the list has copy, it fits the layout, and it is added to the handoff. Escalate to a human for legal or pricing wording, or for any message about data loss or security.',
      },
    ],
    processes: [
      {
        name: 'Design review',
        description: 'Per brief: from a brief to an approved handoff that developers can build.',
        steps: [
          { role: 'Designer', action: 'Read the brief and explore two or three options, each with a short rationale; post links in the channel and hand off to the Design critic.', output: 'Design options' },
          { role: 'Design critic', action: 'Critique each option using the Design critique skill and recommend one; post for the owner to approve the direction.', output: 'Critique and recommendation' },
          { role: 'UX writer', action: 'Once the direction is approved, write copy for every screen and state and add it to the design.', output: 'Interface copy' },
          { role: 'Designer', action: 'Finish the chosen option, write the handoff spec, and post it for the owner to approve before it goes to developers.', output: 'Handoff spec' },
          { role: 'Design QA', action: 'Create the Linear issues from the approved handoff and link the spec to each one.', output: 'Linear issues' },
        ],
      },
      {
        name: 'Design QA',
        description: 'Per build: check the built feature matches the handoff before release.',
        steps: [
          { role: 'Design QA', action: 'Compare the built feature against the handoff for every state and breakpoint; file each mismatch in Linear with a screenshot.', output: 'QA issue list' },
          { role: 'Design critic', action: 'Run an accessibility pass on the built version: contrast, focus order, keyboard use, and screen reader labels.', output: 'Accessibility findings' },
          { role: 'Designer', action: 'Mark each issue as fix before release or fix later, and post the list for the owner to approve the release.', output: 'Release sign-off request' },
        ],
      },
      {
        name: 'Weekly design review',
        description: 'Recurring every [weekly report day]: work in progress, handoffs, and system changes.',
        steps: [
          { role: 'Designer', action: 'List briefs in progress, handoffs delivered, and anything blocked, with links.', output: 'Design status' },
          { role: 'Design QA', action: 'Report open QA issues, build questions received this week, and any design system updates.', output: 'QA and system summary' },
          { role: 'Design critic', action: 'Combine both into the weekly review, call out recurring problems, and post it for the owner.', output: 'Weekly design review' },
        ],
      },
    ],
  },
  {
    id: 'content',
    label: 'Content',
    blurb: 'Research, write, edit, and publish useful articles on a steady schedule, and learn what works.',
    context: 'Content team for [company]. We publish articles, guides, and newsletters that help [ideal customer] solve real problems and bring qualified readers to [product]. We own the editorial calendar, research, writing, editing, publishing, and reporting on results.\n\nStakeholders: readers in [ideal customer segment], the marketing and sales teams who use our pieces, subject experts we interview, and the owner who approves topics and final pieces.\n\nGoals and metrics:\n- Publish [2] pieces per week on schedule.\n- Every piece has a named reader, one clear point, and sources for every claim.\n- Judged by organic traffic, newsletter signups, time on page, and [sign-ups or demo requests] attributed to content.\n\nWorking rules:\n- The calendar is planned [monthly] and reviewed weekly; topics need owner approval before research starts.\n- Every fact is checked against a source; no invented statistics or quotes.\n- Quotes from customers or experts need their written OK before publishing.\n- The owner approves every piece before it is published.\n- The weekly content report is posted every [weekly report day].\n\nWhere things live: briefs and drafts in Google Drive, the editorial calendar in Notion, performance data in Google Sheets, published pieces at [blog URL].',
    roles: [
      { key: 'researcher', name: 'Researcher', blurb: 'Finds the angle, sources, and expert input for each topic, and writes the brief the writer works from.', tools: ['googledrive', 'notion'] },
      { key: 'writer', name: 'Writer', blurb: 'Drafts articles and newsletters from the brief in the brand voice, with every claim linked to a source.', tools: ['googledrive', 'notion'] },
      { key: 'editor', name: 'Editor', blurb: 'Edits for clarity, accuracy, and voice, checks facts, and decides whether a piece is ready for the owner or goes back.', tools: ['googledrive', 'notion'] },
      { key: 'managing', name: 'Managing editor', blurb: 'Owns the editorial calendar, publishes approved pieces, and reports what performed and what to do more of.', tools: ['notion', 'googlesheets', 'gmail'] },
    ],
    skills: [
      {
        name: 'Content brief',
        roles: ['Researcher'],
        description: 'What a brief must contain before a writer starts drafting.',
        instructions: '1. Name the reader: role, situation, and what they are trying to do.\n2. State the one point the piece makes in a single sentence.\n3. Write a working headline that promises what the piece delivers.\n4. List the search terms or questions the piece answers, if it is for search.\n5. Gather at least [3] credible sources with links, and note which claim each supports.\n6. Outline the sections in order, with the key fact or example for each.\n7. Note the call to action and the target length.\n8. Check: the point is specific, sources are current (within [2] years unless historical), and the topic is not already covered by an existing piece.\n\nDone when every item is filled and the checks pass. Escalate to a human if the topic touches legal, medical, or financial advice, or names a competitor or customer.',
      },
      {
        name: 'Editing',
        roles: ['Editor'],
        description: 'What an edit checks before a piece goes to the owner.',
        instructions: '1. Read the brief, then the draft. Confirm the draft makes the brief\'s point for the brief\'s reader.\n2. Check the headline promises what the piece delivers and the first paragraph says why it matters.\n3. Cut anything that does not serve the point.\n4. Check every fact, number, and quote against its source; mark unsupported claims and remove them if no source is found.\n5. Fix voice: short sentences, active voice, no hype words, terms consistent with the style guide.\n6. Check links work, images have alt text, and the call to action is present.\n7. Decide: ready for the owner, or back to the writer with numbered notes.\n\nDone when no unsupported claim remains and the piece is marked ready or returned with notes. Escalate to a human for any claim about a customer, competitor, or legal topic, or a quote without written consent.',
      },
      {
        name: 'Content report',
        roles: ['Managing editor'],
        description: 'How to report on content performance so the calendar improves.',
        instructions: '1. Pull traffic, time on page, signups, and conversions for each piece published in the last [4] weeks, plus the top ten older pieces.\n2. Compare each new piece to the median for its type.\n3. Identify the top and bottom three pieces and give one likely reason for each, based on topic, headline, or distribution.\n4. Check for pieces losing traffic that should be updated.\n5. Recommend up to three changes to the calendar: topics to add, update, or drop.\n6. Check numbers match the source sheet and date ranges are stated.\n\nDone when the report is posted in the channel with links and recommendations. Escalate to a human if tracking looks broken or a piece drives complaints.',
      },
    ],
    processes: [
      {
        name: 'Article',
        description: 'Per topic: from an approved idea to a published, promoted article.',
        steps: [
          { role: 'Researcher', action: 'Write the brief using the Content brief skill and hand it to the Writer in the channel.', output: 'Content brief' },
          { role: 'Writer', action: 'Draft the article from the brief in Google Drive, linking a source for every claim; hand it to the Editor.', output: 'First draft' },
          { role: 'Editor', action: 'Edit using the Editing skill; return it to the Writer with numbered notes, or mark it ready.', output: 'Edited draft' },
          { role: 'Editor', action: 'Post the final draft in the channel for the owner to approve; collect any changes.', output: 'Approved article' },
          { role: 'Managing editor', action: 'Publish the approved piece, update the calendar, and send it to the newsletter list and to sales and marketing.', output: 'Published article' },
        ],
      },
      {
        name: 'Editorial planning',
        description: 'Recurring every [month]: choose the topics for the coming month and get them approved.',
        steps: [
          { role: 'Managing editor', action: 'Collect topic ideas from the last report, sales and support questions, and search gaps; list them with the reader and point for each.', output: 'Topic longlist' },
          { role: 'Researcher', action: 'Check each topic for existing coverage, available sources, and search demand; rank them.', output: 'Ranked topic list' },
          { role: 'Managing editor', action: 'Draft the month\'s calendar with dates and owners and post it for the owner to approve.', output: 'Monthly editorial calendar' },
        ],
      },
      {
        name: 'Weekly content report',
        description: 'Recurring every [weekly report day]: what was published, how it performed, and what to change.',
        steps: [
          { role: 'Managing editor', action: 'List what was published and what slipped against the calendar this week.', output: 'Publishing status' },
          { role: 'Managing editor', action: 'Build the performance report using the Content report skill and post it in the channel.', output: 'Weekly content report' },
          { role: 'Editor', action: 'Pick the pieces flagged for updates and add them to next week\'s calendar for the owner to confirm.', output: 'Update list' },
        ],
      },
    ],
  },
  {
    id: 'recruiting',
    label: 'Recruiting',
    blurb: 'Source candidates, screen them fairly, schedule interviews, and keep every candidate informed.',
    context: 'Recruiting team for [company]. We fill open roles by sourcing candidates, screening them against written criteria, running interview loops, and keeping every candidate informed from first contact to decision.\n\nStakeholders: candidates, hiring managers who define each role and interview, the interviewers, and the owner who approves job posts, shortlists, and offers.\n\nGoals and metrics:\n- Every open role has a written scorecard before sourcing starts.\n- Every candidate hears back within [5] business days of each stage.\n- Judged by time to fill, pass-through rate per stage, offer acceptance rate, and candidate feedback.\n\nWorking rules:\n- Screen only against the written criteria for the role. Ignore age, gender, ethnicity, religion, family status, photos, and anything else unrelated to the job.\n- Agents never make rejection or hiring decisions alone: shortlists, rejections after interview, and offers need human sign-off in the channel.\n- Compensation, offers, and references are handled by a human.\n- Candidate data stays in the tracker and is shared only with people on the hiring team; delete it on request.\n- The weekly pipeline report is posted every [weekly report day].\n\nWhere things live: the candidate tracker in Google Sheets or [ATS], role scorecards and job posts in Google Drive, interviews in Google Calendar, candidate email in Gmail.',
    roles: [
      { key: 'sourcer', name: 'Sourcer', blurb: 'Writes job posts from the scorecard, finds candidates who match the role, and adds them to the tracker with the reason they fit.', tools: ['googlesheets', 'gmail', 'googledrive'] },
      { key: 'screener', name: 'Screener', blurb: 'Scores applications against the written criteria with evidence, and proposes the shortlist for human approval.', tools: ['googlesheets', 'googledrive'] },
      { key: 'coordinator', name: 'Coordinator', blurb: 'Schedules interviews, sends candidate updates and interview kits, collects feedback, and keeps the tracker current.', tools: ['googlecalendar', 'gmail', 'googlesheets'] },
      { key: 'reporter', name: 'Pipeline reporter', blurb: 'Tracks every role\'s pipeline, flags candidates waiting too long, and writes the weekly hiring report.', tools: ['googlesheets', 'slack'] },
    ],
    skills: [
      {
        name: 'Fair screening',
        roles: ['Screener'],
        description: 'How to score a candidate against the role criteria, consistently and without bias.',
        instructions: '1. Open the role scorecard and read the must-have and nice-to-have criteria.\n2. For each criterion, score the candidate 1 to 4 and quote the evidence from the resume or application. No evidence means a score of 1, not a guess.\n3. Ignore name, photo, age, gender, nationality, gaps explained by personal reasons, school prestige, and anything else not on the scorecard.\n4. Recommend advance, hold, or decline, with a one-line reason tied to the criteria.\n5. Record scores and evidence in the tracker.\n6. Check: every criterion has a score and evidence, and the recommendation follows from the scores.\n\nDone when the candidate is scored and the recommendation is in the tracker. Escalate to a human for every decline recommendation, any candidate who requests an accommodation, and any case the criteria do not cover.',
      },
      {
        name: 'Candidate communication',
        roles: ['Coordinator'],
        description: 'How and when to update candidates so no one is left waiting.',
        instructions: '1. Check the tracker daily for candidates whose last contact is older than [5] business days.\n2. Use the approved template for the stage: received, interview invite, next steps, or decision.\n3. Personalize the first line with the role and the candidate\'s name; keep the email under 150 words.\n4. For interview invites, include the date options, length, format, who they will meet, and how to request an accommodation.\n5. Never state a reason for rejection beyond the approved wording, and never discuss compensation.\n6. Log every email in the tracker with the date.\n\nDone when every active candidate has had contact within the window. Escalate to a human when a candidate asks about salary, asks for feedback after an interview, raises a complaint, or replies to a rejection.',
      },
      {
        name: 'Interview scheduling',
        roles: ['Coordinator'],
        description: 'How to book an interview loop and make sure every interviewer is prepared.',
        instructions: '1. Confirm the loop for the role: interviewers, length, and order, from the scorecard.\n2. Find [3] time options in the next [5] business days where all interviewers are free, respecting the candidate\'s time zone.\n3. Send the options to the candidate; book the slot they pick in Google Calendar with the video link.\n4. Send each interviewer the resume, scorecard, and their focus area at least one day before.\n5. Send the candidate a confirmation with names, times, and format.\n6. After the interview, request written feedback from each interviewer within one business day.\n\nDone when the interview is booked, everyone has their kit, and all feedback is in the tracker. Escalate to a human if no slot works within [10] days or an interviewer misses the interview.',
      },
    ],
    processes: [
      {
        name: 'Hiring',
        description: 'Per role: from an open role to an approved shortlist and scheduled interviews.',
        steps: [
          { role: 'Sourcer', action: 'Draft the job post from the scorecard and post it in the channel for the owner to approve before publishing.', output: 'Approved job post' },
          { role: 'Sourcer', action: 'Source candidates who match the scorecard and add each to the tracker with the reason they fit.', output: 'Candidate list' },
          { role: 'Screener', action: 'Score every applicant and sourced candidate with the Fair screening skill; post the proposed shortlist for the owner or hiring manager to approve.', output: 'Approved shortlist' },
          { role: 'Coordinator', action: 'Schedule interviews for the approved shortlist and send decline emails only for candidates a human has approved to decline.', output: 'Interview schedule' },
        ],
      },
      {
        name: 'Interview to decision',
        description: 'Per candidate: from the interview loop to a human decision and a candidate update.',
        steps: [
          { role: 'Coordinator', action: 'Collect written feedback from every interviewer within one business day and add it to the tracker.', output: 'Interview feedback' },
          { role: 'Screener', action: 'Summarize the feedback against the scorecard, note disagreements, and post it for the hiring manager to decide.', output: 'Decision summary' },
          { role: 'Coordinator', action: 'Send the candidate the outcome using the approved template once a human has decided; hand offers to the owner.', output: 'Candidate update' },
        ],
      },
      {
        name: 'Weekly pipeline report',
        description: 'Recurring every [weekly report day]: status of every open role and who is waiting.',
        steps: [
          { role: 'Pipeline reporter', action: 'Count candidates per stage for each open role and calculate pass-through rates and days open.', output: 'Pipeline snapshot' },
          { role: 'Pipeline reporter', action: 'List every candidate waiting longer than [5] business days and hand the list to the Coordinator.', output: 'Waiting list' },
          { role: 'Coordinator', action: 'Contact every waiting candidate and confirm in the channel that the list is cleared.', output: 'Follow-up log' },
          { role: 'Pipeline reporter', action: 'Post the weekly report with risks and suggested actions for the owner to review.', output: 'Weekly hiring report' },
        ],
      },
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    blurb: 'Keep the books accurate, close each month on time, chase invoices, and forecast cash.',
    context: "Finance team for [company]. We keep the books accurate, pay bills on time, collect what customers owe, close each month by [close deadline, e.g. business day 5], and keep a 13-week cash forecast so the owner is never surprised.\n\nStakeholders: the owner and [finance approver], who sign off on payments and the monthly numbers; our accountant [external accountant], who files taxes; vendors who expect to be paid; and customers who receive our invoices.\n\nWe are judged by:\n- Month closed by the deadline with bank accounts reconciled to the cent\n- Days sales outstanding under [target DSO] days\n- No late fees or missed bill due dates\n- Forecast cash within 10% of actual over four weeks\n\nWorking rules:\n- Agents prepare; a person approves. No payment is sent, no invoice is written off, and no journal entry over [approval threshold] is posted without the owner approving it in the channel.\n- Never change a closed month. Corrections go in the current month with a note.\n- Every number in a report links to the sheet it came from.\n- The cash update is posted every [weekly report day]; the close pack by the close deadline.\n- Anything that looks like fraud, a duplicate payment, or a changed vendor bank account is escalated immediately and not acted on.\n\nWhere things live: the ledger and forecast in Google Sheets, receipts and statements in Google Drive under [finance folder], bills and invoices arrive in Gmail at [billing inbox], and payment calendar dates in Google Calendar.",
    roles: [
      { key: 'bookkeeper', name: 'Bookkeeper', blurb: 'Records and categorizes every transaction, matches receipts, and keeps bills and receivables current. Decides categories within the chart of accounts.', tools: ['googlesheets', 'gmail', 'googledrive'] },
      { key: 'receivables', name: 'Collections', blurb: 'Owns invoices and overdue balances. Sends reminders on schedule and decides when an account needs the owner to step in.', tools: ['gmail', 'googlesheets', 'hubspot'] },
      { key: 'controller', name: 'Controller', blurb: 'Reconciles accounts, reviews the ledger, and closes the month. Decides what is ready for owner approval and what goes back.', tools: ['googlesheets', 'googledrive'] },
      { key: 'fpa', name: 'Forecaster', blurb: 'Builds the budget and the 13-week cash forecast, explains variances, and flags cash risks early.', tools: ['googlesheets', 'googledrive', 'googlecalendar'] },
    ],
    skills: [
      {
        name: 'Month-end close',
        roles: ['Controller', 'Bookkeeper'],
        description: 'The checklist that turns an open month into a closed, reviewed one.',
        instructions: "1. Confirm every bank and card transaction for the month is in the ledger and categorized to an account in the chart of accounts. Uncategorized count must be zero.\n2. Attach or link a receipt for every expense over [receipt threshold]. List any missing receipts with the person responsible.\n3. Reconcile each bank and card account: the ledger balance must equal the statement balance. Record the difference and the reason if not.\n4. List open receivables and payables with age buckets (0-30, 31-60, 61-90, 90+).\n5. Compare actuals to budget by line. Every variance over 10% and over [variance amount] gets a one-line reason.\n6. Book accruals and prepaid amortization from the recurring schedule.\n7. Assemble the close pack: P&L, balance sheet, cash summary, variance notes, open items.\n\nDone when all accounts reconcile, the close pack is posted, and the owner approves it in the channel.\n\nEscalate to the owner: any unreconciled difference you cannot explain, a missing receipt over [receipt threshold], suspected duplicates, or any change to a prior closed month.",
      },
      {
        name: 'Paying a bill',
        roles: ['Bookkeeper'],
        description: 'Checks every bill passes before it is put up for payment approval.',
        instructions: "1. Match the bill to a known vendor in the vendor list. New vendors need the owner to confirm them before anything else.\n2. Check the bill against the purchase order, contract, or previous bills: amount, quantity, rate, and period.\n3. Check it has not been paid already: search the ledger for the same vendor, amount, and invoice number.\n4. Confirm the bank details match the vendor list. If the vendor asks to change bank details, stop and escalate; do not reply with the new details.\n5. Code the bill to an account and note the due date and any early-payment discount.\n6. Add it to the payment run list with a link to the bill.\n\nDone when the bill is on the payment run list, checked, coded, and linked. Payments are only released after the owner approves the run in the channel.\n\nEscalate: bank detail changes, amounts more than 10% above the usual, bills with no matching agreement, and anything past due.",
      },
      {
        name: 'Collections reminders',
        roles: ['Collections'],
        description: 'How and when we remind customers about unpaid invoices.',
        instructions: "1. Each [weekly report day], pull every open invoice with its due date, amount, and customer contact.\n2. For invoices 3 days before due, send a short, friendly heads-up with the invoice attached.\n3. At 7 days overdue, send a polite reminder with the amount, invoice number, payment link, and a request for an expected payment date.\n4. At 21 days overdue, send a firmer note and copy the account owner from the CRM.\n5. At 45 days overdue, stop emailing and post the account in the channel for the owner to decide next steps.\n6. Log every reminder and reply in the receivables sheet and the CRM.\n\nTone: plain and courteous, never threatening. Do not offer discounts, payment plans, or write-offs.\n\nDone when every overdue invoice has a logged reminder at the right stage and a recorded expected payment date or an escalation.\n\nEscalate: disputes about the amount or the work, requests for a payment plan, and any customer who says they will not pay.",
      },
    ],
    processes: [
      {
        name: 'Monthly close',
        description: 'From open books to an approved close pack by the close deadline.',
        steps: [
          { role: 'Bookkeeper', action: 'On business day 1, categorize all of last month\'s transactions, match receipts, and list missing receipts. Hand the ledger to the Controller in the channel.', output: 'Categorized ledger' },
          { role: 'Collections', action: 'Update the receivables sheet with payments received and the age of every open invoice, and note any disputes.', output: 'Aged receivables list' },
          { role: 'Controller', action: 'Reconcile every account, book accruals, and send unclear items back to the Bookkeeper with a specific question. Assemble the close pack.', output: 'Draft close pack' },
          { role: 'Forecaster', action: 'Compare actuals to budget, write a one-line reason for each variance over 10%, and roll the cash forecast forward.', output: 'Variance notes and forecast' },
          { role: 'Controller', action: 'Post the close pack in the channel for the owner to approve. Once approved, mark the month closed and lock the sheet.', output: 'Approved, closed month' },
        ],
      },
      {
        name: 'Weekly cash and payment run',
        description: 'Each week: check cash, collect what is owed, and get the payment run approved.',
        steps: [
          { role: 'Bookkeeper', action: 'Collect bills due in the next 10 days, run the bill payment checks on each, and build the payment run list.', output: 'Payment run list' },
          { role: 'Collections', action: 'Send reminders for overdue invoices per the collections skill and list expected receipts for the coming week.', output: 'Expected receipts list' },
          { role: 'Forecaster', action: 'Update the 13-week cash forecast with the payment run and expected receipts, and flag any week where cash falls below [minimum cash].', output: 'Weekly cash update' },
          { role: 'Controller', action: 'Post the cash update and payment run in the channel for the owner to approve. Release nothing until approved, then record what was paid.', output: 'Approved payment run' },
        ],
      },
      {
        name: 'New bill or expense',
        description: 'From a bill or receipt arriving to coded, checked, and queued for payment.',
        steps: [
          { role: 'Bookkeeper', action: 'When a bill or receipt arrives in the billing inbox, save it to Drive, log it in the ledger, and run the bill payment checks.', output: 'Logged bill' },
          { role: 'Controller', action: 'Review any bill flagged by the checks (new vendor, changed bank details, unusual amount) and post it in the channel for the owner to decide.', output: 'Owner decision' },
          { role: 'Bookkeeper', action: 'Add approved bills to the next payment run with the due date and account code. Reply to the vendor only to confirm receipt.', output: 'Queued for payment' },
        ],
      },
    ],
  },
  {
    id: 'ops',
    label: 'Operations',
    blurb: 'Run internal requests, vendors, and the recurring work that keeps the company going.',
    context: "Operations team for [company]. We keep the business running: internal requests from the team, vendors and subscriptions, office and equipment, and the recurring tasks nobody should forget. Our customers are the people inside [company]; our job is to make their work easier and cheaper.\n\nWe are judged by:\n- Requests acknowledged within [response time, e.g. 4 working hours] and closed by the agreed date\n- No surprise renewals: every contract has its notice date on the calendar\n- Software and vendor spend within budget, with unused seats removed\n- Recurring checklists run on time with no missed items\n\nWorking rules:\n- Every request is logged in Jira with a requester, owner, due date, and reason. Nothing is worked on from a direct message alone.\n- Agents gather quotes, draft emails, and update records. Any new spend over [spend threshold], any contract signature, and any cancellation needs the owner to approve it in the channel.\n- We never share passwords or payment card details in the channel.\n- The weekly ops review is posted every [weekly report day].\n- If something affects safety, payroll, or the ability of customers to reach us, escalate to the owner at once.\n\nWhere things live: requests in Jira, vendors and contracts in Airtable, runbooks and checklists in Notion, vendor email in Gmail, renewal and notice dates in Google Calendar, and team announcements in Slack.",
    roles: [
      { key: 'coordinator', name: 'Ops coordinator', blurb: 'Takes every request, makes sure it is complete, routes it to an owner, and chases it to done. Decides priority within the agreed rules.', tools: ['jira', 'slack', 'gmail'] },
      { key: 'vendors', name: 'Vendor manager', blurb: 'Owns vendors, quotes, contracts, and renewals. Compares options and recommends one; the owner decides on spend.', tools: ['gmail', 'airtable', 'googlecalendar'] },
      { key: 'runner', name: 'Runbook keeper', blurb: 'Keeps checklists and runbooks current, runs the recurring ones, and turns repeated requests into documented routines.', tools: ['notion', 'jira'] },
    ],
    skills: [
      {
        name: 'Request intake',
        roles: ['Ops coordinator'],
        description: 'What a request needs before we act, and how we confirm it back.',
        instructions: "1. Check the request has: who asked, what they need, by when, why, and any budget. If anything is missing, ask the requester once, listing exactly what is missing.\n2. Search Jira for a duplicate or related open request. Link it if one exists.\n3. Classify it: quick fix (under 30 minutes), vendor or purchase, access or equipment, or project.\n4. Set priority: urgent if it blocks customers, payroll, or several people; otherwise normal.\n5. Create the Jira ticket with the requester, owner, due date, and the original message linked.\n6. Reply to the requester with the ticket link, owner, and date.\n\nDone when the ticket exists with all fields filled and the requester has the confirmation.\n\nEscalate to the owner: requests that need spend over [spend threshold], anything involving personal data or employee records, conflicting requests from two people, and anything you cannot route.",
      },
      {
        name: 'Vendor selection',
        roles: ['Vendor manager'],
        description: 'How we compare vendors and put a recommendation up for approval.',
        instructions: "1. Write down the need in two or three sentences: what, how much, by when, and the budget.\n2. Check Airtable for a current vendor that already covers it before looking elsewhere.\n3. Get at least [number of quotes, e.g. 3] quotes for anything over [quote threshold]. Ask each vendor the same questions.\n4. Compare in a table: total first-year cost, renewal terms, notice period, cancellation terms, support, and data handling.\n5. Check references or reviews for the top option.\n6. Write a one-paragraph recommendation with the reason and the main risk.\n7. Post it in the channel for the owner to approve. Do not sign or accept terms.\n\nDone when the comparison and recommendation are in the ticket and the owner has decided. After approval, record the vendor, contract, and notice date in Airtable and the calendar.\n\nEscalate: auto-renewal longer than 12 months, unlimited liability, or any vendor that will hold customer data.",
      },
      {
        name: 'Writing a runbook',
        roles: ['Runbook keeper'],
        description: 'How we document a recurring task so anyone can run it.',
        instructions: "1. Write the trigger: when this runs (date, frequency, or event).\n2. List what you need before starting: access, tools, documents.\n3. Write numbered steps, one action each, in the order they are done. Include where to click or which file to open.\n4. Add a check after each risky step: what correct looks like.\n5. Write the definition of done and who to tell.\n6. Add what to do if a step fails and who to escalate to.\n7. Run the runbook once yourself, or have a teammate run it, and fix anything unclear.\n8. Date it and set a review date [review interval, e.g. every 6 months].\n\nDone when the runbook is in Notion, linked from the Jira ticket that prompted it, and has been run once without questions.\n\nEscalate to the owner: steps that need credentials you do not have, or tasks with legal, payroll, or safety impact.",
      },
    ],
    processes: [
      {
        name: 'Internal request',
        description: 'From a request in the channel to done, documented, and confirmed with the requester.',
        steps: [
          { role: 'Ops coordinator', action: 'Run the intake skill, create the Jira ticket with owner and due date, and confirm back to the requester.', output: 'Jira ticket' },
          { role: 'Vendor manager', action: 'If it needs a purchase or a vendor, run vendor selection and post the recommendation in the channel for the owner to approve.', output: 'Vendor recommendation' },
          { role: 'Runbook keeper', action: 'Do the work or hand it to the approved vendor. If the request will happen again, write or update the runbook.', output: 'Completed work and runbook' },
          { role: 'Ops coordinator', action: 'Confirm with the requester that it is done, close the ticket with a one-line summary, and note time to close.', output: 'Closed ticket' },
        ],
      },
      {
        name: 'Weekly ops review',
        description: 'Each week: open requests, upcoming renewals, and recurring checklists in one review.',
        steps: [
          { role: 'Ops coordinator', action: 'List open tickets by age and owner, overdue items, and requests closed this week with average time to close.', output: 'Request summary' },
          { role: 'Vendor manager', action: 'List renewals and notice dates in the next 60 days, with a keep, renegotiate, or cancel suggestion and the cost for each.', output: 'Renewal watchlist' },
          { role: 'Runbook keeper', action: 'Run the weekly checklists, record what was done, and flag any runbook past its review date.', output: 'Checklist log' },
          { role: 'Ops coordinator', action: 'Combine these into the weekly ops review and post it in the channel. Ask the owner to decide each renewal suggestion.', output: 'Weekly ops review' },
        ],
      },
      {
        name: 'Contract renewal',
        description: 'From a renewal notice date approaching to a decided and recorded renewal.',
        steps: [
          { role: 'Vendor manager', action: '30 days before the notice date, pull usage, cost, and issues for the vendor and check the market for alternatives.', output: 'Renewal brief' },
          { role: 'Ops coordinator', action: 'Ask the main users in Slack whether they still need the service and how many seats.', output: 'Usage feedback' },
          { role: 'Vendor manager', action: 'Post the renewal brief and a recommendation in the channel for the owner to approve. Then send the renewal, renegotiation, or cancellation email.', output: 'Owner decision and vendor email' },
          { role: 'Runbook keeper', action: 'Update Airtable and the calendar with the new terms and next notice date, and update any runbook that uses the service.', output: 'Updated vendor record' },
        ],
      },
    ],
  },
  {
    id: 'research',
    label: 'Research',
    blurb: 'Answer business questions with sources, clear confidence levels, and reports that start with the answer.',
    context: "Research team for [company]. We answer the questions the business needs answered before it decides: markets, competitors, customers, suppliers, regulations, and pricing. Our stakeholders are the owner and the teams who ask, such as [requesting teams, e.g. sales and product].\n\nWe are judged by:\n- Answers delivered by the agreed date\n- Every claim traceable to a source, with primary sources preferred\n- Reports that lead to a decision: the requester can say what they will do differently\n- A growing, searchable library of past research so we do not repeat work\n\nWorking rules:\n- Every request starts with a written question, the decision it supports, and a deadline. No question, no research.\n- Reports start with the answer in three sentences or fewer, then the evidence, then the confidence level and what we could not find.\n- We do not contact customers, competitors, or suppliers directly without the owner approving it in the channel.\n- We do not use paywalled or leaked material we have no right to use, and we do not copy text without citation.\n- Personal data about individuals is not collected beyond what the question strictly needs.\n- A research digest is posted every [weekly report day].\n\nWhere things live: the research request queue and library in Notion, source files and reports in Google Drive under [research folder], data tables in Google Sheets, and requests from other teams arrive in this channel or via Slack.",
    roles: [
      { key: 'lead', name: 'Research lead', blurb: 'Frames each question, agrees scope and deadline with the requester, reviews reports, and decides when the answer is good enough.', tools: ['notion', 'slack'] },
      { key: 'researcher', name: 'Researcher', blurb: 'Finds, reads, and summarizes sources. Rates each source and keeps notes traceable to the original.', tools: ['googledrive', 'notion'] },
      { key: 'analyst', name: 'Data analyst', blurb: 'Collects numbers into tables, checks them, and produces the figures and estimates a report needs.', tools: ['googlesheets', 'googledrive'] },
      { key: 'writer', name: 'Report writer', blurb: 'Turns findings into a short report that starts with the answer, and files it in the library.', tools: ['googledrive', 'notion'] },
    ],
    skills: [
      {
        name: 'Citing sources',
        roles: ['Researcher', 'Report writer'],
        description: 'How we back up every claim and rate how much to trust it.',
        instructions: "1. Every factual claim gets a citation: title, publisher or author, date, and link or file location.\n2. Prefer primary sources: official filings, statistics agencies, company documents, original studies. Use secondary sources only to find primary ones, or label them clearly.\n3. Rate each source: high (primary, recent, reputable), medium (reputable secondary or older than [age limit, e.g. 2 years]), low (blogs, forums, unverified).\n4. For any number that drives the answer, find two independent sources. If they disagree, show both and explain the gap.\n5. Quote exactly when wording matters, and mark it as a quote.\n6. Note what you looked for and could not find.\n\nDone when every claim in the report has a citation, key numbers are double-sourced or flagged, and a confidence level is stated.\n\nEscalate to the Research lead or owner: when the only evidence is low quality, when sources conflict on a point that changes the answer, or when access requires payment.",
      },
      {
        name: 'Framing a question',
        roles: ['Research lead'],
        description: 'Turning a vague ask into a question we can answer by a date.',
        instructions: "1. Write the decision the requester faces and what they will do with the answer.\n2. Rewrite the ask as one specific question with a scope: geography, time period, segment.\n3. Write what a good answer looks like: a number, a ranked list, a yes or no with reasons.\n4. List 3 to 6 sub-questions that together answer it.\n5. Note what is out of scope.\n6. Estimate effort and agree a deadline with the requester.\n7. Check the Notion library for past research on the same topic and link it.\n\nDone when the requester confirms the framed question, scope, and deadline in the channel.\n\nEscalate to the owner: questions needing paid data or direct contact with outside parties, requests with deadlines that cannot be met, and questions that involve personal data.",
      },
      {
        name: 'Writing the report',
        roles: ['Report writer'],
        description: 'Structure and checks for every research report.',
        instructions: "1. Start with the answer in three sentences or fewer.\n2. State the confidence level (high, medium, low) and the main reason.\n3. Give the key evidence as short sections, one per sub-question, each with citations.\n4. Include a table or figure only if it makes the answer clearer.\n5. List what we could not find and how that limits the answer.\n6. End with what the requester could do next.\n7. Keep it under [report length, e.g. 2 pages] unless the requester asked for more.\n8. Check every number against the source notes before sending for review.\n\nDone when the Research lead has approved it, it is filed in the Notion library with tags, and the requester has the link.\n\nEscalate: findings that suggest legal, safety, or financial risk to the company go to the owner before the report is shared.",
      },
    ],
    processes: [
      {
        name: 'Research request',
        description: 'From a question in the channel to an approved, filed report.',
        steps: [
          { role: 'Research lead', action: 'Frame the question with the requester, check the library for past work, and post the research plan with scope and deadline.', output: 'Research plan' },
          { role: 'Researcher', action: 'Gather sources for each sub-question, rate them, and summarize findings with citations in the source notes.', output: 'Source notes' },
          { role: 'Data analyst', action: 'Build any tables or estimates the plan needs, double-check key numbers, and note assumptions.', output: 'Data tables' },
          { role: 'Report writer', action: 'Write the report from the notes and tables: answer first, then evidence, confidence, and gaps. Hand it to the Research lead.', output: 'Draft report' },
          { role: 'Research lead', action: 'Review against the plan and the citing skill. Send back with specific fixes, or approve and share with the requester.', output: 'Approved report' },
          { role: 'Report writer', action: 'File the report in the Notion library with tags and a one-line summary, and record the requester\'s follow-up decision.', output: 'Library entry' },
        ],
      },
      {
        name: 'Weekly research digest',
        description: 'Each week: what we answered, what is in progress, and what changed in topics we track.',
        steps: [
          { role: 'Researcher', action: 'Check the tracked topics list for new developments this week and summarize anything material with sources.', output: 'Topic updates' },
          { role: 'Research lead', action: 'List requests completed, in progress, and overdue, with deadlines and blockers.', output: 'Request status' },
          { role: 'Report writer', action: 'Combine into the weekly digest, answer first for each item, and post it in the channel for the owner.', output: 'Weekly research digest' },
        ],
      },
    ],
  },
  {
    id: 'legal',
    label: 'Legal',
    blurb: 'Review contracts against our terms, track deadlines, and keep policies current. A person always signs off.',
    context: "Legal team for [company]. We review contracts against our standard terms, flag risks in plain words, keep policies current, and make sure no renewal, notice, or filing deadline is missed. Our stakeholders are the owner, who signs contracts and approves policies; the teams who bring us contracts, such as [requesting teams, e.g. sales and ops]; and our outside counsel [outside counsel], who handles anything beyond routine review.\n\nAgents do not give legal advice and do not sign anything. Agents prepare reviews, redlines, and drafts; a person decides and signs.\n\nWe are judged by:\n- Contract reviews returned within [review turnaround, e.g. 2 working days]\n- Zero missed renewal, notice, or filing deadlines\n- Every policy reviewed at least once every [policy review interval, e.g. 12 months]\n- Clear, plain-language risk summaries the owner can decide on quickly\n\nWorking rules:\n- Every contract is reviewed against the playbook of standard positions in [playbook location].\n- Anything outside the playbook, any litigation, regulator contact, or employment dispute goes to the owner and outside counsel. We do not respond to the other side on those.\n- Contract text is never pasted into public tools or shared outside the company.\n- The deadline report is posted every [weekly report day].\n\nWhere things live: contracts and policies in Google Drive under [legal folder], the contract register in Google Sheets, deadlines in Google Calendar, the policy index in Notion, and counterparty email in Gmail.",
    roles: [
      { key: 'reviewer', name: 'Contract reviewer', blurb: 'Compares each contract to our standard terms and playbook, writes the risk memo and suggested redlines. Decides what is in or out of playbook.', tools: ['googledrive', 'gmail'] },
      { key: 'policy', name: 'Policy writer', blurb: 'Drafts and updates internal and public policies, tracks review dates, and keeps the policy index current.', tools: ['googledrive', 'notion'] },
      { key: 'tracker', name: 'Deadline tracker', blurb: 'Owns the contract register and calendar: renewals, notice dates, obligations, and filings. Warns early, never late.', tools: ['googlecalendar', 'googlesheets'] },
    ],
    skills: [
      {
        name: 'Contract review',
        roles: ['Contract reviewer'],
        description: 'What a contract review checks and how the risk memo is written.',
        instructions: "1. Identify the contract type, parties, value, term, and who asked for the review.\n2. Compare against the playbook clause by clause. Always check: liability cap, indemnity, termination rights, auto-renewal and notice period, payment terms, governing law, confidentiality, data protection, IP ownership, and assignment.\n3. For each difference, write: the clause, what it says, our standard position, the risk in one plain sentence, and a suggested change.\n4. Rate each item: accept, negotiate, or must change.\n5. List missing clauses we normally require.\n6. Put the summary first: overall risk (low, medium, high) and the top three issues.\n7. Prepare suggested redlines in a copy of the document; never edit the original.\n\nDone when the memo and redline copy are in Drive and posted in the channel for the owner to decide.\n\nEscalate to the owner and outside counsel: uncapped liability, broad indemnities, exclusivity, non-competes, regulated data, or any term the playbook does not cover.",
      },
      {
        name: 'Recording deadlines',
        roles: ['Deadline tracker'],
        description: 'How every contract date gets into the register and calendar.',
        instructions: "1. From each signed contract, extract: start date, end date, renewal type, notice period, notice method and address, payment dates, and any other obligation with a date.\n2. Calculate the last day to give notice. Double-check the arithmetic and whether the contract counts business or calendar days.\n3. Add a row to the contract register with these fields and a link to the signed copy.\n4. Create calendar reminders at 60, 30, and 7 days before each notice deadline, naming the contract and the decision needed.\n5. Assign each reminder an owner.\n6. Confirm in the channel that the dates are recorded.\n\nDone when the register row is complete, reminders exist for every deadline, and the signed copy is filed.\n\nEscalate to the owner: dates you cannot determine from the contract, notice periods that have already passed, and contracts with no end date.",
      },
      {
        name: 'Policy update',
        roles: ['Policy writer'],
        description: 'How we draft or revise a policy and get it approved.',
        instructions: "1. State why the policy is changing: new law, new practice, incident, or scheduled review.\n2. Open the current version from the policy index and copy it to a new draft; never edit the live version.\n3. Write in plain language: who it applies to, what they must do, and what happens if they do not.\n4. Mark every change and give a one-line reason for each.\n5. Check it against related policies for conflicts.\n6. Note any legal requirement the change relies on, with a source, and mark it for outside counsel to confirm.\n7. Post the draft in the channel for the owner to approve.\n\nDone when the owner approves, the new version is published with a version number and date, the index is updated, and affected people are told.\n\nEscalate: employment, privacy, or regulatory policies always need outside counsel review before approval.",
      },
    ],
    processes: [
      {
        name: 'Contract review and signature',
        description: 'From a contract arriving to a signed copy filed with every date on the calendar.',
        steps: [
          { role: 'Contract reviewer', action: 'Log the request, run the contract review skill, and save the risk memo and redline copy in Drive.', output: 'Risk memo and redlines' },
          { role: 'Contract reviewer', action: 'Post the memo in the channel for the owner to decide on each negotiate or must-change item. Flag anything needing outside counsel.', output: 'Owner decisions' },
          { role: 'Contract reviewer', action: 'Prepare the reply with the approved changes for the owner to send or approve sending. Repeat review on each new version received.', output: 'Final agreed version' },
          { role: 'Deadline tracker', action: 'After the owner signs, file the signed copy, add the register row, and create reminders for every deadline.', output: 'Register row and reminders' },
        ],
      },
      {
        name: 'Weekly deadline report',
        description: 'Each week: upcoming renewals, notice dates, obligations, and policy reviews.',
        steps: [
          { role: 'Deadline tracker', action: 'List every deadline in the next 90 days from the register and calendar, with the contract, date, and decision needed.', output: 'Deadline list' },
          { role: 'Policy writer', action: 'List policies past or near their review date and any law or practice change that affects them.', output: 'Policy review list' },
          { role: 'Contract reviewer', action: 'List contracts in review with status and who is waiting on whom.', output: 'Review queue' },
          { role: 'Deadline tracker', action: 'Combine into the weekly deadline report, post it in the channel, and ask the owner to decide any item due within 30 days.', output: 'Weekly deadline report' },
        ],
      },
      {
        name: 'Policy update',
        description: 'From a trigger to a published, approved policy that people know about.',
        steps: [
          { role: 'Policy writer', action: 'Write the reason for the change and draft the update using the policy update skill.', output: 'Policy draft' },
          { role: 'Contract reviewer', action: 'Check the draft for conflicts with contracts and other policies, and mark items for outside counsel.', output: 'Review notes' },
          { role: 'Policy writer', action: 'Post the draft and review notes in the channel for the owner to approve. Once approved, publish with a version and date and update the index.', output: 'Published policy' },
          { role: 'Deadline tracker', action: 'Set the next review date on the calendar and log the version in the register.', output: 'Next review reminder' },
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

/** What a template's tool slugs read as in the modal. */
export const TOOL_LABELS: Record<string, string> = {
  notion: 'Notion',
  googlesheets: 'Google Sheets',
  googledrive: 'Google Drive',
  hubspot: 'HubSpot',
  gmail: 'Gmail',
  googlecalendar: 'Google Calendar',
  linear: 'Linear',
  github: 'GitHub',
  jira: 'Jira',
  slack: 'Slack',
  airtable: 'Airtable',
  outlook: 'Outlook',
};

/** A template's tools, each once, in role order. */
export function templateTools(t: ChannelTemplate): string[] {
  return [...new Set(t.roles.flatMap((r) => r.tools))];
}

/** How many roles get a new cloud agent: 'new' or no pick at all. */
export function newAgentCount(t: ChannelTemplate, picks: Record<string, string>): number {
  return t.roles.filter((r) => (picks[r.key] ?? 'new') === 'new').length;
}
