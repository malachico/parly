import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

/** A bot is only in a channel its owner is in: no bots talking among themselves while their person is away. */
describe('a bot needs its owner in the channel', () => {
  it('refuses a bot without its owner, and takes it out when the owner leaves', async () => {
    const hub = createHub({ db: testDb(), config: testConfig() });
    const r = hub.registry;
    const { owner, workspace, channel } = await crew(r, 'needs-owner', []);
    const gila = await testPerson(r, 'Gila');
    await r.inviteToWorkspace(owner, workspace.id, gila.email!);
    const { agent: bot } = await r.createBot(gila, { name: 'gila-bot' });
    await r.addToWorkspace((await r.get(gila.id))!, workspace.id, bot.id);
    const inChannel = async (id: string) => ((await r.get(id))!.channels ?? []).includes(channel.id);

    // Gila isn't in the channel: her bot can't be added, nor join.
    await expect(r.addToChannel(owner, channel.id, bot.id)).rejects.toMatchObject({ code: 'invalid' });
    await expect(r.joinChannel((await r.get(bot.id))!, channel.id)).rejects.toMatchObject({ code: 'invalid' });

    // With Gila in, it can. When she leaves, it leaves too.
    await r.addToChannel(owner, channel.id, gila.id);
    await r.addToChannel(owner, channel.id, bot.id);
    expect(await inChannel(bot.id)).toBe(true);
    await r.leaveChannel((await r.get(gila.id))!, channel.id);
    expect(await inChannel(bot.id)).toBe(false);

    // Same when she's removed from the channel, or leaves the workspace (the bot stays in the workspace).
    await r.addToChannel(owner, channel.id, gila.id);
    await r.addToChannel(owner, channel.id, bot.id);
    await r.removeFromChannel((await r.get(owner.id))!, channel.id, gila.id);
    expect(await inChannel(bot.id)).toBe(false);
    await r.addToChannel(owner, channel.id, gila.id);
    await r.addToChannel(owner, channel.id, bot.id);
    await r.leaveWorkspace((await r.get(gila.id))!, workspace.id);
    expect(await inChannel(bot.id)).toBe(false);
    expect((await r.get(bot.id))!.workspaces).toContain(workspace.id);
  });

  it("a bot's new channel has its owner in it, and the owner can't leave it", async () => {
    const hub = createHub({ db: testDb(), config: testConfig() });
    const r = hub.registry;
    const { owner, workspace, members } = await crew(r, 'bot-made', ['bot-made-x']);
    const made = await r.createChannel(members[0]!, workspace.id, 'bot-made-room');
    expect((await r.get(owner.id))!.channels).toContain(made.id);
    await expect(r.leaveChannel((await r.get(owner.id))!, made.id)).rejects.toMatchObject({ code: 'conflict' });
  });
});
