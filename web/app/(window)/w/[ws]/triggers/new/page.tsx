import Link from 'next/link';
import { AccountPicker } from '@/components/AccountPicker';
import { Icon } from '@/components/Icon';
import { appsHref, triggersHref } from '@/lib/routes';
import { AppSearch } from '@/components/AppSearch';
import { toPerson } from '@/components/Avatar';
import { PeoplePicker } from '@/components/PeoplePicker';
import { cleanTriggerLabel, TriggerFields } from '@/components/ToolsSection';
import { ErrorNote, PageHeader } from '@/components/ui';
import { WherePicker } from '@/components/WherePicker';
import { addScheduleTrigger, addTrigger } from '@/lib/actions';
import { ScheduleForm } from '@/components/ScheduleForm';
import { accountsOf } from '@/lib/appAccounts';
import { hub, meOrLogin, type Agent, type TriggerTypeGroup } from '@/lib/hub';
import { PendingButton } from '@/components/PendingButton';
import { PanelPage } from '@/components/PanelPage';

type Props = { params: Promise<{ ws: string }>; searchParams: Promise<{ error?: string; tq?: string; type?: string }> };

/**
 * Add a trigger, in the Triggers panel: pick what to watch (events of your connected apps, searched as you type), its
 * settings, and the agent that hears about it (searched too) and where.
 */
export default async function NewTrigger({ params, searchParams }: Props) {
  const { ws } = await params;
  const { error, tq, type: slug } = await searchParams;
  const [user, groups, bots] = await Promise.all([
    meOrLogin(),
    hub<TriggerTypeGroup[]>('/me/trigger-types').catch(() => [] as TriggerTypeGroup[]),
    hub<Agent[]>('/agents/bots').catch(() => [] as Agent[]),
  ]);
  const all = groups.flatMap((g) => g.types.map((t) => ({ ...t, toolkit: g.toolkit, app: g.app, accounts: g.accounts })));
  const picked = slug ? all.find((t) => t.slug === slug) : undefined;
  const pickedAccounts = picked ? accountsOf({ accounts: picked.accounts }) : [];
  // Not an app's event but a time: "On a schedule" (it needs no app).
  const timed = slug === 'schedule';
  const events = tq?.trim().toLowerCase();
  // ponytail: matches in the page; every connected app's events are already here
  const matches = events ? all.filter((t) => `${t.app} ${t.name} ${t.description}`.toLowerCase().includes(events)).slice(0, 12) : [];
  const agents = bots.filter((b) => !b.archived && !b.webhookChannel);
  const channels = user.workspaces.flatMap((w) => (w.channels ?? []).filter((c) => !c.archived).map((c) => ({ id: c.id, name: c.name, ws: w.name })));
  const pick = (s: string) => `${triggersHref(ws)}/new?type=${encodeURIComponent(s)}`;
  const chip = 'rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-medium hover:border-[var(--accent)]';

  return (
    <PanelPage ws={ws}>
        <div className="mx-auto max-w-2xl space-y-6">
          <Link href={triggersHref(ws)} title="All triggers" aria-label="All triggers" className="-ml-2 inline-flex size-9 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--subtle)] hover:text-[var(--fg)]">
            <Icon name="back" size={18} />
          </Link>
          <PageHeader title="Add a trigger" sub="Something that happens in one of your apps, or a time, and the agent that hears about it." />
          <ErrorNote error={error} />

          {timed ? (
            <section className="card space-y-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-[var(--muted)]">1. Watch · a time</p>
                  <p className="font-medium">⏰ On a schedule</p>
                  <p className="text-[13px] text-[var(--muted)]">Wakes an agent at set times (every weekday at 9, every hour…) with what to do.</p>
                </div>
                <Link href={`${triggersHref(ws)}/new`} className="text-sm text-[var(--accent)] hover:underline">
                  Change
                </Link>
              </div>
              <ScheduleForm action={addScheduleTrigger.bind(null, ws)} textLabel="4. What should it do each time?" placeholder="e.g. sum up what happened today" submit="Turn on">
                <AgentChoice label="2. Which agent?" agents={agents} />
                <WherePicker label="3. Where?" dmLabel="The agent's DM with you" channels={channels} />
              </ScheduleForm>
            </section>
          ) : groups.length === 0 ? (
            <section className="card space-y-3">
              <Link href={`${triggersHref(ws)}/new?type=schedule`} className={`${chip} inline-block`}>
                ⏰ On a schedule
              </Link>
              <p className="text-sm text-[var(--muted)]">
                Or connect an app (Gmail, GitHub, Calendar, Slack…) in <Link href={appsHref(ws)} className="underline">Apps</Link>, then pick what to watch in it.
              </p>
            </section>
          ) : !picked ? (
            <section className="card space-y-3">
              <h2 className="font-medium">1. What should it watch?</h2>
              <Link href={`${triggersHref(ws)}/new?type=schedule`} className={`${chip} inline-block`}>
                ⏰ On a schedule
              </Link>
              <AppSearch param="tq" placeholder="Search events: new email, pull request, meeting…" label="Search events" />
              {events && matches.length === 0 && <p className="text-sm text-[var(--muted)]">No event matches &ldquo;{tq}&rdquo;.</p>}
              {events ? (
                <ul className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
                  {matches.map((t) => (
                    <li key={t.slug}>
                      <Link href={pick(t.slug)} className="block px-3 py-2.5 text-sm hover:bg-[var(--subtle)]">
                        <span className="font-medium">{cleanTriggerLabel(t.name)}</span> <span className="text-xs text-[var(--muted)]">· {t.app}</span>
                        {t.description && <span className="block truncate text-xs text-[var(--muted)]">{t.description}</span>}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                groups.map((g) => (
                  <div key={g.toolkit} className="space-y-1.5">
                    <p className="text-xs font-medium text-[var(--muted)]">{g.app}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {g.types.slice(0, 6).map((t) => (
                        <Link key={t.slug} href={pick(t.slug)} className={chip}>
                          {cleanTriggerLabel(t.name)}
                        </Link>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </section>
          ) : (
            <section className="card space-y-4">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-[var(--muted)]">1. Watch · {picked.app}</p>
                  <p className="font-medium">{cleanTriggerLabel(picked.name)}</p>
                  {picked.description && <p className="text-[13px] text-[var(--muted)]">{picked.description}</p>}
                </div>
                <Link href={`${triggersHref(ws)}/new`} className="text-sm text-[var(--accent)] hover:underline">
                  Change
                </Link>
              </div>
              <form action={addTrigger.bind(null, ws, picked.slug)} className="space-y-4">
                <AgentChoice label="2. Which agent hears about it?" agents={agents} />
                <AccountPicker accounts={pickedAccounts} appName={picked.app} />
                <TriggerFields type={picked} />
                <WherePicker label="3. Where?" dmLabel="The agent's DM with you" channels={channels} />
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">
                    4. Only some events? <span className="font-normal text-[var(--muted)]">(optional)</span>
                  </span>
                  <input name="contains" autoComplete="off" placeholder="e.g. billing: only events that mention it" className="input w-full" />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">
                    5. What should the agent do? <span className="font-normal text-[var(--muted)]">(optional)</span>
                  </span>
                  <input name="task" autoComplete="off" placeholder="e.g. summarize the PR and review it" className="input w-full" />
                </label>
                <PendingButton className="btn-primary w-full">Turn on</PendingButton>
              </form>
            </section>
          )}
        </div>
    </PanelPage>
  );
}

/** Which agent: the shared picker over your agents, typed to search. */
function AgentChoice({ label, agents }: { label: string; agents: Agent[] }) {
  return <PeoplePicker label={label} name="agentId" kind="agents" required placeholder="Search your agents by name" options={agents.map((a) => toPerson(a))} />;
}
