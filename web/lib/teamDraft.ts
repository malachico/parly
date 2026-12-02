import type { CanvasAgent } from '@/lib/hub';

/** Frozen contract for `POST /teams/draft` (and the client fallback while PR A lands). */
export type TeamDraftRole = { key: string; title: string; isLead: boolean; fit: string };
export type TeamDraftSkill = {
  existingId?: string;
  name: string;
  description: string;
  content?: string;
  recommended: boolean;
};
export type TeamDraftProcess = {
  existingId?: string;
  name: string;
  description: string;
  steps?: string[];
  recommended: boolean;
};
export type TeamDraft = {
  source: 'gemini' | 'fallback';
  name: string;
  description: string;
  context: string;
  roles: TeamDraftRole[];
  skills: TeamDraftSkill[];
  processes: TeamDraftProcess[];
};

/** Example chips on Describe: tap fills the text box only. */
export const TEAM_DRAFT_CHIPS = [
  'Ship features for my web app',
  'Weekly marketing content',
  'Ops and deploy',
  'PR review',
] as const;

/** Basic lead + developer draft when Gemini fails or is cancelled (matches hub fallback). */
export function fallbackTeamDraft(description: string): TeamDraft {
  const trimmed = description.trim().slice(0, 200);
  const name = (trimmed.split(/[.!?\n]/)[0] || 'New team').trim().slice(0, 40) || 'New team';
  return {
    source: 'fallback',
    name,
    description: trimmed.slice(0, 200) || 'A new team on Parly.',
    context: trimmed.slice(0, 1000),
    roles: [
      { key: 'lead', title: 'Team lead', isLead: true, fit: 'Owns the plan and keeps the team moving.' },
      { key: 'developer', title: 'Developer', isLead: false, fit: 'Builds and ships the work.' },
    ],
    skills: [],
    processes: [],
  };
}

function seenMs(a: CanvasAgent): number {
  const p = a.presence;
  if (p.state === 'listening') return Date.parse(p.checkedAt) || Date.now();
  if (p.state === 'wakes' || p.state === 'quiet' || p.state === 'person') return Date.parse(p.lastSeen) || 0;
  return 0;
}

function isLive(a: CanvasAgent): boolean {
  return a.presence.state === 'listening';
}

/**
 * Pick agents for roles: lead = most-recent *live* bot only (no offline fallback).
 * Other roles: title-word match only; otherwise left empty for the user to pick (no fill-the-rest fallback).
 */
export function autoAssignRoles(roles: TeamDraftRole[], agents: CanvasAgent[]): Record<string, string | undefined> {
  const bots = agents.filter((a) => a.kind !== 'human' && !a.webhookChannel && !a.scheduler);
  const live = bots.filter(isLive).sort((a, b) => seenMs(b) - seenMs(a));
  const used = new Set<string>();
  const out: Record<string, string | undefined> = {};
  const lead = roles.find((r) => r.isLead);
  if (lead && live[0]) {
    out[lead.key] = live[0].id;
    used.add(live[0].id);
  }
  for (const role of roles) {
    if (role.isLead) continue;
    const words = role.title.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
    const match = live.find((a) => !used.has(a.id) && words.some((w) => a.name.toLowerCase().includes(w)));
    if (match) {
      out[role.key] = match.id;
      used.add(match.id);
    } else {
      out[role.key] = undefined;
    }
  }
  return out;
}

/** Agents whose name contains every typed word (case-insensitive); empty query → all. */
export function filterAgents<T extends { name: string }>(agents: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return agents;
  return agents.filter((a) => {
    const name = a.name.toLowerCase();
    return words.every((w) => name.includes(w));
  });
}

/** Roles that still need an agent; Create stays off until this is empty. */
export function unassignedRoles(roles: TeamDraftRole[], assignments: Record<string, unknown>): TeamDraftRole[] {
  return roles.filter((r) => !assignments[r.key]);
}
