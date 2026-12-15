import { COLLECTIONS, type Database } from '../db/types.js';

/** The coding tools whose plugin checks in from a computer (`POST /agents/me/client` `kind`), by display name. */
export const TOOL_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  vscode: 'Copilot',
  cline: 'Cline',
  'cline-cli': 'Cline CLI',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
};

/** A computer that hasn't checked in for this long is dropped (Mongo TTL on `expiresAt`). */
export const CLIENT_TTL_MS = 180 * 24 * 60 * 60_000;

/** `clients/{id}`: one computer running one coding tool for a person; `id` is the plugin's own client id. */
export interface ClientDoc {
  id: string;
  ownerId: string;
  kind: string;
  label: string;
  computerName?: string;
  pluginVersion?: string;
  lastSeen: string;
  expiresAt: Date;
  createdAt: string;
  /** What its owner set from the web; the plugin applies it and reports the version back. */
  config?: { workersMax?: number; paused?: boolean };
  configVersion?: number;
}

export class Clients {
  constructor(private readonly db: Database) {}

  private get col() {
    return this.db.collection(COLLECTIONS.clients);
  }

  async ofOwner(ownerId: string): Promise<ClientDoc[]> {
    return (await this.col.where('ownerId', '==', ownerId).get()).docs.map((d) => d.data() as ClientDoc);
  }

  async get(id: string): Promise<ClientDoc | undefined> {
    const snap = await this.col.doc(id).get();
    return snap.exists ? (snap.data() as ClientDoc) : undefined;
  }

  /** Exclusive: throws ALREADY_EXISTS (`isAlreadyExists`) if the computer checked in meanwhile. */
  async create(c: ClientDoc): Promise<void> {
    await this.col.doc(c.id).create(c);
  }

  /** Field-scoped write (dotted paths, FieldValue ops) so concurrent check-ins and edits don't overwrite each other. */
  async update(id: string, data: Record<string, unknown>): Promise<void> {
    await this.col.doc(id).update(data);
  }

  async delete(id: string): Promise<void> {
    await this.col.doc(id).delete();
  }
}
