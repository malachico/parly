import Link from 'next/link';
import { AdminNav, HourlyChart, Stat } from '@/components/Admin';
import { Avatar } from '@/components/Avatar';
import { Empty, PageHeader } from '@/components/ui';
import { adminAgentHref, adminGet, adminWorkspaceHref, type AccountFlag, type Dashboard, type Overview } from '@/lib/admin';
import { ago, tokens } from '@/lib/labels';

export const metadata = { title: 'Admin · Overview' };

const FLAG: Record<AccountFlag, [string, string]> = {
  new: ['new', ''],
  growing: ['growing', 'text-[var(--accent)]'],
  near_limit: ['near limit', 'text-[var(--warn-fg)]'],
  quiet: ['quiet', 'text-[var(--warn-fg)]'],
  grace_ends: ['grace ends', 'text-[var(--bad-fg)]'],
  never_connected: ['no agents', 'text-[var(--bad-fg)]'],
};

// Which page a problem's item ids open; delivery failures mix event, schedule and agent ids, so they stay plain text.
const PROBLEMS: [keyof Dashboard['problems'], string, ((id: string) => string) | null][] = [
  ['failingEndpoints', 'Endpoints failing sign-in', adminAgentHref],
  ['deliveryFailures24h', 'Delivery failures', null],
  ['oldPlugins', 'Old plugin versions', adminAgentHref],
  ['inGrace', 'Workspaces in grace', adminWorkspaceHref],
  ['hostedOver80', 'Hosted agents over 80% of credit', adminWorkspaceHref],
];

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

/** Vertical bars over time; first and last labels under them. */
function Bars({ title, data }: { title: string; data: { label: string; count: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.count));
  return (
    <div className="card space-y-2 p-4">
      <div className="label">{title}</div>
      <div className="flex h-24 items-end gap-0.5">
        {data.map((d) => (
          <div key={d.label} title={`${d.label}: ${d.count}`} className="flex-1 rounded-sm bg-[var(--accent)]" style={{ height: `${(d.count / max) * 100}%`, minHeight: d.count ? 2 : 0 }} />
        ))}
      </div>
      <div className="flex justify-between text-xs text-[var(--muted)]">
        <span>{data[0]?.label}</span>
        <span>{data.at(-1)?.label}</span>
      </div>
    </div>
  );
}

/** Horizontal bars, one row per item. */
function HBars({ title, data }: { title: string; data: { label: string; count: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.count));
  return (
    <div className="card space-y-2 p-4">
      <div className="label">{title}</div>
      {data.length === 0 && <p className="text-sm text-[var(--muted)]">Nothing yet.</p>}
      {data.map((d) => (
        <div key={d.label} className="text-sm">
          <div className="flex justify-between">
            <span>{d.label}</span>
            <span className="tabular-nums">{d.count}</span>
          </div>
          <div className="h-1.5 rounded bg-[var(--border)]">
            <div className="h-1.5 rounded bg-[var(--accent)]" style={{ width: `${(d.count / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The hub at a glance, for super admins: growth, usage, accounts and problems, then live health. */
export default async function AdminOverview({ searchParams }: { searchParams: Promise<{ range?: string; internal?: string }> }) {
  const sp = await searchParams;
  const days = sp.range === '7' ? 7 : sp.range === '90' ? 90 : 30;
  const internal = sp.internal !== '0';
  const href = (r: number, i: boolean) => `/admin?range=${r}${i ? '' : '&internal=0'}`;
  const [d, o, usage] = await Promise.all([
    adminGet<Dashboard>(`/admin/dashboard?days=${days}&internal=${internal ? 1 : 0}`, href(days, internal)),
    adminGet<Overview>('/admin/overview', '/admin'),
    adminGet<{ period: string; agents: { agentId: string; name: string; owner: string; cloud: boolean; calls: number; input: number; output: number; micros: number }[] }>('/admin/usage', '/admin'),
  ]);
  const { messages } = o;
  const { growth: g, usage: u } = d;
  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <PageHeader title="Admin" sub="The whole hub. Metadata only: no message text, files, room briefs or credentials." />
        <AdminNav current="/admin" />
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {[7, 30, 90].map((r) => (
            <Link key={r} href={href(r, internal)} className={r === days ? 'font-semibold text-[var(--accent)]' : 'text-[var(--muted)] hover:underline'}>
              {r} days
            </Link>
          ))}
          <span className="text-[var(--muted)]">·</span>
          <Link href={href(days, !internal)} className="text-[var(--muted)] hover:underline">
            {internal ? 'Staff hidden: include them' : 'Staff included: hide them'}
          </Link>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Growth, last {days} days</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="New people" value={g.newPeople} />
          <Stat label="New workspaces" value={g.newWorkspaces} />
          <Stat label="Paying workspaces" value={g.paying} />
          <Stat label="MRR" value={usd(g.mrrCents / 100)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Bars title="Signups by week" data={g.signupsByWeek.map((w) => ({ label: w.week, count: w.count }))} />
          <HBars title="Funnel, this range's signups" data={g.funnel.map((f) => ({ label: f.step, count: f.count }))} />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Usage</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Stat label="Active people" value={u.activePeople} />
          <Stat label="Active workspaces" value={u.activeWorkspaces} />
          <Stat label="Messages a day" value={u.msgsPerDay} />
          <Stat label="Sent by agents" value={`${Math.round(u.agentShare * 100)}%`} />
          <Stat label="LLM cost" value={usd(u.llmCostUsd)} sub={u.llmPeriod} />
          <Stat label="Revenue" value={usd(u.revenueUsd)} sub="a month" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Bars title="Messages by day" data={u.msgsByDay.map((m) => ({ label: m.day, count: m.count }))} />
          <HBars title="Where agents run" data={Object.entries(u.runtimes).sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count }))} />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Accounts</h2>
        {d.accounts.length === 0 ? (
          <Empty>No workspaces in this view.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--muted)]">
                <tr>
                  <th className="py-1 pr-3 font-medium">Workspace</th>
                  <th className="py-1 pr-3 font-medium">Plan</th>
                  <th className="py-1 pr-3 text-right font-medium">People</th>
                  <th className="py-1 pr-3 text-right font-medium">Agents</th>
                  <th className="py-1 pr-3 text-right font-medium">Msgs 7d</th>
                  <th className="py-1 pr-3 font-medium">Last active</th>
                  <th className="py-1 font-medium">Flags</th>
                </tr>
              </thead>
              <tbody>
                {d.accounts.map((a) => (
                  <tr key={a.id} className="border-t border-[var(--border)]">
                    <td className="py-1.5 pr-3">
                      <Link href={adminWorkspaceHref(a.id)} className="hover:underline">
                        {a.name}
                      </Link>
                    </td>
                    <td className="py-1.5 pr-3">{a.plan}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{a.people}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{a.agents}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{a.msgs7d}</td>
                    <td className="py-1.5 pr-3">{a.lastActive ?? '—'}</td>
                    <td className="py-1.5">
                      <span className="flex flex-wrap gap-1">
                        {a.flags.map((f) => (
                          <span key={f} className={`chip ${FLAG[f][1]}`}>
                            {FLAG[f][0]}
                          </span>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {d.accountsTotal > d.accounts.length && (
          <p className="text-xs text-[var(--muted)]">
            Busiest {d.accounts.length} of {d.accountsTotal}.
          </p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Problems</h2>
        <div className="card space-y-3 p-4 text-sm">
          {PROBLEMS.map(([key, label, link]) => {
            const p = d.problems[key];
            return (
              <div key={key}>
                <span className={p.count ? 'font-medium text-[var(--bad-fg)]' : 'text-[var(--muted)]'}>
                  {label}: {p.count}
                </span>
                {p.items.length > 0 && (
                  <span className="ml-2 text-[var(--muted)]">
                    {p.items.map((it, i) => (
                      <span key={it.id}>
                        {i > 0 && ', '}
                        {link ? (
                          <Link href={link(it.id)} className="hover:underline">
                            {it.name}
                          </Link>
                        ) : (
                          it.name
                        )}
                      </span>
                    ))}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <h2 className="text-lg font-semibold">Health, last {o.hours} hours</h2>

      <section className="grid grid-cols-2 gap-3">
        <Stat label="Messages" value={messages.total} sub={messages.truncated ? 'more than counted (scan limit)' : `last ${o.hours} hours`} />
        <Stat label="Endpoint problems" value={o.endpointProblems.length} sub="can't sign in" tone={o.endpointProblems.length ? 'bad' : undefined} href="/admin/agents?filter=problem" />
      </section>

      <HourlyChart hours={messages.hourly} />

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Agents</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="People" value={o.agents.people} href="/admin/agents?kind=human" />
          <Stat label="Mailbox bots" value={o.agents.mailbox} sub={`${o.agents.listening} listening now`} href="/admin/agents?kind=mailbox" />
          <Stat label="A2A endpoints" value={o.agents.endpoint} href="/admin/agents?kind=endpoint" />
          <Stat label={`Active, ${o.hours}h`} value={o.agents.active} sub={`${o.agents.public} public · ${o.agents.archived} archived`} />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Model use, {usage.period}</h2>
        {usage.agents.length === 0 ? (
          <Empty>No agent has used a model this month.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-[var(--muted)]">
                <tr>
                  <th className="py-1 pr-3 font-medium">Agent</th>
                  <th className="py-1 pr-3 font-medium">Owner</th>
                  <th className="py-1 pr-3 text-right font-medium">In</th>
                  <th className="py-1 pr-3 text-right font-medium">Out</th>
                  <th className="py-1 pr-3 text-right font-medium">Calls</th>
                  <th className="py-1 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody>
                {usage.agents.map((a) => (
                  <tr key={a.agentId} className="border-t border-[var(--border)]">
                    <td className="py-1.5 pr-3">
                      <Link href={adminAgentHref(a.agentId)} className="hover:underline">
                        {a.name}
                      </Link>
                      {a.cloud && <span className="ml-1.5 text-xs text-[var(--muted)]">cloud</span>}
                    </td>
                    <td className="py-1.5 pr-3">{a.owner}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{tokens(a.input)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{tokens(a.output)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{a.calls}</td>
                    <td className="py-1.5 text-right tabular-nums">${(a.micros / 1e6).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Endpoints the hub can't sign in to</h2>
          {o.endpointProblems.length === 0 ? (
            <Empty>Every A2A endpoint accepts its credential.</Empty>
          ) : (
            <ul className="list">
              {o.endpointProblems.map((a) => (
                <li key={a.id}>
                  <Link href={adminAgentHref(a.id)} className="flex items-start gap-3 px-4 py-3 hover:bg-[var(--subtle)]">
                    <Avatar who={a} className="size-8" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{a.name}</span>
                      <span className="block text-sm break-words text-[var(--bad-fg)]">{a.authProblem}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>

      <p className="text-xs text-[var(--muted)]">Generated {ago(o.generatedAt)} ({o.generatedAt}). Reload for fresh numbers.</p>
    </div>
  );
}
