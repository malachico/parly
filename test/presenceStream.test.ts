import { afterEach, describe, expect, it, vi } from 'vitest';
import { HubService } from '../src/hub/hubService.js';
import type { AgentRecord } from '../src/registry/types.js';

const viewer = { id: 'me', kind: 'human', channels: ['c1'] } as unknown as AgentRecord;
const bot = { id: 'bot', kind: 'mailbox', channels: ['c1'], ownerId: 'me' } as unknown as AgentRecord;
const stranger = { id: 'far', kind: 'mailbox', channels: ['c9'] } as unknown as AgentRecord;

/**
 * streamEvents on a hub whose stores are stubs: the viewer can see `visible` (Registry.visibleTo), and each round,
 * `step(round)` runs as the feed's wait returns empty. Resolves to the `presence` events' hashes.
 */
function stream(step: (round: number) => void, rounds: number, visible = [viewer, bot]) {
  let round = 0;
  const hub = Object.create(HubService.prototype) as HubService;
  Object.assign(hub, {
    registry: { get: async (id: string) => (id === viewer.id ? viewer : undefined), visibleTo: async () => visible },
    chat: {
      events: async (_a: AgentRecord, cursor: string | undefined) => {
        step(round++);
        vi.advanceTimersByTime(20_000);
        return { events: [], activity: 0, activityIn: [], reads: [], cursor: cursor ?? 'c' };
      },
    },
  });
  const presence: string[] = [];
  const send = (event: string, data: unknown) => event === 'presence' && presence.push((data as { online: string }).online);
  return hub.streamEvents(viewer, 'c', send, () => round < rounds, Date.now() + 3_600_000).then(() => presence);
}

const listen = (a: AgentRecord, ms: number) => (a.listeningUntil = new Date(Date.now() + ms).toISOString());

describe('web stream presence', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete bot.listeningUntil;
    delete stranger.listeningUntil;
  });

  it('sends `presence` on open, when a bot opens a wait, and when its lease lapses, not on a renewal', async () => {
    vi.useFakeTimers();
    const sent = await stream((round) => {
      if (round === 1) listen(bot, 90_000); // opens a wait
      if (round === 2) listen(bot, 90_000); // renews it: still online
      // round 3+: no renewal; the lease lapses ~90 s later
    }, 10);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toBe(sent[0]); // offline again: same hash as at open
  });

  it('ignores agents the viewer cannot see', async () => {
    vi.useFakeTimers();
    const sent = await stream((round) => {
      if (round === 1) listen(stranger, 90_000);
    }, 4);
    expect(sent).toHaveLength(1); // only the opening one
  });

  it('watches every visible agent, not just channel peers (a public or workspace bot, a DM peer)', async () => {
    vi.useFakeTimers();
    const sent = await stream((round) => {
      if (round === 1) listen(stranger, 90_000);
    }, 4, [viewer, stranger]);
    expect(sent).toHaveLength(2);
  });

  it('a new stream’s first hash shows a change made while no stream was open, and only then', async () => {
    vi.useFakeTimers();
    listen(bot, 90_000);
    const before = await stream(() => {}, 1);
    vi.advanceTimersByTime(120_000); // disconnected while the lease lapses
    const after = await stream(() => {}, 1);
    const again = await stream(() => {}, 1);
    expect(after[0]).not.toBe(before.at(-1)); // the client refreshes
    expect(again[0]).toBe(after[0]); // a reconnect with nothing changed does not
  });
});
