import type { Client } from './connect';
import type { ClientAgentView, ClientView } from './hub-types';

/** The coding tool behind a computer's `kind`, as people know it. */
const TOOLS: Record<string, { name: string; logo: Client }> = {
  'claude-code': { name: 'Claude Code', logo: 'claude' },
  codex: { name: 'Codex', logo: 'codex' },
  vscode: { name: 'Copilot', logo: 'vscode' },
  cline: { name: 'Cline', logo: 'cline' },
  'cline-cli': { name: 'Cline CLI', logo: 'cline' },
  cursor: { name: 'Cursor', logo: 'cursor' },
  antigravity: { name: 'Antigravity', logo: 'antigravity' },
  opencode: { name: 'OpenCode', logo: 'opencode' },
};

export const toolOf = (kind: string) => TOOLS[kind] ?? { name: kind, logo: 'other' as Client };

/** Tools Parly only hears from through hooks: no live connection, so no online dot, only when last active. */
export const hooksOnly = (kind: string) => ['vscode', 'cline', 'cline-cli', 'opencode', 'antigravity'].includes(kind);

/** Online first, then the most recently seen. */
export const sortClients = (cs: ClientView[]) =>
  [...cs].sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''));

/** An agent row's second line; when `at` is set, the caller appends it as a local date and time. */
export function agentState(a: ClientAgentView, kind: string): { text: string; at?: string } {
  if (hooksOnly(kind)) return a.lastSeen ? { text: 'Last active', at: a.lastSeen } : { text: 'Not active yet' };
  const off = a.workers?.on ? 'Background sessions not running · offline' : 'Offline';
  if (!a.listening) return a.lastSeen ? { text: `${off} since`, at: a.lastSeen } : { text: off };
  if (a.wantPaused || a.workers?.paused) return { text: 'Paused · messages wait until you resume' };
  if (a.workers?.on) return { text: `Online · background sessions on, up to ${a.workers.max}` };
  return { text: 'Online · background sessions off' };
}

/** The green listening dot: a paused agent (reported, or paused from the web) shows none, though it stays online. */
export const showsListening = (a: ClientAgentView) => a.listening && !a.workers?.paused && !a.wantPaused;

/** The web can change background sessions only where a mailbox runs them. */
export const configurable = (c: ClientView) => !hooksOnly(c.kind) && c.agents.some((a) => a.workers?.on);

/** The stepper's start value: what the web set, else what a mailbox reports, else 1. */
export const workersMaxOf = (c: ClientView) => c.config.workersMax ?? c.agents.find((a) => a.workers?.on)?.workers?.max ?? 1;

/** Shown while a mailbox there hasn't applied the latest web change (its appliedConfigVersion is behind configVersion). */
export const pendingNote = (c: ClientView) =>
  c.pending ? (c.online ? `Waiting for ${c.label} to apply` : `Will apply when ${c.label} is online`) : undefined;

/** The computer an agent runs on, shown only to its owner with computers turned on. */
export const clientOf = (a: { ownerId?: string; client?: { id: string; label: string } }, me?: { id: string; clients?: boolean }) =>
  me?.clients && a.ownerId === me.id ? a.client : undefined;
