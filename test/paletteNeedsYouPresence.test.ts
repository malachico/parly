import { describe, expect, it } from 'vitest';
import { buildPaletteItems } from '../web/components/crew-canvas/palette.js';

const noop = () => {};

describe('palette "Needs you" rows', () => {
  it('Needs you and Recent rows show the sender with live presence, so an online agent is not drawn offline', () => {
    const pro = { id: 'pro', name: 'Pro Claude Code', kind: 'mailbox', listening: true, teams: [], presence: { state: 'listening' } };
    const items = buildPaletteItems({
      teams: [],
      attention: {
        waiting: [{ kind: 'mention', replyTo: 'thread:c:p', open: 'thread:c:p', from: 'Pro Claude Code', fromId: 'pro', text: 'hi', at: '2026-12-16T12:00:00Z' }],
        unread: [],
        // Recent's `who` is a snapshot from when the list loaded; stale here (offline) while the agent is live.
        recent: [{ key: 'dm:pro', title: 'Pro Claude Code', preview: 'hi', unread: 0, who: { id: 'pro', name: 'Pro Claude Code', kind: 'mailbox', listening: false } }],
      },
      agentsById: new Map([['pro', pro]]),
      meId: 'me', ws: 'w', joinableChannels: [], canUseNotes: false, guest: false,
      pushPanel: noop, navigate: noop, pushNewChannel: noop, flyToBox: noop, setActiveWaiting: noop,
      setSelAgentId: noop, setSelTeamId: noop, addNote: noop, connectAgent: noop, startNewTeam: noop, tidyUp: noop, fitAll: noop,
    } as never);
    for (const group of ['Needs you', 'Recent']) {
      expect(items.find((i) => i.group === group)!.who).toMatchObject({ id: 'pro', listening: true });
    }
  });
});
