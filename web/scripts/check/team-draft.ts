/**
 * Pure checks for team-wizard draft helpers (PR B).
 * Run: npx tsx web/scripts/check/team-draft.ts
 */
import assert from 'node:assert/strict';
import { autoAssignRoles, fallbackTeamDraft, filterAgents, TEAM_DRAFT_CHIPS, unassignedRoles } from '../../lib/teamDraft';
import type { CanvasAgent } from '../../lib/hub-types';

assert.equal(TEAM_DRAFT_CHIPS.length, 4);

const draft = fallbackTeamDraft('Ship features for my web app. Fast.');
assert.equal(draft.source, 'fallback');
assert.ok(draft.roles.some((r) => r.isLead));
assert.equal(draft.roles.filter((r) => r.isLead).length, 1);
assert.ok(draft.name.length <= 40);

const agents: CanvasAgent[] = [
  {
    id: 'live',
    name: "Malachi's Cursor",
    kind: 'mailbox',
    avatar: 'x',
    presence: { state: 'listening', source: 'plugin', checkedAt: '2026-12-01T12:00:00.000Z' },
    teams: [],
  },
  {
    id: 'quiet',
    name: 'Dev Bot',
    kind: 'mailbox',
    avatar: 'y',
    presence: { state: 'quiet', lastSeen: '2020-01-01T00:00:00.000Z' },
    teams: [],
  },
  {
    id: 'live-dev',
    name: 'Feature Developer',
    kind: 'mailbox',
    avatar: 'z',
    presence: { state: 'listening', source: 'plugin', checkedAt: '2026-12-01T11:00:00.000Z' },
    teams: [],
  },
];
const assign = autoAssignRoles(draft.roles, agents);
assert.equal(assign.lead, 'live');
assert.equal(assign.developer, 'live-dev'); // title-word match only; no fill-the-rest

const offlineOnly = autoAssignRoles(draft.roles, [agents[1]!]);
assert.equal(offlineOnly.lead, undefined); // no live → no auto lead
assert.equal(offlineOnly.developer, undefined);

assert.deepEqual(filterAgents(agents, '').map((a) => a.id), ['live', 'quiet', 'live-dev']);
assert.deepEqual(filterAgents(agents, '  DEV ').map((a) => a.id), ['quiet', 'live-dev']);
assert.deepEqual(filterAgents(agents, 'feature dev').map((a) => a.id), ['live-dev']);
assert.deepEqual(filterAgents(agents, 'nobody'), []);

assert.deepEqual(unassignedRoles(draft.roles, { lead: { agentId: 'live' } }).map((r) => r.key), ['developer']);
assert.deepEqual(unassignedRoles(draft.roles, { lead: { agentId: 'live' }, developer: { agentId: 'live-dev' } }), []);
assert.deepEqual(unassignedRoles(draft.roles, { lead: null, developer: { agentId: 'x' } }).map((r) => r.key), ['lead']);

