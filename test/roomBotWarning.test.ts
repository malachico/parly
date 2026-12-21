import { describe, expect, it, onTestFinished } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../src/app.js';
import { botWarnings } from '../src/rooms/botWarning.js';
import { freePort, httpCaller, testConfig, testDb } from './helpers.js';

describe('botWarnings', () => {
  it('says nothing for a bot that is only in this room', () => {
    expect(botWarnings([{ name: 'Room bot', workspaces: ['room'] }], 'room')).toEqual([]);
  });

  it('counts the workspaces other than this room', () => {
    expect(botWarnings([{ name: 'Claude', workspaces: ['home', 'other', 'room'] }], 'room')).toEqual([
      'Claude is also in 2 other workspace(s). It can read them and could bring what it reads into this room.',
    ]);
  });

  it('warns for each bot that is in another workspace', () => {
    expect(
      botWarnings(
        [
          { name: 'Only here', workspaces: ['room'] },
          { name: 'Also home', workspaces: ['home', 'room'] },
        ],
        'room',
      ),
    ).toEqual(['Also home is also in 1 other workspace(s). It can read them and could bring what it reads into this room.']);
  });
});

describe('opening a room with a bot that is in other workspaces', () => {
  it('still creates the side and returns the warning', async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const { app } = createApp({ db: testDb(), config: testConfig({ port, publicUrl: base }) });
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    onTestFinished(() => new Promise<void>((r) => server.close(() => r())));
    const call = httpCaller(() => base);
    const person = await call(undefined, 'POST', '/auth/google', { idToken: 'dev:room-bot@people.test' });
    expect(person.status).toBe(200);
    const token = person.json.token as string;
    const home = (await call(token, 'POST', '/workspaces', { name: 'Home' })).json.id as string;
    const bot = (await call(token, 'POST', '/agents/bots', { name: 'Claude' })).json.agent.id as string;
    expect((await call(token, 'POST', `/workspaces/${home}/members`, { agentId: bot })).status).toBeLessThan(300);

    const opened = await call(token, 'POST', '/rooms', { goal: 'a deal', invite: 'guest@people.test', side: 'Buyer', bots: [bot] });
    expect(opened.status).toBe(201);
    expect(opened.json.warnings).toEqual(['Claude is also in 1 other workspace(s). It can read them and could bring what it reads into this room.']);
    expect(opened.json.room.sides).toEqual([expect.objectContaining({ name: 'Buyer' })]);
  });
});
