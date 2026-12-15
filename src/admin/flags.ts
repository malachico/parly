import { COLLECTIONS, type Database } from '../db/types.js';

/** Feature flags a super admin turns on and off in /admin (`settings/flags`). Unset is off. */
export const FLAGS = {
  'model-routing': 'Model routing: channel turns the router calls light run on flash-lite (escalating to hydrogen on a hard failure); DMs and mentions on hydrogen.',
  clients: 'Clients: show which agents run on which computer, and change router settings from the web',
} as const;
export type FlagKey = keyof typeof FLAGS;

/** How long an instance trusts its copy; another instance's change shows within this. */
const TTL_MS = 15_000;

export class Flags {
  private cache?: { at: number; on: Partial<Record<FlagKey, boolean>> };

  constructor(private readonly db: Database) {}

  async all(): Promise<Partial<Record<FlagKey, boolean>>> {
    if (this.cache && Date.now() - this.cache.at < TTL_MS) return this.cache.on;
    const on = ((await this.doc.get()).data()?.on as Partial<Record<FlagKey, boolean>> | undefined) ?? {};
    this.cache = { at: Date.now(), on };
    return on;
  }

  /** Whether a flag is on. A failed read is off: the flag-off path is today's behaviour. */
  async on(key: FlagKey): Promise<boolean> {
    try {
      return (await this.all())[key] === true;
    } catch (err) {
      console.error(`flag ${key}: read failed, treating as off`, err);
      return false;
    }
  }

  async set(key: FlagKey, on: boolean): Promise<Partial<Record<FlagKey, boolean>>> {
    await this.doc.set({ on: { [key]: on } }, { merge: true });
    this.cache = undefined;
    return this.all();
  }

  private get doc() {
    return this.db.collection(COLLECTIONS.settings).doc('flags');
  }
}

export function isFlagKey(key: string): key is FlagKey {
  return Object.hasOwn(FLAGS, key);
}
