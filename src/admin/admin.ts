import type { Database } from '../db/types.js';
import type { NoticeMailer } from '../lib/mail.js';
import type { HubService } from '../hub/hubService.js';
import { HubError } from '../lib/errors.js';
import { avatarOf } from '../lib/present.js';
import { isListening } from '../registry/registry.js';
import { isSuperAdmin } from '../lib/admin.js';
import { sessionHash, signViewAs, VIEW_AS_TTL_MS } from '../lib/viewAs.js';
import type { AgentRecord, WorkspaceRecord } from '../registry/types.js';
import { AdminStore } from './store.js';
import { CREDIT_MICROS } from '../lib/plans.js';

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

export type AdminAction = 'archive' | 'restore' | 'revoke-token' | 'check' | 'plan' | 'workspace-plan' | 'workspace-credits' | 'view-as' | 'voucher-create' | 'voucher-disable';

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
    ...(a.url ? { url: a.url } : {}),
    ...(a.credential ? { credential: a.credential.type } : {}),
    ...(a.authProblem ? { authProblem: a.authProblem } : {}),
    workspaces: (a.workspaces ?? []).length,
    channels: (a.channels ?? []).length,
  };
}

/** Hub-wide feature flags. threadTasks: threads carry a task (owner, state, status) set through update_channel and PATCH threads. channelTemplates: "Add channel" offers templates and a described team. agentActivity: the richer live activity line (#861). */
interface HubFlags {
  threadTasks: boolean;
  channelTemplates: boolean;
  agentActivity: boolean;
}
const FLAG_DEFAULTS: HubFlags = { threadTasks: false, channelTemplates: false, agentActivity: false };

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
   * Comps a workspace (paid limits and seats with no Paddle subscription, and no AI credit) or puts it back on free,
   * optionally with a grace date for read-only ('now' ends any grace). Collaboration billing only: refused while the gate is off.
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
    if (!(this.hub.registry.collabGate && this.hub.registry.plans)) throw new HubError('invalid', 'Workspace billing is not available on this hub');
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
              // COLLAB_GATE only: the workspace's own plan, so the admin can comp it or set grace (workspaces this agent owns or co-owns, not rooms).
              ...(this.hub.registry.collabGate && this.hub.registry.plans && !w.room && owns ? { billing: await this.wsPlan(w) } : {}),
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

  /** Hub-wide feature flags (`settings/flags`), each off until an admin turns it on. */
  async flags(): Promise<HubFlags> {
    const f = await this.store.flags();
    return { threadTasks: f.threadTasks === true, channelTemplates: f.channelTemplates === true, agentActivity: f.agentActivity === true };
  }

  /** `{threadTasks?: boolean, channelTemplates?: boolean, agentActivity?: boolean}`: sets the given flags, leaves the rest. */
  async setFlags(patch: unknown): Promise<HubFlags> {
    const body = (patch ?? {}) as Record<string, unknown>;
    const keys = Object.keys(body);
    if (!keys.length || keys.some((k) => !(k in FLAG_DEFAULTS) || typeof body[k] !== 'boolean')) throw new HubError('invalid', `flags: ${Object.keys(FLAG_DEFAULTS).join(', ')}, each true or false`);
    await this.store.setFlags(body as Record<string, boolean>);
    return this.flags();
  }

  /** Shows or hides one client on the Connect page. */
  async setConnectClient(key: string, shown: boolean): Promise<Record<string, boolean>> {
    if (!/^[a-z0-9-]{1,40}$/.test(key)) throw new HubError('invalid', 'client must be a client key');
    await this.store.setConnectShown(key, shown);
    return this.connectClients();
  }

  /** The latest admin actions, newest first. */
  async logEntries(limit = 100): Promise<AdminLogEntry[]> {
    return this.store.listLog(Math.min(Math.max(1, limit), 500));
  }
}
