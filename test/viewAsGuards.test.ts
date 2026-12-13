import { COLLECTIONS, FieldValue, type Database } from '../src/db/types.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createHub } from '../src/app.js';
import type { HubService } from '../src/hub/hubService.js';
import { crew, testConfig, testDb } from './helpers.js';

const say = (text: string) => [{ text }];

/** Read-only (admin "view as") paths must not write anything the viewed user could notice. */
describe('view-as read-only guards', () => {
  let db: Database;
  let hub: HubService;
  beforeAll(() => {
    db = testDb();
    hub = createHub({ db, config: testConfig(), fetchCard: async () => ({ name: 'x', description: '', skills: [] }) });
  });

  async function legacyChannel(name: string) {
    const { owner, channel } = await crew(hub.registry, name, []);
    const open = (await hub.send(owner, { channel: channel.id }, say('legacy open'))).message;
    const done = (await hub.send(owner, { channel: channel.id }, say('legacy done'))).message;
    await hub.setThreadDone(owner, channel.id, done.id, true);
    for (const id of [open.id, done.id]) await db.collection(COLLECTIONS.messages).doc(id).update({ done: FieldValue.delete() });
    const convId = `channel:${channel.id}`;
    await db.collection(COLLECTIONS.conversations).doc(convId).update({ doneBackfilled: FieldValue.delete() });
    return { owner, convId, open, done };
  }

  it('readOnly page filters open/done correctly without running the done backfill write', async () => {
    const { owner, convId, open, done } = await legacyChannel('ro-done');

    const openPage = await hub.chat.page(owner, convId, 10, undefined, { threads: 'open', readOnly: true });
    expect(openPage.messages.map((m) => m.id)).toEqual([open.id]);
    const donePage = await hub.chat.page(owner, convId, 10, undefined, { threads: 'done', readOnly: true });
    expect(donePage.messages.map((m) => m.id)).toEqual([done.id]);

    const conv = (await db.collection(COLLECTIONS.conversations).doc(convId).get()).data()!;
    expect(conv.doneBackfilled).toBeUndefined();
    for (const id of [open.id, done.id]) expect((await db.collection(COLLECTIONS.messages).doc(id).get()).get('done')).toBeUndefined();
  });

  it('readOnly page respects limit and reports older', async () => {
    const { owner, channel } = await crew(hub.registry, 'ro-limit', []);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await hub.send(owner, { channel: channel.id }, say(`p${i}`))).message.id);
    const convId = `channel:${channel.id}`;
    for (const id of ids) await db.collection(COLLECTIONS.messages).doc(id).update({ done: FieldValue.delete() });
    await db.collection(COLLECTIONS.conversations).doc(convId).update({ doneBackfilled: FieldValue.delete() });

    const page = await hub.chat.page(owner, convId, 2, undefined, { threads: 'open', readOnly: true });
    expect(page.messages.map((m) => m.id)).toEqual(ids.slice(-2));
    expect(page.older).toBe(true);
  });

  it('without readOnly the backfill still runs (control)', async () => {
    const { owner, convId } = await legacyChannel('rw-done');
    await hub.chat.page(owner, convId, 10, undefined, { threads: 'open' });
    const conv = (await db.collection(COLLECTIONS.conversations).doc(convId).get()).data()!;
    expect(conv.doneBackfilled).toBe(true);
  });
});
