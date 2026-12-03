import { COLLECTIONS, type Database } from '../db/types.js';
import { appName } from './triggers.js';
import type { ToolAccount } from './composio.js';

/** `appAccounts/{connectedAccountId}`: the name a person sees for one connected account of an app. */
export interface AppAccount {
  id: string;
  ownerId: string;
  toolkit: string;
  label: string;
  /** The account's verified email from the app's profile; stays matchable after a rename. */
  email?: string;
  /** Where the label came from: the app's profile (email), the person renaming it, or a default ("Gmail 2"). */
  labelSource: 'profile' | 'user' | 'default';
}

export type Resolved = { id: string } | { error: string; accounts: { id: string; label: string }[] };

/**
 * Picks which of a person's accounts of one app to use. `account` matches an id, or a label/email (any case).
 * One working account and none named → that one; several and none named → an error listing them.
 */
export function pickAccount(list: ToolAccount[], toolkit: string, account?: string): Resolved {
  const t = toolkit.toLowerCase();
  const mine = list.filter((a) => a.status === 'ACTIVE' && a.toolkit.toLowerCase() === t);
  const accounts = mine.map((a, i) => ({ id: a.id, label: a.label ?? defaultLabel(toolkit, i) }));
  const emails = mine.map((a) => a.email?.toLowerCase());
  if (!mine.length) return { error: `${appName(toolkit)} isn't connected`, accounts };
  const want = account?.trim().toLowerCase();
  if (!want) {
    const [first] = accounts;
    return first && accounts.length === 1 ? { id: first.id } : { error: `Several ${appName(toolkit)} accounts are connected; say which with \`account\``, accounts };
  }
  const byId = accounts.find((a) => a.id.toLowerCase() === want);
  if (byId) return { id: byId.id };
  const hits = accounts.filter((a, i) => a.label.toLowerCase() === want || emails[i] === want);
  const [only] = hits;
  if (only && hits.length === 1) return { id: only.id };
  return hits.length
    ? { error: `Several ${appName(toolkit)} accounts are called "${account}"; say which by id`, accounts }
    : { error: `No ${appName(toolkit)} account "${account}"`, accounts };
}

/** "Gmail", then "Gmail 2", "Gmail 3"… in connect order. */
export const defaultLabel = (toolkit: string, index: number) => (index ? `${appName(toolkit)} ${index + 1}` : appName(toolkit));

export class AppAccounts {
  constructor(private readonly db: Database) {}

  private get col() {
    return this.db.collection(COLLECTIONS.appAccounts);
  }

  async ofOwner(ownerId: string): Promise<AppAccount[]> {
    return (await this.col.where('ownerId', '==', ownerId).get()).docs.map((d) => d.data() as AppAccount);
  }

  async setLabel(a: AppAccount): Promise<void> {
    await this.col.doc(a.id).set(a);
  }

  async remove(id: string): Promise<void> {
    await this.col.doc(id).delete();
  }

  /** Composio's accounts with each one's stored label (and email) attached. */
  async label(ownerId: string, list: ToolAccount[]): Promise<ToolAccount[]> {
    const stored = new Map((await this.ofOwner(ownerId)).map((a) => [a.id, a]));
    return list.map((a) => {
      const s = stored.get(a.id);
      return s ? { ...a, label: s.label, ...(s.email ? { email: s.email } : {}) } : a;
    });
  }

  /** The account to use for `toolkit`, checked to be one of `ownerId`'s working accounts. */
  async resolve(ownerId: string, list: ToolAccount[], toolkit: string, account?: string): Promise<Resolved> {
    return pickAccount(await this.label(ownerId, list), toolkit, account);
  }
}
