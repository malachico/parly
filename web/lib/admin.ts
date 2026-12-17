import { notFound } from 'next/navigation';
import { HubError, hubOrLogin } from './hub';

/** The hub's /admin API (super admins only; anyone else gets a 404 there, and here). */

export interface AdminRow {
  id: string;
  name: string;
  kind: 'endpoint' | 'mailbox' | 'human';
  avatar: string;
  email?: string;
  owner?: { id: string; name: string; email?: string };
  followsOwner?: boolean;
  public: boolean;
  archived?: boolean;
  createdAt: string;
  lastSeen: string;
  listening?: boolean;
  wakes?: boolean;
  url?: string;
  credential?: string;
  authProblem?: string;
  workspaces: number;
  channels: number;
}

export interface Hour {
  hour: string;
  messages: number;
}

export interface Overview {
  generatedAt: string;
  since: string;
  hours: number;
  agents: { people: number; mailbox: number; endpoint: number; public: number; archived: number; active: number; listening: number };
  messages: { total: number; hourly: Hour[]; truncated: boolean };
  endpointProblems: AdminRow[];
}

export interface AdminAgent extends AdminRow {
  description: string;
  skills: string[];
  /** `billing` only while the hub has seat plans, on workspaces this person owns: the admin can comp them or set grace. */
  workspaceList: {
    id: string;
    name: string;
    /** This person owns it (otherwise they are a member). */
    owner: boolean;
    archived?: boolean;
    billing?: {
      plan: 'free' | 'paid';
      comp: boolean;
      managed: boolean;
      graceUntil?: string;
      /** Comp ends at the end of this day; absent means open-ended. */
      compUntil?: string;
      /** Seats taken plus pending invites; cloud agents and public-workspace guests don't count. */
      seatsUsed: number;
      seatsMax: number | null;
      creditUsedUsd: number;
      creditCapUsd: number;
      topupUsd: number;
    };
  }[];
  bots: AdminRow[];
  /** Its latest conversations: kind, how many messages, when the last one came (no text). */
  conversations: { id: string; kind: 'channel' | 'thread' | 'dm'; messages: number; lastAt: string }[];
  /** People: their plan, what it gives them now, and any admin overrides. */
  billing?: {
    plan: Plan;
    monthlyUsd: number;
    extraUsd: number;
    maxWorkspaces: number;
    maxParticipants: number;
    allowanceUsd?: number;
    customMaxWorkspaces?: number;
    customMaxParticipants?: number;
    paddle?: boolean;
  };
}

type Plan = 'free' | 'pro' | 'team';

export interface AdminLogEntry {
  at: string;
  adminId: string;
  adminEmail: string;
  action: 'archive' | 'restore' | 'revoke-token' | 'check' | 'plan' | 'workspace-plan' | 'view-as';
  targetId: string;
  targetName: string;
  detail?: string;
}

export type AccountFlag = 'new' | 'growing' | 'near_limit' | 'quiet' | 'grace_ends' | 'never_connected';
type Problem = { count: number; items: { id: string; name: string }[] };

/** GET /admin/dashboard: growth, usage and visibility for a 7/30/90-day range. */
export interface Dashboard {
  range: { days: number; internal: boolean; since: string; generatedAt: string };
  growth: { newPeople: number; newWorkspaces: number; paying: number; mrrCents: number; signupsByWeek: { week: string; count: number }[]; funnel: { step: string; count: number }[] };
  usage: { activePeople: number; activeWorkspaces: number; msgsPerDay: number; agentShare: number; llmCostUsd: number; llmPeriod: string; revenueUsd: number; msgsByDay: { day: string; count: number }[]; runtimes: Record<string, number> };
  accounts: { id: string; name: string; plan: 'paid' | 'comp' | 'free'; people: number; agents: number; msgs7d: number; lastActive?: string; flags: AccountFlag[] }[];
  accountsTotal: number;
  problems: { failingEndpoints: Problem; oldPlugins: Problem; inGrace: Problem; hostedOver80: Problem; deliveryFailures24h: Problem };
}

/** GET /admin/workspaces/:id. */
export interface AdminWorkspace {
  id: string;
  name: string;
  createdAt: string;
  ownerId: string;
  ownerIds?: string[];
  room?: string;
  archived?: boolean;
  public: boolean;
  members: AdminRow[];
  billing?: NonNullable<AdminAgent['workspaceList']>[number]['billing'];
  messages: { last7d: number; last30d: number };
}

export const adminAgentHref = (id: string) => `/admin/agents/${encodeURIComponent(id)}`;
export const adminWorkspaceHref = (id: string) => `/admin/workspaces/${encodeURIComponent(id)}`;

/** GET from the admin API; a 404 (not an admin, or no such agent) is this site's 404 too. */
export async function adminGet<T>(path: string, next: string): Promise<T> {
  try {
    return await hubOrLogin<T>(path, { next });
  } catch (err) {
    if (err instanceof HubError && err.status === 404) notFound();
    throw err;
  }
}
