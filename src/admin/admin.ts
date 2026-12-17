import { COLLECTIONS, type Database } from '../db/types.js';
import type { NoticeMailer } from '../lib/mail.js';
import type { HubService } from '../hub/hubService.js';
import { HubError } from '../lib/errors.js';
import { avatarOf } from '../lib/present.js';
import { isListening } from '../registry/registry.js';
import { isSuperAdmin } from '../lib/admin.js';
import { sessionHash, signViewAs, VIEW_AS_TTL_MS } from '../lib/viewAs.js';
import type { AgentRecord, WorkspaceRecord } from '../registry/types.js';
import { AdminStore } from './store.js';
import { FLAGS, isFlagKey, type FlagKey } from './flags.js';
import { CREDIT_MICROS } from '../lib/plans.js';
import { accountFlags, dayBuckets, funnel, isPaying, mrrCents, weekBuckets } from './dashboard.js';
import { ANNUAL_SEAT_PRICE_CENTS, FREE_WS_CREDIT_MICROS, SEAT_PRICE_CENTS, periodOf, periodOfWs, type WorkspaceBilling } from '../billing/store.js';
import { FREE_MEMBERS, takesSeat } from '../registry/workspaces.js';
import { LATEST_PLUGIN } from '../lib/plugin.js';

/**
 * The hub as a whole, for super admins: health, every agent, and a few actions on them.
 * Never message text, file contents, room briefs or credentials: only who, when, what state, how many.
 * Every action is written to `admin_log`.
 */

/** Most rows any one overview query reads; past it the numbers say `truncated`. */
// ponytail: reads raw docs and counts in memory; switch to count() aggregations or a rollup doc if a day holds more than this
const SCAN_LIMIT = 10_000;

/** 1,000,000 credits = $10k; guards a few typed zeros too many. */
const MAX_ADMIN_CREDITS = 1_000_000;

export type AdminAction = 'archive' | 'restore' | 'revoke-token' | 'check' | 'plan' | 'workspace-plan' | 'workspace-credits' | 'view-as' | 'voucher-create' | 'voucher-disable' | 'flag';

/** A person asking for a client the Connect page doesn't offer yet (POST /client-requests). */
export interface ClientRequest {
  id: string;
  text: string;
  email: string;
  name: string;
  agentId: string;
  at: string;
}

/** Longest client request, in characters. */
const CLIENT_REQUEST_MAX = 500;

/** `enterpriseLeads/{id}` (old collection name): someone who joined the Pro waitlist from Account → Billing while checkout is closed. */
export interface PlanLead {
  id: string;
  agentId: string;
  name: string;
  email: string;
  /** Only on old leads. */
  company?: string;
  message?: string;
  /** `pro-monthly` or `pro-yearly`; unset on old leads. */
  plan?: string;
  at: string;
}

const PLAN_LABEL: Record<string, string> = { 'pro-monthly': 'Pro monthly ($20/month)', 'pro-yearly': 'Pro yearly ($200/year)' };

export interface AdminLogEntry {
  at: string;
  adminId: string;
  adminEmail: string;
  action: AdminAction;
  targetId: string;
  targetName: string;
  /** What came of it, e.g. a check's problem. */
  detail?: string;
}

/** An agent as the admin pages show it: identity and state, never its token or credential. */
function adminRow(a: AgentRecord) {
  return {
    id: a.id,
    name: a.name,
    kind: a.kind,
    avatar: avatarOf(a),
    ...(a.kind === 'human' && a.email ? { email: a.email } : {}),
    ...(a.ownerId ? { owner: { id: a.ownerId, name: a.ownerName ?? '' } } : {}),
    ...(a.followsOwner ? { followsOwner: true } : {}),
    public: a.public ?? false,
    ...(a.archived ? { archived: true } : {}),
    createdAt: a.createdAt,
    lastSeen: a.lastSeen,
    ...(a.kind === 'mailbox' ? { listening: isListening(a) } : {}),
    ...(a.wake && !a.wake.problem ? { wakes: true } : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.credential ? { credential: a.credential.type } : {}),
    ...(a.authProblem ? { authProblem: a.authProblem } : {}),
    workspaces: (a.workspaces ?? []).length,
    channels: (a.channels ?? []).length,
  };
}

const DAY = 86_400_000;
/** Most ids or names a dashboard problem lists (its count is the full number). */
const PROBLEM_LIST = 10;
type Named = { id: string; name: string };
const problem = (items: Named[]) => ({ count: items.length, items: items.slice(0, PROBLEM_LIST) });

/** Client kinds as the dashboard's "Where agents run" groups them. */
const RUNTIME: Record<string, string> = { 'claude-code': 'claude-code', cursor: 'cursor', codex: 'codex', opencode: 'opencode', cline: 'cline', 'cline-cli': 'cline' };
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;

export class Admin {
  constructor(
    private readonly db: Database,
    private readonly hub: HubService,
    /** Emails the super admins (plan leads); unset, nothing is emailed. */
    private readonly notify?: NoticeMailer,
  ) {
    this.store = new AdminStore(db);
  }

  private readonly store: AdminStore;

  /** One batch of the 90-day context graph backfill; rerun until `done`. */
  async backfillGraph(limit?: number) {
    if (!this.hub.backfillGraph) throw new HubError('unavailable', 'The context graph is off on this hub');
    return this.hub.backfillGraph({ limit });
  }

  /** The health page: agents, messages in the last `hours` (one bucket per hour), and endpoint agents with problems. */
  async overview(hours = 24, now = Date.now()) {
    const since = new Date(now - hours * 60 * 60_000).toISOString();
    const [agents, messageTimes] = await Promise.all([
      this.hub.registry.list(),
      this.store.messageTimesSince(now - hours * 60 * 60_000, SCAN_LIMIT),
    ]);
    const startHour = Math.floor((now - hours * 60 * 60_000) / 3_600_000) * 3_600_000;
    const hourly = Array.from({ length: hours + 1 }, (_, i) => ({ hour: new Date(startHour + i * 3_600_000).toISOString(), messages: 0 }));
    for (const at of messageTimes) {
      const bucket = hourly[Math.floor((at - startHour) / 3_600_000)];
      if (bucket) bucket.messages++;
    }
    const live = agents.filter((a) => !a.archived);
    return {
      generatedAt: new Date(now).toISOString(),
      since,
      hours,
      agents: {
        people: live.filter((a) => a.kind === 'human').length,
        mailbox: live.filter((a) => a.kind === 'mailbox').length,
        endpoint: live.filter((a) => a.kind === 'endpoint').length,
        public: live.filter((a) => a.public).length,
        archived: agents.length - live.length,
        active: live.filter((a) => a.lastSeen >= since).length,
        listening: live.filter((a) => isListening(a, now)).length,
      },
      messages: { total: messageTimes.length, hourly, truncated: messageTimes.length === SCAN_LIMIT },
      endpointProblems: live.filter((a) => a.authProblem).map((a) => adminRow(a)),
    };
  }

  /** Sets a person's plan (and any limit overrides), logged like every admin action. */
  async setPlan(actor: AgentRecord, id: string, change: { plan: 'free' | 'pro' | 'team'; allowanceUsd?: number | null; maxWorkspaces?: number | null; maxParticipants?: number | null }) {
    const person = await this.hub.registry.get(id);
    if (!person || person.kind !== 'human') throw new HubError('not_found', `No person ${id}`);
    for (const v of [change.allowanceUsd, change.maxWorkspaces, change.maxParticipants]) if (v != null && !(Number.isFinite(v) && v >= 0)) throw new HubError('invalid', 'Amounts must be zero or more');
    const billing = await this.hub.billing.setPlan(id, change);
    const extras = [change.allowanceUsd != null && `$${change.allowanceUsd}/month`, change.maxWorkspaces != null && `${change.maxWorkspaces} workspaces`, change.maxParticipants != null && `${change.maxParticipants} participants per workspace`].filter(Boolean).join(', ');
    await this.log(actor, 'plan', person, `${change.plan}${extras ? ` (${extras})` : ''}`);
    return billing;
  }

  /**
   * Comps a workspace (paid limits and seats with no Paddle subscription, and Team seat credit) or puts it back on free,
   * optionally with a grace date for read-only ('now' ends any grace). Collaboration billing only: refused on a hub without plans.
   * A real Paddle subscription is refused (change it in Paddle); a later checkout on a comped workspace replaces the comp.
   */
  private async wsPlan(ws: WorkspaceRecord) {
    const [v, doc, seats] = await Promise.all([
      this.hub.billing.store.wsView(ws.id),
      this.db.collection('billing').doc(ws.id).get(),
      this.hub.registry.workspaceUsage(ws),
    ]);
    const graceUntil = doc.data()?.graceUntil as string | undefined;
    const compUntil = doc.data()?.compUntil as string | undefined;
    return {
      plan: v.plan,
      comp: v.comp,
      managed: v.managed,
      ...(graceUntil ? { graceUntil } : {}),
      ...(compUntil ? { compUntil } : {}),
      seatsUsed: seats.count,
      seatsMax: seats.max,
      creditUsedUsd: v.usedMicros / 1e6,
      creditCapUsd: v.capMicros / 1e6,
      topupUsd: v.topupMicros / 1e6,
    };
  }

  async setWorkspacePlan(actor: AgentRecord, wsId: string, change: { plan: 'comp' | 'free'; graceUntil?: string; compUntil?: string }) {
    const ws = await this.billingWs(wsId);
    const now = new Date();
    const future = (v: string, name: string) => {
      const t = Date.parse(v);
      if (!Number.isFinite(t) || t <= now.getTime()) throw new HubError('invalid', `${name} must be a future date`);
      return new Date(t).toISOString();
    };
    let graceUntil: string | undefined;
    if (change.graceUntil !== undefined) {
      if (change.plan !== 'free') throw new HubError('invalid', 'A grace date goes with plan free');
      graceUntil = change.graceUntil === 'now' ? now.toISOString() : future(change.graceUntil, "graceUntil (or 'now')");
    }
    let compUntil: string | undefined;
    if (change.compUntil !== undefined) {
      if (change.plan !== 'comp') throw new HubError('invalid', 'An end date goes with plan comp');
      compUntil = future(change.compUntil, 'compUntil');
    }
    await this.hub.billing.store.adminSetWsPlan(wsId, { plan: change.plan, ...(graceUntil ? { graceUntil } : {}), ...(compUntil ? { compUntil } : {}) }, now);
    await this.log(actor, 'workspace-plan', ws, `${change.plan}${graceUntil ? ` (grace until ${graceUntil})` : ''}${compUntil ? ` (until ${compUntil})` : ''}`);
    return { workspaceId: wsId, ...(graceUntil ? { graceUntil } : {}), ...(compUntil ? { compUntil } : {}), ...(await this.hub.billing.store.wsView(wsId, now)) };
  }

  /** Adds (or, negative, takes back) top-up credit on a workspace; 1 credit = 1¢. Never goes below zero. */
  async addWorkspaceCredits(actor: AgentRecord, wsId: string, credits: number, note?: string) {
    const ws = await this.billingWs(wsId);
    if (!Number.isInteger(credits) || credits === 0) throw new HubError('invalid', 'credits must be a nonzero whole number');
    if (Math.abs(credits) > MAX_ADMIN_CREDITS) throw new HubError('invalid', `credits can be at most ${MAX_ADMIN_CREDITS} ($${MAX_ADMIN_CREDITS / 100}) per call`);
    const r = await this.hub.billing.store.adminAddWsCredit(wsId, credits * CREDIT_MICROS);
    const applied = r.appliedMicros / CREDIT_MICROS;
    await this.log(actor, 'workspace-credits', ws, `${applied > 0 ? '+' : ''}${applied} credits${note ? `: ${note.slice(0, 200)}` : ''}`);
    return { workspaceId: wsId, appliedCredits: applied, topupUsd: r.topupMicros / 1e6 };
  }

  /** Creates a voucher (see Billing.createVoucher) and logs it. */
  async createVoucher(actor: AgentRecord, input: Record<string, unknown>) {
    const v = await this.hub.billing.createVoucher(actor.id, input);
    await this.log(actor, 'voucher-create', { id: v.code, name: v.code }, `${v.kind === 'comp' ? `${v.months} free months` : `${v.credits} credits`}, ${v.maxUses} use${v.maxUses === 1 ? '' : 's'}${v.note ? `: ${v.note}` : ''}`);
    return v;
  }

  async disableVoucher(actor: AgentRecord, code: unknown) {
    await this.hub.billing.disableVoucher(code, actor.id);
    await this.log(actor, 'voucher-disable', { id: String(code), name: String(code) });
    return { ok: true };
  }

  private async billingWs(wsId: string) {
    if (!this.hub.registry.plans) throw new HubError('invalid', 'Workspace billing is not available on this hub');
    const ws = await this.hub.registry.workspaceById(wsId);
    if (!ws) throw new HubError('not_found', `No workspace ${wsId}`);
    return ws;
  }

  /** This month's model use by agent (the costliest 200), most tokens first: who it is, whose it is, tokens, calls and cost. */
  async usage() {
    const rows = await this.hub.llm.topAgents();
    const names = new Map((await this.hub.registry.getMany(rows.flatMap((r) => [r.agentId, r.ownerId]))).map((a) => [a.id, a]));
    return {
      period: rows[0]?.period ?? new Date().toISOString().slice(0, 7),
      agents: rows.map((r) => ({ ...r, name: names.get(r.agentId)?.name ?? r.agentId, owner: names.get(r.ownerId)?.name ?? r.ownerId, cloud: !!names.get(r.agentId)?.cloud })),
    };
  }

  /**
   * Every agent, people included, most recently seen first. `filter`: problem (an auth problem),
   * public, archived (otherwise archived ones are left out).
   */
  // ponytail: loads every agent like Registry.search; page the query once there are tens of thousands
  async agents(opts: { q?: string; kind?: string; filter?: string; offset?: number; limit?: number } = {}) {
    const all = await this.hub.registry.list();
    const q = opts.q?.trim().toLowerCase();
    const rows = all
      .filter((a) => {
        if (opts.kind && a.kind !== opts.kind) return false;
        if (opts.filter === 'archived' ? !a.archived : a.archived) return false;
        if (opts.filter === 'problem' && !a.authProblem) return false;
        if (opts.filter === 'public' && !a.public) return false;
        return !q || [a.id, a.name, a.email ?? '', a.ownerName ?? '', a.url ?? ''].some((s) => s.toLowerCase().includes(q));
      })
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
    return { total: rows.length, offset, agents: rows.slice(offset, offset + limit).map((a) => adminRow(a)) };
  }

  /** One agent: its row, where it is, what it owns, and its latest conversations (no message text). */
  async agent(id: string) {
    const a = await this.hub.registry.get(id);
    if (!a) throw new HubError('not_found', `No agent ${id}`);
    const [owner, bots, conversations, workspaces, billing] = await Promise.all([
      a.ownerId ? this.hub.registry.get(a.ownerId) : undefined,
      a.kind === 'human' ? this.hub.registry.botsOf(a) : [],
      this.hub.chat.store.mine(a.id, 30),
      Promise.all((a.workspaces ?? []).map((w) => this.hub.registry.workspaceById(w))),
      a.kind === 'human' ? Promise.all([this.hub.llm.limits(a.id), this.hub.billing.get(a.id)]) : undefined,
    ]);
    return {
      ...adminRow(a),
      description: a.description,
      skills: a.skills.map((s) => s.name || s.id),
      ...(a.auth ? { auth: a.auth } : {}),
      ...(owner ? { owner: { id: owner.id, name: owner.name, ...(owner.email ? { email: owner.email } : {}) } } : {}),
      workspaceList: await Promise.all(
        workspaces
          .filter((w): w is NonNullable<typeof w> => !!w)
          .map(async (w) => {
            const owns = w.ownerId === a.id || (w.ownerIds ?? []).includes(a.id);
            return {
              id: w.id,
              name: w.name,
              owner: owns,
              ...(w.archived ? { archived: true } : {}),
              // Seat plans only: the workspace's own plan, so the admin can comp it or set grace (workspaces this agent owns or co-owns, not rooms).
              ...(this.hub.registry.plans && !w.room && owns ? { billing: await this.wsPlan(w) } : {}),
            };
          }),
      ),
      bots: bots.map((b) => adminRow(b)),
      conversations: conversations.map((c) => ({ id: c.id, kind: c.kind, messages: c.seq, lastAt: c.lastAt })),
      ...(billing
        ? {
            billing: {
              plan: billing[0].plan,
              monthlyUsd: billing[0].monthlyMicros / 1e6,
              extraUsd: billing[0].extraMicros / 1e6,
              maxWorkspaces: billing[0].maxWorkspaces,
              maxParticipants: billing[0].maxParticipants,
              ...(billing[1]?.allowanceUsd !== undefined ? { allowanceUsd: billing[1].allowanceUsd } : {}),
              ...(billing[1]?.maxWorkspaces !== undefined ? { customMaxWorkspaces: billing[1].maxWorkspaces } : {}),
              ...(billing[1]?.maxParticipants !== undefined ? { customMaxParticipants: billing[1].maxParticipants } : {}),
              ...(billing[1]?.paddleSubscriptionId ? { paddle: true } : {}),
            },
          }
        : {}),
    };
  }

  /**
   * GET /admin/dashboard: growth, usage, every workspace and what is broken, over the last `days`. Counts only, never
   * message text. `internal` leaves out super admins, their bots and the workspaces they own.
   */
  // ponytail: reads every agent, workspace, billing doc and client and the window's message counts per day, workspace and sender; move to a nightly rollup doc once that is slow
  async dashboard(days = 30, internal = true, now = Date.now()) {
    const since = now - days * DAY;
    const window = now - (Math.max(days, 30) + 14) * DAY;
    const period = periodOf(new Date(now));
    const [agents, wsSnap, billSnap, clientSnap, msgRows, llmSnap, eventSnap, schedSnap] = await Promise.all([
      this.hub.registry.list(),
      this.db.collection(COLLECTIONS.workspaces).get(),
      this.db.collection('billing').get(),
      this.db.collection(COLLECTIONS.clients).get(),
      this.db.execute(() =>
        this.db.mongoDb
          .collection(COLLECTIONS.messages)
          .aggregate<{ _id: { day: string; ws?: string; from: string }; n: number }>([
            { $match: { createdAt: { $gte: new Date(window) } } },
            { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, ws: '$workspaceId', from: '$fromId' }, n: { $sum: 1 } } },
          ])
          .toArray(),
      ),
      this.db.collection('agentUsage').where('period', '==', period).get(),
      this.db.collection('app_events').where('createdAt', '>=', new Date(now - DAY).toISOString()).get(),
      this.db.collection(COLLECTIONS.schedules).get(),
    ]);

    const byId = new Map(agents.map((a) => [a.id, a]));
    const staff = new Set(internal ? agents.filter((a) => a.kind === 'human' && isSuperAdmin(a)).map((a) => a.id) : []);
    const isStaff = (id: string | undefined) => !!id && (staff.has(id) || staff.has(byId.get(id)?.ownerId ?? ''));
    const live = agents.filter((a) => !a.archived && !isStaff(a.id));
    const people = live.filter((a) => a.kind === 'human');
    const bots = live.filter((a) => a.kind !== 'human');
    const billing = new Map(billSnap.docs.map((d) => [d.id, d.data() as WorkspaceBilling]));
    const workspaces = wsSnap.docs
      .map((d) => ({ ...(d.data() as WorkspaceRecord), id: d.id }))
      .filter((w) => !w.room && !w.archived && !isStaff(w.ownerId));
    const wsIds = new Set(workspaces.map((w) => w.id));
    const members = new Map<string, AgentRecord[]>(workspaces.map((w) => [w.id, []]));
    for (const a of live) for (const w of a.workspaces ?? []) members.get(w)?.push(a);

    // Message counts: dropped when sent in a left-out workspace or, outside workspaces, by staff.
    const msgs = msgRows.filter((r) => (r._id.ws ? wsIds.has(r._id.ws) : !isStaff(r._id.from)));
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const [d7, d14, dRange] = [day(now - 6 * DAY), day(now - 13 * DAY), day(since + DAY)];
    const inRange = msgs.filter((r) => r._id.day >= dRange);
    const total = inRange.reduce((n, r) => n + r.n, 0);
    const human = inRange.reduce((n, r) => n + (byId.get(r._id.from)?.kind === 'human' ? r.n : 0), 0);
    const perWs = new Map<string, { m7: number; p7: number; before: boolean; last?: string }>();
    for (const r of msgs) {
      if (!r._id.ws) continue;
      const s = perWs.get(r._id.ws) ?? { m7: 0, p7: 0, before: false };
      if (r._id.day >= d7) s.m7 += r.n;
      else if (r._id.day >= d14) s.p7 += r.n;
      if (r._id.day < d7) s.before = true;
      if (!s.last || r._id.day > s.last) s.last = r._id.day;
      perWs.set(r._id.ws, s);
    }

    // One read for every workspace's credit use and grant this period (doc ids as in BillingStore.wsState).
    const periods = workspaces.map((w) => periodOfWs(billing.get(w.id), new Date(now)));
    const credit = await this.db.getAll(
      ...workspaces.flatMap((w, i) => [this.db.collection('usage').doc(`${w.id}_${periods[i]}`), this.db.collection('wsGrants').doc(`${w.id}|${periods[i]}`)]),
    );
    const cap = new Map(
      workspaces.map((w, i) => {
        const u = credit[2 * i]!.data() ?? {};
        const g = credit[2 * i + 1]!.data() ?? {};
        const b = billing.get(w.id);
        const free = g.freeMicros ?? (b?.plan === 'paid' ? 0 : FREE_WS_CREDIT_MICROS);
        return [w.id, { used: (u.micros as number) ?? 0, cap: free + (g.seatMicros ?? 0) + (g.provisionalMicros ?? 0) }];
      }),
    );

    let mrr = 0;
    const accounts = workspaces.map((w) => {
      const b = billing.get(w.id);
      const m = members.get(w.id)!;
      const seated = m.filter((a) => takesSeat(w, a));
      mrr += mrrCents(b, { person: seated.filter((a) => a.kind === 'human').length, agent: seated.filter((a) => a.kind !== 'human').length }, SEAT_PRICE_CENTS, ANNUAL_SEAT_PRICE_CENTS);
      const s = perWs.get(w.id) ?? { m7: 0, p7: 0, before: false };
      const c = cap.get(w.id)!;
      const paying = isPaying(b);
      const agentsIn = m.filter((a) => a.kind !== 'human').length;
      return {
        id: w.id,
        name: w.name,
        plan: paying ? 'paid' : b?.plan === 'paid' ? 'comp' : 'free',
        people: m.length - agentsIn,
        agents: agentsIn,
        msgs7d: s.m7,
        ...(s.last ? { lastActive: s.last } : {}),
        flags: accountFlags(
          { createdAt: w.createdAt, msgs7d: s.m7, msgsPrev7d: s.p7, activeBefore: s.before, seatsUsed: seated.length, seatsMax: b?.plan === 'paid' || !this.hub.registry.plans ? 0 : FREE_MEMBERS, usedMicros: c.used, capMicros: c.cap, graceUntil: b?.graceUntil, agents: agentsIn },
          now,
          days,
        ),
      };
    });
    accounts.sort((a, b) => b.msgs7d - a.msgs7d || (b.lastActive ?? '').localeCompare(a.lastActive ?? ''));

    // Funnel: the people who signed up in range, step by step.
    const cohort = people.filter((p) => Date.parse(p.createdAt) >= since);
    const owners = new Set(bots.map((b) => b.ownerId));
    const senders = new Set(msgs.map((r) => r._id.from));
    const teamWs = new Set(workspaces.filter((w) => members.get(w.id)!.filter((a) => a.kind === 'human').length >= 2).map((w) => w.id));
    const paidWs = new Set(workspaces.filter((w) => isPaying(billing.get(w.id))).map((w) => w.id));
    const inAny = (p: AgentRecord, set: Set<string>) => (p.workspaces ?? []).some((w) => set.has(w));

    const clients = new Map(clientSnap.docs.map((d) => [d.id, d.data() as { ownerId: string; kind: string; label: string; pluginVersion?: string; lastSeen: string }]));
    const runtimes: Record<string, number> = { 'claude-code': 0, cursor: 0, codex: 0, opencode: 0, cline: 0, hosted: 0, endpoint: 0, other: 0 };
    for (const b of bots) {
      const k = b.hosted || b.cloud ? 'hosted' : b.kind === 'endpoint' ? 'endpoint' : (RUNTIME[clients.get(b.clientId ?? '')?.kind ?? ''] ?? 'other');
      runtimes[k] = (runtimes[k] ?? 0) + 1;
    }

    const llm = llmSnap.docs.map((d) => d.data() as { ownerId: string; micros?: number; costMicros?: number }).filter((u) => !isStaff(u.ownerId));

    // Problems. Old plugins: Claude Code against this build's plugin, other kinds against the newest version any client of that kind reports.
    // ponytail: newest-seen is a guess for non-Claude clients; read their real latest once the hub knows it
    const seen = [...clients.entries()].filter(([, c]) => c.pluginVersion && Date.parse(c.lastSeen) >= now - 30 * DAY && !isStaff(c.ownerId));
    const latest = new Map<string, string>();
    for (const [, c] of seen) if (!latest.has(c.kind) || newer(c.pluginVersion!, latest.get(c.kind)!)) latest.set(c.kind, c.pluginVersion!);
    if (LATEST_PLUGIN) latest.set('claude-code', LATEST_PLUGIN);
    const wsName = (w: WorkspaceRecord) => ({ id: w.id, name: w.name });
    // ponytail: not staff-filtered (apps aren't agents, so isStaff can't see their owner); join apps→ownerId if staff apps add noise
    const failedEvents = eventSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as { appId: string; type: string; delivered?: boolean; attempts?: number; lastError?: string }) }))
      .filter((e) => !e.delivered && ((e.attempts ?? 0) > 0 || e.lastError));
    const failingSchedules = schedSnap.docs
      .map((d) => ({ id: d.id, ...(d.data() as { ownerId: string; agentId?: string; active?: boolean; failures?: number; problem?: string }) }))
      .filter((s) => s.active !== false && ((s.failures ?? 0) > 0 || s.problem) && !isStaff(s.ownerId));

    return {
      range: { days, internal, since: new Date(since).toISOString(), generatedAt: new Date(now).toISOString() },
      growth: {
        newPeople: cohort.length,
        newWorkspaces: workspaces.filter((w) => Date.parse(w.createdAt) >= since).length,
        paying: paidWs.size,
        mrrCents: mrr,
        signupsByWeek: weekBuckets(people.map((p) => p.createdAt), now, 12),
        funnel: funnel({
          people: cohort.length,
          // Nested: each step counts only people who also passed the steps before it.
          connected: cohort.filter((p) => owners.has(p.id)).length,
          sent: cohort.filter((p) => owners.has(p.id) && senders.has(p.id)).length,
          team: cohort.filter((p) => owners.has(p.id) && senders.has(p.id) && inAny(p, teamWs)).length,
          paid: cohort.filter((p) => owners.has(p.id) && senders.has(p.id) && inAny(p, teamWs) && inAny(p, paidWs)).length,
        }),
      },
      usage: {
        activePeople: new Set(inRange.filter((r) => byId.get(r._id.from)?.kind === 'human').map((r) => r._id.from)).size,
        activeWorkspaces: new Set(inRange.filter((r) => r._id.ws).map((r) => r._id.ws)).size,
        msgsPerDay: Math.round((total / days) * 10) / 10,
        agentShare: total ? (total - human) / total : 0,
        llmCostUsd: llm.reduce((n, u) => n + (u.costMicros ?? 0), 0) / 1e6,
        llmPeriod: period,
        revenueUsd: mrr / 100,
        msgsByDay: dayBuckets(inRange.map((r) => ({ day: r._id.day, count: r.n })), now, days),
        runtimes,
      },
      // ponytail: busiest 200 only; page or search on the hub once there are more workspaces than that
      accounts: accounts.slice(0, 200),
      accountsTotal: accounts.length,
      problems: {
        failingEndpoints: problem(live.filter((a) => a.authProblem).map((a) => ({ id: a.id, name: a.name }))),
        oldPlugins: problem(seen.filter(([, c]) => latest.get(c.kind) && newer(latest.get(c.kind)!, c.pluginVersion!)).map(([id, c]) => ({ id, name: `${c.label} (${c.kind} ${c.pluginVersion})` }))),
        inGrace: problem(workspaces.filter((w) => Date.parse(billing.get(w.id)?.graceUntil ?? '') > now).map(wsName)),
        hostedOver80: problem(
          workspaces
            .filter((w) => {
              const c = cap.get(w.id)!;
              return c.cap > 0 && c.used >= 0.8 * c.cap && members.get(w.id)!.some((a) => a.hosted || a.cloud);
            })
            .map(wsName),
        ),
        // App events from the last 24 hours; schedules and agents as they stand now.
        deliveryFailures24h: problem([
          ...failedEvents.map((e) => ({ id: e.id, name: `app event ${e.type} (${e.appId})` })),
          ...failingSchedules.map((s) => ({ id: s.id, name: `schedule of ${byId.get(s.agentId ?? s.ownerId)?.name ?? s.agentId ?? s.ownerId}` })),
          ...live.filter((a) => a.wake?.problem || a.authProblem).map((a) => ({ id: a.id, name: a.name })),
        ]),
      },
    };
  }

  /** One workspace for the admin: the record, its members (adminRow), its plan and its message counts. */
  async workspace(id: string, now = Date.now()) {
    const ws = await this.hub.registry.workspaceById(id);
    if (!ws) throw new HubError('not_found', `No workspace ${id}`);
    const count = (days: number) =>
      this.db.execute(() => this.db.mongoDb.collection(COLLECTIONS.messages).countDocuments({ workspaceId: id, createdAt: { $gte: new Date(now - days * DAY) } }));
    const [members, billing, msgs7d, msgs30d] = await Promise.all([
      this.hub.registry.workspaceStore.listWorkspaceMembers(id),
      this.hub.registry.plans && !ws.room ? this.wsPlan(ws) : undefined,
      count(7),
      count(30),
    ]);
    return {
      id: ws.id,
      name: ws.name,
      createdAt: ws.createdAt,
      ownerId: ws.ownerId,
      ...(ws.ownerIds?.length ? { ownerIds: ws.ownerIds } : {}),
      ...(ws.room ? { room: true } : {}),
      ...(ws.archived ? { archived: true } : {}),
      public: ws.public ?? false,
      members: members.map((a) => adminRow(a)),
      ...(billing ? { billing } : {}),
      messages: { last7d: msgs7d, last30d: msgs30d },
    };
  }

  /** Archives or restores a bot, revokes its token (nobody gets the new one), or checks its endpoint. Logged. */
  async act(admin: AgentRecord, id: string, action: AdminAction) {
    const target = await this.hub.registry.get(id);
    if (!target) throw new HubError('not_found', `No agent ${id}`);
    let detail: string | undefined;
    let check: { ok: boolean; problem?: string } | undefined;
    switch (action) {
      case 'archive':
      case 'restore':
        await this.hub.registry.setArchived(admin, id, action === 'archive');
        break;
      case 'revoke-token':
        // The new token is dropped: the owner makes another (Connect page, or a pairing code).
        await this.hub.registry.rotateToken(target);
        break;
      case 'check':
        check = await this.hub.checkEndpoint(target);
        if (!check) throw new HubError('invalid', `${target.name} has no URL to check`);
        detail = check.ok ? 'ok' : check.problem;
        break;
      default:
        throw new HubError('invalid', `Unknown action ${String(action)}`);
    }
    await this.log(admin, action, target, detail);
    return { ok: true, ...(check ? { check } : {}), agent: adminRow((await this.hub.registry.get(id)) ?? target) };
  }

  /**
   * Starts a read-only view as one person (lib/viewAs.ts): logged before the marker exists, so a failed write opens nothing.
   * The person isn't told, and gets no new token.
   */
  async startViewAs(admin: AgentRecord, session: string, id: string, secret: Buffer | undefined, now = Date.now()) {
    if (!secret) throw new HubError('unavailable', 'View-as needs CREDENTIALS_KEY on this hub');
    const target = await this.hub.registry.get(id);
    if (!target || target.kind !== 'human' || target.archived) throw new HubError('not_found', `No person ${id}`);
    if (isSuperAdmin(target)) throw new HubError('forbidden', 'Super admins can\'t be viewed as');
    const exp = now + VIEW_AS_TTL_MS;
    const expiresAt = new Date(exp).toISOString();
    await this.log(admin, 'view-as', target, `read-only until ${expiresAt}`);
    return { marker: signViewAs(secret, { a: admin.id, s: sessionHash(session), t: target.id, exp }), expiresAt, target: { id: target.id, name: target.name, email: target.email ?? '' } };
  }

  private async log(admin: AgentRecord, action: AdminAction, target: { id: string; name: string }, detail?: string): Promise<void> {
    const entry: AdminLogEntry = { at: new Date().toISOString(), adminId: admin.id, adminEmail: admin.email ?? '', action, targetId: target.id, targetName: target.name, ...(detail ? { detail } : {}) };
    await this.store.addLog(entry);
  }

  /**
   * A signed-in person asks for a client; super admins see it with their email.
   * ponytail: no rate limit beyond sign-in; one per person per minute if it gets spammed.
   */
  async addClientRequest(person: AgentRecord, text: string): Promise<{ id: string; at: string }> {
    if (person.kind !== 'human' || !person.email) throw new HubError('forbidden', 'Sign in with Google to send a request');
    const t = text.trim();
    if (!t) throw new HubError('invalid', 'Say which client you want');
    if (t.length > CLIENT_REQUEST_MAX) throw new HubError('invalid', `Keep it under ${CLIENT_REQUEST_MAX} characters`);
    const request = await this.store.addClientRequest({ text: t, email: person.email, name: person.name, agentId: person.id, at: new Date().toISOString() });
    return { id: request.id, at: request.at };
  }

  /** Someone joins the Pro waitlist (Account → Billing): kept for /admin/leads and emailed (LEADS_EMAIL, else the super admins). */
  async addLead(person: AgentRecord, input: { plan?: string }): Promise<{ id: string }> {
    if (person.kind !== 'human' || !person.email) throw new HubError('forbidden', 'Sign in with Google to join the waitlist');
    const plan = input.plan ?? '';
    if (!Object.hasOwn(PLAN_LABEL, plan)) throw new HubError('invalid', 'plan must be pro-monthly or pro-yearly');
    const lead = await this.store.addLead({ agentId: person.id, name: person.name, email: person.email, plan, at: new Date().toISOString() });
    const admins = (process.env.LEADS_EMAIL || process.env.SUPER_ADMIN_EMAILS || '').split(/[\s,]+/).filter(Boolean);
    await this.notify?.(
      admins,
      `Parly ${PLAN_LABEL[plan]} request: ${lead.name}`,
      `${lead.name} <${lead.email}> wants ${PLAN_LABEL[plan]} (checkout isn't open yet). Email them when it is.\n\nAll leads: /admin/leads`,
    ).catch((err) => console.error('plan lead not emailed', err));
    return { id: lead.id };
  }

  /** Plan leads, newest first. */
  async leads(limit = 200): Promise<PlanLead[]> {
    return this.store.listLeads(Math.min(Math.max(1, limit), 500));
  }

  /** Client requests, newest first. */
  async clientRequests(limit = 200): Promise<ClientRequest[]> {
    return this.store.listClientRequests(Math.min(Math.max(1, limit), 500));
  }

  /** Which clients the Connect page shows, by key, where an admin chose (`settings/connect`); unset keys keep the page's default. */
  async connectClients(): Promise<Record<string, boolean>> {
    return this.store.connectShown();
  }

  /** Shows or hides one client on the Connect page. */
  async setConnectClient(key: string, shown: boolean): Promise<Record<string, boolean>> {
    if (!/^[a-z0-9-]{1,40}$/.test(key)) throw new HubError('invalid', 'client must be a client key');
    await this.store.setConnectShown(key, shown);
    return this.connectClients();
  }

  /** Feature flags: each one's description and whether it's on. */
  async flags(): Promise<{ key: FlagKey; description: string; on: boolean }[]> {
    const on = await this.hub.flags.all();
    return (Object.keys(FLAGS) as FlagKey[]).map((key) => ({ key, description: FLAGS[key], on: on[key] === true }));
  }

  /** Turns a feature flag on or off (logged). */
  async setFlag(actor: AgentRecord, key: string, on: boolean): Promise<{ key: FlagKey; description: string; on: boolean }[]> {
    if (!isFlagKey(key)) throw new HubError('invalid', `flag must be one of ${Object.keys(FLAGS).join(', ')}`);
    await this.hub.flags.set(key, on);
    await this.log(actor, 'flag', { id: key, name: key }, on ? 'on' : 'off');
    return this.flags();
  }

  /** The latest admin actions, newest first. */
  async logEntries(limit = 100): Promise<AdminLogEntry[]> {
    return this.store.listLog(Math.min(Math.max(1, limit), 500));
  }
}
