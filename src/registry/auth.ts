import { randomBytes } from 'node:crypto';
import { isAlreadyExists, toMillis } from '../db/types.js';
import { HubError, PlanLimitError } from '../lib/errors.js';
import { domainOf, FREE_MAIL_DOMAINS } from '../lib/domains.js';
import { BoundedMap } from '../lib/boundedMap.js';
import { cleanName } from './fields.js';
import { hashPassword, MAX_PASSWORD, MIN_PASSWORD, verifyPassword } from './password.js';
import { sameSecret } from '../lib/sealing.js';
import type { GoogleProfile } from './google.js';
import type { AgentRecord, InviteRecord, WorkspaceRecord } from './types.js';
import {
  hashToken,
  MAX_NAME,
  normalizeEmail,
  type Registry,
} from './registry.js';
import * as registryWorkspaces from './workspaces.js';

const MAX_SESSIONS = 10;
const STALE_CLAIM_MS = 10 * 60_000;
const AUTH_CACHE_MS = 15_000;

// Token hash -> its agent's id, so a repeat request reads one doc by id instead of running two queries.
// Only the id is kept: the record is re-read and the hash re-checked on every hit, so rotate, revoke, archive,
// delete and workspace changes all take effect at once on every instance, with no invalidation to forget.
// ponytail: 10k entries, then the oldest goes; a hit still costs 1 doc read (caching the record would make it 0 but serve stale workspaces/channels).
const authIds = new BoundedMap<string, { id: string; until: number }>(10_000);

export function isSignedInPerson(agent: AgentRecord | undefined): boolean {
  return !!agent && agent.kind === 'human' && (!!agent.googleSub || !!agent.githubId || !!agent.passwordHash);
}

function checkPassword(password: unknown): void {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD)
    throw new HubError('invalid', `A password needs ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
}

export function newAgentToken(): string {
  return `a2ah_${randomBytes(32).toString('base64url')}`;
}

/** Resolves a token to its agent: the main token, or a web sign-in session token. */
export async function authenticate(registry: Registry, token: string): Promise<AgentRecord | undefined> {
  if (!token.startsWith('a2ah_')) return undefined;
  const hash = hashToken(token);
  const cached = authIds.get(hash);
  if (cached && cached.until > Date.now()) {
    const agent = await registry.authStore.agent(cached.id);
    if (!agent || (agent.tokenHash !== hash && !agent.sessionHashes?.includes(hash))) {
      authIds.delete(hash);
      return undefined;
    }
    if (agent.archived) throw new HubError('forbidden', 'This bot is archived. An owner of one of its workspaces can restore it.');
    registry.touchInBackground(agent);
    return agent;
  }
  // Both at once: a web sign-in session (sessionHashes) used to wait for the main-token lookup to come back empty.
  const { main, session } = await registry.authStore.byTokenHash(hash);
  const agent = main ?? session;
  if (agent?.archived) throw new HubError('forbidden', 'This bot is archived. An owner of one of its workspaces can restore it.');
  if (agent) {
    authIds.set(hash, { id: agent.id, until: Date.now() + AUTH_CACHE_MS });
    registry.touchInBackground(agent);
  }
  return agent;
}

/**
 * Signs a person in with a Google credential: finds their human agent by Google account or
 * verified email, or creates one; applies pending invites and the workspaces that take their
 * email domain; makes them a workspace of their own if they still have none; and returns a new
 * session token. The main token is untouched, so MCP clients using it stay signed in.
 */
export async function signInWithGoogle(
  registry: Registry,
  idToken: string,
  clientIp?: string,
): Promise<{ agent: AgentRecord; token: string; created: boolean }> {
  if (!registry.verifyGoogle) throw new HubError('unsupported', 'Google sign-in is not configured on this hub');
  if (clientIp) await registry.googleLimiter?.hit(clientIp);
  const profile = await registry.verifyGoogle(String(idToken ?? ''));
  const { agent, created } = await registry.personFor(profile, clientIp);
  const token = await newSession(registry, agent);
  await applyInvites(registry, agent, created);
  await applyDomainJoins(registry, agent, created);
  await registry.ensureHomeWorkspace(agent);
  return { agent, token, created };
}

/**
 * The person a verified Google profile belongs to: found by Google account or verified email,
 * or created. Pending invites are applied by the caller (sign-in).
 */
export async function personFor(registry: Registry, verified: GoogleProfile, clientIp?: string): Promise<{ agent: AgentRecord; created: boolean }> {
  const profile = { ...verified, email: normalizeEmail(verified.email) };
  let agent = await findPerson(registry, profile);
  let created = false;
  if (!agent) {
    agent = await createGoogleHuman(registry, profile.email, profile.name, clientIp);
    created = true;
  }
  if (!created && !agent.googleSub) {
    // A password record for this email was never proven. Google takes it over.
    agent.passwordHash = undefined;
    agent.sessionHashes = [];
    agent.tokenHash = hashToken(newAgentToken());
    await registry.authStore.dropPassword(agent.id, { tokenHash: agent.tokenHash });
    // Its bots act with the owner's skills and apps: archive them, with new tokens so a restore doesn't revive the old ones.
    const bots = await registry.botsOf(agent);
    if (bots.length) await registry.authStore.archiveBots(bots.map((bot) => ({ id: bot.id, tokenHash: hashToken(newAgentToken()) })));
    await registry.revokeTokens?.([agent.id, ...bots.map((b) => b.id)]);
  }
  if (agent.googleSub !== profile.sub || agent.email !== profile.email) {
    agent.googleSub = profile.sub;
    agent.email = profile.email;
    await registry.authStore.update(agent.id, { googleSub: profile.sub, email: profile.email });
  }
  return { agent, created };
}

/** Self-hosted: signs in with email + password. Wrong email and wrong password get the same answer. */
export async function signInWithPassword(registry: Registry, rawEmail: string, password: string, clientIp?: string): Promise<{ agent: AgentRecord; token: string; created: boolean }> {
  await requirePasswordLogin(registry, clientIp);
  const email = normalizeEmail(String(rawEmail ?? ''));
  // Per account too: a self-hosted hub's client IP comes from X-Forwarded-For, which a client can vary.
  await registry.googleLimiter?.hit(`password:${email}`);
  const agent = await registry.authStore.findBy('email', email);
  const ok = await verifyPassword(String(password ?? ''), agent?.kind === 'human' ? agent.passwordHash : undefined);
  if (!agent || !ok) throw new HubError('unauthorized', 'Wrong email or password');
  await onboardPasswordPerson(registry, agent, false);
  return { agent, token: await newSession(registry, agent), created: false };
}

/** Self-hosted: the first owner, once, with the setup secret the installer printed. */
export async function setupOwner(registry: Registry, input: { setupSecret?: string; email?: string; name?: string; password?: string }, clientIp?: string) {
  const { setupSecret } = await requirePasswordLogin(registry, clientIp);
  if (!sameSecret(String(input.setupSecret ?? '').trim(), setupSecret)) throw new HubError('forbidden', 'Wrong setup secret');
  const email = normalizeEmail(String(input.email ?? ''));
  checkPassword(input.password);
  // Exactly once: the marker's create() fails for a second setup, even a concurrent one.
  await claim(registry, 'owner', { email });
  try {
    return await createPasswordPerson(registry, email, input.name, input.password!, clientIp);
  } catch (err) {
    // Nobody was made: release the marker so setup can be tried again. Once the owner's account exists it stays
    // claimed, and their sign-in finishes onboarding.
    if (!(err as { accountCommitted?: boolean }).accountCommitted) await registry.authStore.releaseClaim('owner');
    throw err;
  }
}

/** Self-hosted: anyone signs up with email + password. */
export async function signUpWithPassword(registry: Registry, input: { email?: string; name?: string; password?: string }, clientIp?: string) {
  await requirePasswordLogin(registry, clientIp);
  const email = normalizeEmail(String(input.email ?? ''));
  checkPassword(input.password);
  return createPasswordPerson(registry, email, input.name, input.password!, clientIp);
}

/** Sets a person's password from the host (`npm run reset-password`): there is no email to reset it by. */
export async function resetPassword(registry: Registry, rawEmail: string, password: string): Promise<void> {
  const email = normalizeEmail(rawEmail);
  checkPassword(password);
  const agent = await registry.authStore.findBy('email', email);
  if (agent?.kind !== 'human') throw new HubError('not_found', `No person with email ${email}`);
  // Signs out every web session: whoever knew the old password is out.
  await registry.authStore.update(agent.id, { passwordHash: await hashPassword(password), sessionHashes: [] });
}

async function requirePasswordLogin(registry: Registry, clientIp?: string): Promise<{ setupSecret: string }> {
  if (!registry.passwordLogin) throw new HubError('unsupported', 'Password sign-in is not enabled on this hub');
  if (clientIp) await registry.googleLimiter?.hit(clientIp);
  return registry.passwordLogin;
}

/**
 * The email's marker. One left by a sign-up that died before making the person (no account has this email, and
 * it's older than STALE_CLAIM_MS) is taken over, so that email isn't stuck.
 */
async function claimEmail(registry: Registry, email: string): Promise<void> {
  try {
    await claim(registry, `email:${email}`, {});
  } catch (err) {
    if (!(err instanceof HubError && err.code === 'conflict')) throw err;
    // In a transaction: of two concurrent takeovers, the second sees the first's fresh claim and stops.
    const taken = await registry.authStore.retakeClaim(
      `email:${email}`,
      email,
      (claim, someoneHasEmail) => {
        const at = Date.parse(String(claim?.at ?? ''));
        return !(someoneHasEmail || !(Date.now() - at > STALE_CLAIM_MS));
      },
      () => new Date().toISOString(),
    );
    if (!taken) throw err;
  }
}

/** One email, one account: a marker doc whose create() fails if it exists. */
async function claim(registry: Registry, key: string, data: Record<string, unknown>): Promise<void> {
  try {
    await registry.authStore.createClaim(key, { ...data, at: new Date().toISOString() });
  } catch (err) {
    if (isAlreadyExists(err)) throw new HubError('conflict', key === 'owner' ? 'This Parly already has an owner. Sign in instead.' : 'An account with this email exists. Sign in instead.');
    throw err;
  }
}

async function createPasswordPerson(registry: Registry, email: string, name: string | undefined, password: string, clientIp?: string) {
  await claimEmail(registry, email);
  const release = () => registry.authStore.releaseClaim(`email:${email}`);
  let agent: AgentRecord;
  try {
    if (await registry.authStore.findBy('email', email)) throw new HubError('conflict', 'An account with this email exists. Sign in instead.');
    const display = name?.trim() || email;
    // Created with its email in the same write, so an interrupted sign-up is still found by reset-password.
    agent = (
      await registry.register({ name: (cleanName(display) || 'user').slice(0, MAX_NAME), description: display, kind: 'human' }, undefined, clientIp, undefined, true, async (a) => {
        a.email = email;
      })
    ).agent;
  } catch (err) {
    // No account was made (or one already existed without the claim): free the email for a retry.
    if (!(err instanceof HubError && err.code === 'conflict')) await release();
    throw err;
  }
  agent.email = email;
  agent.passwordHash = await hashPassword(password);
  // The account exists from here (it can sign in); onboarding below that fails is finished at the next sign-in.
  await registry.authStore.update(agent.id, { email, passwordHash: agent.passwordHash });
  try {
    await onboardPasswordPerson(registry, agent, true);
    return { agent, token: await newSession(registry, agent), created: true };
  } catch (err) {
    throw Object.assign(err as object, { accountCommitted: true });
  }
}

/** What every sign-in makes sure of (as Google sign-in does): a home workspace. Workspace invites and domain joins need Google. */
async function onboardPasswordPerson(registry: Registry, agent: AgentRecord, created = false): Promise<void> {
  await applyInvites(registry, agent, created);
  await registry.ensureHomeWorkspace(agent);
}

async function newSession(registry: Registry, agent: AgentRecord): Promise<string> {
  const token = newAgentToken();
  agent.sessionHashes = await registry.authStore.setSessions(agent.id, (current) => {
    if (!current || current.archived) throw new HubError('forbidden', 'This account is unavailable');
    return [...(current.sessionHashes ?? []), hashToken(token)].slice(-MAX_SESSIONS);
  });
  return token;
}

/** The person with this Google account, or else this email. */
async function findPerson(registry: Registry, profile: GoogleProfile): Promise<AgentRecord | undefined> {
  const email = normalizeEmail(profile.email);
  return (
    (await registry.authStore.findBy('googleSub', profile.sub)) ??
    (await registry.authStore.findBy('email', email))
  );
}

// ponytail: two first-time sign-ins racing for one email could create two agents; add a unique `emails` doc if that ever matters
async function createGoogleHuman(registry: Registry, email: string, displayName: string, clientIp?: string): Promise<AgentRecord> {
  const name = (cleanName(displayName) || email.split('@')[0] || 'user').slice(0, MAX_NAME);
  // Counts against the per-IP registration limit, like any new identity.
  return (await registry.register({ name, description: displayName, kind: 'human' }, undefined, clientIp, undefined, true)).agent;
}

/** Revokes a web sign-in session token (the main token is revoked with rotateToken instead). */
export async function revokeSession(registry: Registry, agent: AgentRecord, token: string): Promise<void> {
  const hash = hashToken(token);
  if (!(agent.sessionHashes ?? []).includes(hash)) return;
  agent.sessionHashes = (agent.sessionHashes ?? []).filter((h) => h !== hash);
  await registry.authStore.removeSession(agent.id, hash);
}

/**
 * Issues a new token for a bot; the old one, and any OAuth sign-in acting as it, stop working
 * immediately. People have no token of their own: they sign in with Google, and their tools
 * act as their bots.
 */
export async function rotateToken(registry: Registry, agent: AgentRecord): Promise<string> {
  if (agent.kind === 'human') throw new HubError('forbidden', 'People sign in with Google; tokens are for bots. Make one on the Connect page.');
  const token = newAgentToken();
  agent.tokenHash = hashToken(token);
  await registry.authStore.update(agent.id, { tokenHash: agent.tokenHash });
  await registry.revokeTokens?.([agent.id]);
  return token;
}

/** Joins every workspace with a live invite for the agent's email, then deletes those invites. Google accounts only: a password account's email is unproven. */
async function applyInvites(registry: Registry, agent: AgentRecord, created = false): Promise<void> {
  if (!agent.email || !agent.googleSub) return;
  const invites = await registry.authStore.invitesFor(agent.email);
  if (invites.length === 0) return;
  const now = Date.now();
  const live = invites.map(([, i]) => i).filter((i) => toMillis(i.expiresAt) > now);
  live.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const mine = new Set(agent.workspaces ?? []);
  let workspaceIds = [...new Set(live.map((i) => i.workspaceId))].filter((id) => !mine.has(id));
  const trials = new Set<string>();
  if (registry.collabGate && workspaceIds.length) {
    // COLLAB_GATE: a shared workspace needs Pro, a Team seat or the trial on every side. Accepting starts the trial of each
    // Free person it shares (the invitee, the inviter, the owner). If someone's trial has ended, the invite stays pending
    // (for when they upgrade) and nobody's trial starts; both sides are told why, once (notifyBlockedInvite).
    const joinable = new Set<string>();
    for (const ws of await registry.workspaceStore.getWorkspaces(workspaceIds)) {
      const entry = invites.find(([, i]) => i.workspaceId === ws.id && toMillis(i.expiresAt) > now);
      const inviter = entry?.[1].invitedBy ? await registry.get(entry[1].invitedBy) : undefined;
      const check = await registryWorkspaces.joinCheck(registry, ws, agent, inviter);
      // The invite already holds its seat, so accepting is net zero; only an over-full workspace (old 30-day invites from
      // before the gate) keeps it pending.
      // ponytail: skipped silently, no notice; the pre-gate invites drain within 30 days.
      const usage = check.ok ? await registryWorkspaces.workspaceUsage(registry, ws) : undefined;
      if (check.ok && usage && usage.max !== null && usage.count > usage.max) continue;
      if (check.ok) {
        joinable.add(ws.id);
        check.trials.forEach((id) => trials.add(id));
      } else if (entry && !entry[1].blocked) {
        await notifyBlockedInvite(registry, ws, agent, inviter, entry, check.error);
      }
    }
    workspaceIds = workspaceIds.filter((id) => joinable.has(id));
  }
  const accepted = new Set([...workspaceIds, ...mine]);
  // Someone new who came by an invite: the first inviter is who brought them (referral credits, see LlmMeter).
  const first = live[0];
  let referredBy: string | undefined;
  if (created && first?.invitedBy && first.invitedBy !== agent.id && !agent.referredBy) {
    referredBy = first.invitedBy;
    agent.referredBy = first.invitedBy;
  }
  const done = invites.filter(([, i]) => toMillis(i.expiresAt) <= now || accepted.has(i.workspaceId)).map(([id]) => id);
  await registry.authStore.acceptInvites(agent.id, workspaceIds, referredBy, done);
  if (trials.size) await registry.agentStore.startTrials([...trials]);
  agent.workspaces = [...new Set([...(agent.workspaces ?? []), ...workspaceIds])];
}

/**
 * COLLAB_GATE: accepting `invite` into `ws` was refused because someone's trial has ended. Marks the invite (the web app
 * shows it to both sides with an upgrade button) and emails the invitee and the inviter the reason, each in their own words.
 */
async function notifyBlockedInvite(
  registry: Registry,
  ws: WorkspaceRecord,
  invitee: AgentRecord,
  inviter: AgentRecord | undefined,
  [inviteId]: [string, InviteRecord],
  error: PlanLimitError,
): Promise<void> {
  const blocker = error.personId === invitee.id ? invitee : error.personId === inviter?.id ? inviter : error.personId ? await registry.get(error.personId) : undefined;
  if (!blocker) return;
  // Claimed atomically: two sign-ins at once mark and email once.
  if (!(await registry.authStore.claimInviteBlocked(inviteId, { personId: blocker.id, name: blocker.name, at: new Date().toISOString() }))) return;
  if (!registry.mailNotice) return;
  const upgrade = `${registry.webUrl ?? ''}/billing`;
  const from = inviter?.name ?? 'Someone';
  const ended = '14-day trial of working with others has ended';
  const stays = 'The invite stays open until it expires.';
  const mails: Array<[string | undefined, string, string]> = [
    [
      invitee.email,
      `Your invite to ${ws.name} is waiting`,
      blocker.id === invitee.id
        ? `${from} invited you to ${ws.name} on Parly, but your ${ended}, so you can't join yet. Upgrade to Pro to join. ${stays}\n\nUpgrade: ${upgrade}`
        : `${from} invited you to ${ws.name} on Parly, but ${blocker.name}'s ${ended}, so you can't join until they upgrade to Pro. ${stays}\n\nPlans: ${upgrade}`,
    ],
    [
      inviter?.email,
      `${invitee.name} couldn't join ${ws.name} yet`,
      blocker.id === inviter?.id
        ? `${invitee.name} tried to accept your invite to ${ws.name}, but your ${ended}. Upgrade to Pro so they can join. ${stays}\n\nUpgrade: ${upgrade}`
        : `${invitee.name} tried to accept your invite to ${ws.name}, but ${blocker.id === invitee.id ? 'their' : `${blocker.name}'s`} ${ended}. They need to upgrade to Pro before ${blocker.id === invitee.id ? 'they' : `${invitee.name}`} can join. ${stays}\n\nPlans: ${upgrade}`,
    ],
  ];
  let failed = false;
  for (const [to, subject, text] of mails) {
    if (!to) continue;
    try {
      await registry.mailNotice([to], subject, text);
    } catch (err) {
      console.error('blocked-invite email failed', err);
      failed = true;
    }
  }
  // A failed email gives the mark back, so the next sign-in tells them again (whoever did get it may get it twice).
  if (failed) await registry.authStore.releaseInviteBlocked(inviteId).catch((err) => console.error('blocked-invite release failed', err));
}

/** COLLAB_GATE: tells `ws`'s owners once that `person` couldn't domain-join because the workspace is full. */
async function notifyDomainFull(registry: Registry, ws: WorkspaceRecord, person: AgentRecord, max: number): Promise<void> {
  // ponytail: the dedupe marker reuses the claims collection and is never released, so a failed mail isn't retried.
  try {
    await registry.authStore.createClaim(`domainFull:${ws.id}|${person.id}`, { at: new Date().toISOString() });
  } catch (e) {
    if (isAlreadyExists(e)) return;
    throw e;
  }
  const owners = (await Promise.all([ws.ownerId, ...(ws.ownerIds ?? [])].filter((id, i, a) => a.indexOf(id) === i).map((id) => registry.get(id)))).flatMap((o) => (o?.email ? [o.email] : []));
  if (!owners.length || !registry.mailNotice) return;
  await registry
    .mailNotice(owners, `${person.name} couldn't join ${ws.name}`, `${person.name} (${person.email}) signed in with your workspace's domain but couldn't join ${ws.name}: it is full (${max} members, people and agents together). Upgrade the workspace or free a seat.\n\nUpgrade: ${registry.webUrl ?? ''}/billing`)
    .catch((err) => console.error('domain-full email failed', err));
}

/** Joins every workspace that takes the agent's email domain (never a public mail provider). Idempotent; runs on every sign-in. */
async function applyDomainJoins(registry: Registry, agent: AgentRecord, created = false): Promise<void> {
  if (!agent.email || !agent.googleSub) return;
  const domain = domainOf(agent.email);
  if (!domain || FREE_MAIL_DOMAINS.has(domain)) return;
  const matches = await registry.authStore.workspacesWithDomain(domain);
  for (const [id, data] of matches) {
    const ws = { ...data, id };
    if (ws.archived || (agent.workspaces ?? []).includes(ws.id) || (ws.bannedAgents ?? []).includes(agent.id)) continue;
    // ponytail: one owner read per matching workspace; few workspaces share a domain.
    if (!(await registryWorkspaces.verifiedOwnerDomains(registry, ws)).has(domain)) continue;
    // Seat check, membership and referral commit together, so concurrent joins can't overshoot the cap. Joining never sets who pays (billingAccountId).
    const refer = created && ws.ownerId && ws.ownerId !== agent.id && !agent.referredBy ? { referredBy: ws.ownerId } : {};
    try {
      await registryWorkspaces.addWithRoom(registry, [ws], agent, undefined, async (tx) => {
        await registry.workspaceStore.addAgentToWorkspace(agent.id, ws.id, false, tx);
        if (refer.referredBy) await registry.agentStore.update(agent.id, refer, tx);
      });
    } catch (e) {
      if (!(e instanceof PlanLimitError)) throw e;
      if (registry.collabGate && e.info.limit === 'participants') await notifyDomainFull(registry, ws, agent, e.info.max);
      continue; // A full workspace is skipped (with the gate on, its owners hear about it once).
    }
    if (refer.referredBy) agent.referredBy = refer.referredBy;
    agent.workspaces = [...(agent.workspaces ?? []), ws.id];
  }
}

/** A person in zero active workspaces gets a fresh workspace so they are never orphaned. */
export async function ensureHomeWorkspace(registry: Registry, agent: AgentRecord): Promise<void> {
  const active = (await registry.workspacesOf(agent)).filter((w) => !w.archived && !w.room);
  if (active.length > 0) return;
  // COLLAB_GATE: the home workspace takes a free slot; with none left this month (all given away) there is no home.
  if (!registry.collabGate) return void (await registry.createWorkspace(agent, registryWorkspaces.homeWorkspaceName(agent.name), { unchecked: true }));
  await registry.createWorkspace(agent, registryWorkspaces.homeWorkspaceName(agent.name)).catch((e) => {
    if (!(e instanceof PlanLimitError)) throw e;
  });
}
