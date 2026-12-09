import { FieldValue, type Database } from '../db/types.js';
import { HubError } from '../lib/errors.js';
import { BILLING, TEAM_MIN_SEATS, limitsOf, type BillingRecord } from '../lib/plans.js';
import type { AgentRecord } from '../registry/types.js';

/** Company membership writes (invites, joining, removal), each one transaction. Paddle calls stay with the routes (rest/companies.ts). */

/** Pending company invites, doc id `${companyId}:${email}`. Not `invites`: sign-in consumes every row there. */
export const COMPANY_INVITES = 'companyInvites';

export interface CompanyInvite {
  companyId: string;
  email: string;
  invitedBy: string;
  createdAt: number;
  /** Claimed by an accept in progress (ms, and who): revoking is refused until it finishes or the claim expires. */
  acceptingAt?: number;
  acceptingBy?: string;
}

/** A removal or accept claim older than this is abandoned (the hub died mid-way) and can be retaken. */
export const REMOVAL_CLAIM_MS = 60_000;

/** Seats a company may fill (owners, members and pending invites): Team's paid seats, else none. */
export function seatLimit(rec: BillingRecord | undefined): number {
  const plan = limitsOf(rec, 0).plan;
  if (plan === 'team') return Math.max(TEAM_MIN_SEATS, rec?.seats ?? 0);
  return 0;
}

/** Seats taken: each owner and member once (an owner linked as a member too counts once), plus pending invites. */
export function seatsUsed(rec: BillingRecord | undefined, memberIds: string[], pending: number): number {
  return new Set([...(rec?.owners ?? []), ...memberIds]).size + pending;
}

const active = (rec: BillingRecord | undefined) => limitsOf(rec, 0).plan === 'team';
/** An unpaid draft (an abandoned Team checkout): never subscribed, no balance, `me` its only owner and nobody else linked. */
const isDraft = (rec: BillingRecord | undefined, me: string, linked: string[]) =>
  !!rec && !active(rec) && !rec.paddleSubscriptionId && !rec.extraMicros && rec.owners?.length === 1 && rec.owners[0] === me && linked.every((m) => m === me);

const collections = (db: Database) => ({ billing: db.collection(BILLING), agents: db.collection('agents'), invites: db.collection(COMPANY_INVITES) });

/** Adds (or re-sends) an invite for `email`, holding a seat: refused while it is being accepted, without Team, or with every seat taken. */
export async function addCompanyInvite(db: Database, id: string, email: string, me: Pick<AgentRecord, 'id'>): Promise<void> {
  const { billing, agents, invites } = collections(db);
  await db.runTransaction(async (tx) => {
    const fresh = (await tx.get(billing.doc(id))).data() as BillingRecord | undefined;
    const old = (await tx.get(invites.doc(`${id}:${email}`))).data() as CompanyInvite | undefined;
    if (old?.acceptingAt && Date.now() - old.acceptingAt < REMOVAL_CLAIM_MS) throw new HubError('conflict', 'This invite is being accepted right now');
    const max = seatLimit(fresh);
    if (!max) throw new HubError('invalid', 'Inviting people needs an active Team plan');
    const memberDocs = (await tx.get(agents.where('billingAccountId', '==', id))).docs;
    if (memberDocs.some((d) => (d.data() as AgentRecord).email === email)) throw new HubError('conflict', `${email} is already a member`);
    const pending = (await tx.get(invites.where('companyId', '==', id))).docs.filter((d) => d.id !== `${id}:${email}`).length;
    if (seatsUsed(fresh, memberDocs.map((d) => d.id), pending) + 1 > max) throw new HubError('plan_limit', `All ${max} seats are taken. Add seats, or revoke an invite or remove a member first.`);
    tx.set(invites.doc(`${id}:${email}`), { companyId: id, email, invitedBy: me.id, createdAt: Date.now() } satisfies CompanyInvite);
  });
}

/**
 * Accepting `me`'s invite (`email`) to company `id`. `write` false checks it and claims the invite; true checks again and
 * joins (deleting my unpaid drafts). `joined` is false when I'm already a member; `from` is the company I left, if any.
 */
export async function joinCompany(db: Database, id: string, email: string, me: Pick<AgentRecord, 'id'>, write: boolean): Promise<{ joined: boolean; from?: string }> {
  const { billing, agents, invites } = collections(db);
  const invite = invites.doc(`${id}:${email}`);
  let from: string | undefined;
  const joined = await db.runTransaction(async (tx) => {
    const now = Date.now();
    const fresh = (await tx.get(agents.doc(me.id))).data() as AgentRecord | undefined;
    if (fresh?.billingAccountId === id) return false;
    const drafts: string[] = [];
    for (const d of (await tx.get(billing.where('owners', 'array-contains', me.id))).docs) {
      if (d.id === id) continue;
      const linked = (await tx.get(agents.where('billingAccountId', '==', d.id))).docs.map((a) => a.id);
      if (!isDraft(d.data() as BillingRecord, me.id, linked)) throw new HubError('conflict', 'You own another company, so you can’t join this one');
      drafts.push(d.id);
    }
    const inv = (await tx.get(invite)).data() as CompanyInvite | undefined;
    if (!inv) throw new HubError('not_found', 'No invite to this company for your email');
    if (!write && inv.acceptingBy !== me.id && inv.acceptingAt && now - inv.acceptingAt < REMOVAL_CLAIM_MS) throw new HubError('conflict', 'This invite is already being accepted');
    const target = (await tx.get(billing.doc(id))).data() as BillingRecord | undefined;
    const members = (await tx.get(agents.where('billingAccountId', '==', id))).docs.map((d) => d.id);
    // My invite becomes my seat (one I already hold if I own it); other pending invites only reserve theirs.
    if (seatsUsed(target, [...members, me.id], 0) > seatLimit(target)) throw new HubError('plan_limit', 'This company has no free seat. Ask its owner to add one.');
    if (!write) {
      tx.update(invite, { acceptingAt: now, acceptingBy: me.id });
      return true;
    }
    for (const d of drafts) tx.delete(billing.doc(d));
    tx.update(agents.doc(me.id), { billingAccountId: id });
    tx.delete(invite);
    from = drafts.includes(fresh?.billingAccountId ?? '') ? undefined : fresh?.billingAccountId;
    return true;
  });
  return { joined, from };
}

/** Deletes the invite for `email`, if any; refused while it is being accepted. */
export async function removeCompanyInvite(db: Database, id: string, email: string): Promise<void> {
  const { invites } = collections(db);
  await db.runTransaction(async (tx) => {
    const ref = invites.doc(`${id}:${email}`);
    const inv = (await tx.get(ref)).data() as CompanyInvite | undefined;
    if (inv?.acceptingAt && Date.now() - inv.acceptingAt < REMOVAL_CLAIM_MS) throw new HubError('conflict', 'This invite is being accepted right now');
    if (inv) tx.delete(ref);
  });
}

/**
 * Reauthorizes, revalidates and claims removing `personId` from `id` (by `me`). A sole owner leaving an unpaid draft deletes
 * it and returns undefined (done); otherwise returns the claim, `owns` when an owner is leaving.
 */
export async function claimMemberRemoval(db: Database, id: string, personId: string, me: Pick<AgentRecord, 'id'>, self: boolean): Promise<{ owns: boolean } | undefined> {
  const { billing, agents } = collections(db);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const target = (await tx.get(agents.doc(personId))).data() as AgentRecord | undefined;
    const rec = (await tx.get(billing.doc(id))).data() as BillingRecord | undefined;
    const owns = self && !!rec?.owners?.includes(me.id);
    if (!self && !rec?.owners?.includes(me.id)) throw new HubError('forbidden', "Only the company's owners remove members");
    if (owns && rec!.owners!.length === 1) {
      const linked = (await tx.get(agents.where('billingAccountId', '==', id))).docs.map((d) => d.id);
      if (!isDraft(rec, me.id, linked)) throw new HubError('conflict', "You're this company's only owner, so you can't leave it");
      tx.delete(billing.doc(id));
      if (target?.billingAccountId === id) tx.update(agents.doc(personId), { billingAccountId: FieldValue.delete() });
      return undefined;
    }
    if (target?.billingAccountId !== id && !owns) throw new HubError('not_found', 'Not a member of this company');
    if (target?.removingAt && now - Date.parse(target.removingAt) < REMOVAL_CLAIM_MS) throw new HubError('conflict', 'This member is already being removed');
    tx.update(agents.doc(personId), { removingAt: new Date(now).toISOString() });
    return { owns };
  });
}

/** Finishes a claimed removal: unlinks `personId` and clears the claim, drops `me` from owners when `owns`, and records `seats` if Paddle was called. */
export async function finishMemberRemoval(db: Database, id: string, personId: string, me: Pick<AgentRecord, 'id'>, owns: boolean, seats: number | undefined): Promise<void> {
  const { billing, agents } = collections(db);
  await db.runTransaction(async (tx) => {
    const target = (await tx.get(agents.doc(personId))).data() as AgentRecord | undefined;
    tx.update(agents.doc(personId), target?.billingAccountId === id ? { billingAccountId: FieldValue.delete(), removingAt: FieldValue.delete() } : { removingAt: FieldValue.delete() });
    if (owns) tx.update(billing.doc(id), { owners: FieldValue.arrayRemove(me.id) });
    // Paddle's subscription.updated confirms it; the next change recounts anyway.
    if (seats !== undefined) tx.update(billing.doc(id), { seats });
  });
}
