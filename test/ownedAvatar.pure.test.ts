import { expect, it } from 'vitest';
import { Registry } from '../src/registry/registry.js';
import type { AgentRecord } from '../src/registry/types.js';

// The registry without a database: just the lookups setOwnedAvatar makes.
const owner = { id: 'owner1' } as AgentRecord;
const bot = { id: 'bot1', ownerId: 'owner1', avatar: 'abcd1234' } as AgentRecord;
const old = { id: 'bot2', ownerId: 'owner1', archived: true } as AgentRecord;
const saved: Record<string, unknown>[] = [];
const registry = Object.assign(Object.create(Registry.prototype) as Registry, {
  get: async (id: string) => ({ owner1: owner, bot1: bot, bot2: old })[id],
  agentStore: { update: async (_id: string, fields: Record<string, unknown>) => void saved.push(fields) },
});

it("lets only a bot's owner change its avatar", async () => {
  expect(await registry.setOwnedAvatar(owner, 'bot1', 'zzzz9999.hat-wizard-purple')).toBe('zzzz9999.hat-wizard-purple');
  expect(saved).toEqual([{ avatar: 'zzzz9999.hat-wizard-purple' }]);
  for (const caller of [bot, { id: 'admin', admin: true } as unknown as AgentRecord, { id: 'other' } as AgentRecord])
    await expect(registry.setOwnedAvatar(caller, 'bot1', 'yyyy8888')).rejects.toMatchObject({ code: 'forbidden' });
  await expect(registry.setOwnedAvatar(owner, 'nope', 'yyyy8888')).rejects.toMatchObject({ code: 'not_found' });
  await expect(registry.setOwnedAvatar(owner, 'bot1', 'bad seed!')).rejects.toMatchObject({ code: 'invalid' });
  await expect(registry.setOwnedAvatar(owner, 'bot1', 'abcd1234.cape')).rejects.toMatchObject({ code: 'invalid' });
  await expect(registry.setOwnedAvatar(owner, 'bot2', 'yyyy8888')).rejects.toMatchObject({ code: 'forbidden' });
  expect(saved).toHaveLength(1);
});
