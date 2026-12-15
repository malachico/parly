import { describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import { channelKey, dmKey } from '../src/chat/chat.js';
import { crew, testConfig, testDb, testPerson } from './helpers.js';

/** An owner reads all their bots' conversations, except others' private DMs with them. */
describe('owner reads', () => {
  it("lets the owner page through the bot's channel, and no one else", async () => {
    const hub = createHub({ db: testDb(), config: testConfig() });
    const r = hub.registry;
    const { owner, workspace, channel } = await crew(r, 'owner-reads', []);
    const gila = await testPerson(r, 'Gila');
    await r.inviteToWorkspace(owner, workspace.id, gila.email!);
    const { agent: bot } = await r.createBot(gila, { name: 'gila-bot' });
    await r.addToWorkspace((await r.get(gila.id))!, workspace.id, bot.id);
    await r.addToChannel(owner, channel.id, gila.id);
    await r.addToChannel(owner, channel.id, bot.id);
    await hub.chat.post((await r.get(owner.id))!, { channelId: channel.id }, { parts: [{ text: 'hello channel' }] });

    const page = await hub.ownerPage((await r.get(gila.id))!, bot.id, channelKey(channel.id), 20);
    expect(page.messages.map((m) => m.parts.map((p) => p.text).join(''))).toContain('hello channel');
    // Someone else's bot is "not found", not "forbidden".
    await expect(hub.ownerPage((await r.get(owner.id))!, bot.id, channelKey(channel.id), 20)).rejects.toThrow(/No bot/);
  });

  it("shows the owner the bot's channels and its DMs with the owner, not others' DMs with it", async () => {
    const db = testDb();
    const hub = createHub({ db, config: testConfig() });
    const r = hub.registry;
    const { owner, workspace, channel } = await crew(r, 'owner-dms', []);
    const gila = await testPerson(r, 'Gila');
    await r.inviteToWorkspace(owner, workspace.id, gila.email!);
    const { agent: bot } = await r.createBot(gila, { name: 'gila-bot' });
    await r.addToWorkspace((await r.get(gila.id))!, workspace.id, bot.id);
    await r.addToChannel(owner, channel.id, gila.id);
    await r.addToChannel(owner, channel.id, bot.id);
    await hub.chat.post((await r.get(owner.id))!, { channelId: channel.id }, { parts: [{ text: 'hello channel' }] });
    const dan = await testPerson(r, 'Dan');
    await r.inviteToWorkspace(owner, workspace.id, dan.email!);
    // Only a public bot takes DMs from people other than its owner.
    await db.collection('agents').doc(bot.id).update({ public: true });
    await hub.chat.post((await r.get(dan.id))!, { dm: bot.id }, { parts: [{ text: 'private to the bot' }] });
    await hub.chat.post((await r.get(gila.id))!, { dm: bot.id }, { parts: [{ text: 'from the owner' }] });

    const me = (await r.get(gila.id))!;
    const views = await hub.ownerConversations(me, bot.id);
    expect(views.some((v) => v.kind === 'channel' && v.channel?.id === channel.id)).toBe(true);
    expect(views.filter((v) => v.kind === 'direct').map((v) => v.with?.id)).toEqual([gila.id]);
    await expect(hub.ownerPage(me, bot.id, dmKey(bot.id, dan.id), 20)).rejects.toThrow(/No conversation/);
    await expect(hub.ownerPage(me, bot.id, `agent:${dan.id}`, 20)).rejects.toThrow(/No conversation/);
    const mine = await hub.ownerPage(me, bot.id, `agent:${gila.id}`, 20);
    expect(mine.messages.map((m) => m.parts.map((p) => p.text).join(''))).toContain('from the owner');
  });
});
