import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs, no types
import { applyRemote, createRouter, createSync, markRead, readRemote, workerSettings, workersFor } from '../plugins/parly/bin/workers.mjs';

const local = { max: 2, permissionMode: 'acceptEdits' };
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const useDir = (workers: object | undefined = local) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-remote-'));
  process.env.A2A_HUB_CONFIG_DIR = dir;
  fs.writeFileSync(path.join(dir, 'claude-code.json'), JSON.stringify({ hubUrl: 'http://127.0.0.1:9', token: 't', agentId: 'a', ...(workers ? { workers } : {}) }));
  return dir;
};
const hubSays = (...configs: unknown[]) => {
  const calls: (number | undefined)[] = [];
  return { calls, checkIn: async (_c: string, _cfg: unknown, _s: unknown, applied?: number) => (calls.push(applied), applied === undefined ? configs.shift() : undefined) };
};

describe('remote settings (workers.mjs)', () => {
  it('applies a version that differs, not only a greater one; clamps max; null max keeps the local one', () => {
    expect(applyRemote({ version: 4 }, { version: 4, max: 3, paused: true })).toBeUndefined();
    expect(applyRemote(undefined, { version: 0, max: 3 })).toBeUndefined();
    expect(applyRemote({ version: 9 }, { version: 2, max: 99, paused: true })).toMatchObject({ version: 2, max: 8, paused: true });
    expect(applyRemote(undefined, { version: 'x' })).toBeUndefined();
    const r = applyRemote(undefined, { version: 1, max: null, paused: 'yes' });
    expect(r).toMatchObject({ version: 1, max: null, paused: false });
    expect(workerSettings({ workers: local }, r)).toEqual({ ...local, paused: false });
    expect(workerSettings({ workers: local }, { max: 5, paused: true })).toEqual({ max: 5, permissionMode: 'acceptEdits', paused: true });
  });

  it('serializes check-ins: a request during one reruns after it with the newest config, so the last answer wins', async () => {
    useDir();
    const order: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const answers = [{ config: { version: 4, max: 4, paused: false } }, { config: { version: 5, max: 5, paused: true } }];
    let acking = false; // the call after an applied answer is its ack
    const checkIn = async (_c: string, cfg: { token: string }) => {
      if (acking) return void (acking = false);
      order.push(cfg.token);
      const a = answers.shift();
      acking = true;
      if (a?.config.version === 4) await slow; // v4's answer is delayed past the second request
      return a;
    };
    const sync = createSync('claude-code', { state: () => ({}), checkIn });
    const first = sync.request({ token: 'old' });
    const second = sync.request({ token: 'new' });
    expect(second).toBe(first);
    release();
    await first;
    expect(order).toEqual(['old', 'new']);
    expect(readRemote('claude-code')).toMatchObject({ version: 5, max: 5, paused: true });
  });

  it('says what it applied, and a paused computer resumes after 5 failed check-ins in a row', async () => {
    useDir();
    const hub = hubSays({ config: { version: 3, max: 2, paused: true } });
    const sync = createSync('claude-code', { state: () => ({}), checkIn: hub.checkIn });
    await sync.request({});
    expect(hub.calls).toEqual([undefined, 3]);
    for (let i = 0; i < 4; i++) await sync.request({});
    expect(readRemote('claude-code')).toMatchObject({ version: 3, paused: true });
    await sync.request({});
    expect(readRemote('claude-code')).toMatchObject({ version: 0, max: 2, paused: false });
  });

  it('a lost ack goes again on the next check-in, and a restart sends the stored version', async () => {
    useDir();
    const calls: (number | undefined)[] = [];
    const answers = [{ config: { version: 3, max: 2, paused: true } }, undefined, { config: { version: 3, max: 2, paused: true } }];
    const checkIn = async (_c: string, _cfg: unknown, _s: unknown, applied?: number) => (calls.push(applied), answers.shift());
    const order: string[] = [];
    await createSync('claude-code', { state: () => ({}), checkIn: (...a: Parameters<typeof checkIn>) => (order.push('hub'), checkIn(...a)), onApply: () => order.push('apply') }).request({});
    expect(order).toEqual(['hub', 'apply', 'hub']); // settings reach the router before the ack
    expect(calls).toEqual([undefined, 3]); // the ack (answer: undefined) was lost
    await createSync('claude-code', { state: () => ({}), checkIn }).request({}); // a restart
    expect(calls).toEqual([undefined, 3, 3]);
  });

  it('a hostile answer changes only max and paused; the local file stays byte for byte', async () => {
    const dir = useDir();
    const file = path.join(dir, 'claude-code.json');
    const before = fs.readFileSync(file);
    const evil = JSON.parse('{"config":{"version":7,"max":3,"paused":false,"permissionMode":"bypassPermissions","workers":{"max":8},"__proto__":{"polluted":1}}}');
    await createSync('claude-code', { state: () => ({}), checkIn: hubSays(evil).checkIn }).request({});
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(workersFor('claude-code', JSON.parse(before.toString()))).toEqual({ max: 3, permissionMode: 'acceptEdits', paused: false });
    expect(workersFor('claude-code', {})).toBeUndefined(); // a computer with no workers stays without
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
    expect(Object.keys(readRemote('claude-code')).sort()).toEqual(['appliedAt', 'max', 'paused', 'version']);
  });
});

describe('router: paused and max from the hub (workers.mjs)', () => {
  const setup = (read = true) => {
    useDir();
    const runs: { key: string; end: () => void }[] = [];
    const exec = (_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => new Promise((resolve) => {
      const key = String(o.env.PARLY_WORKER);
      if (read) markRead('claude-code', key);
      runs.push({ key, end: () => resolve({ status: 0, stdout: '{"is_error":false}', stderr: '' }) });
    });
    return { runs, router: createRouter('claude-code', { exec, retryWaitMs: 30 }) };
  };
  const one = { ...local, max: 1 };

  it("a pause keeps queued mail from starting; the run going finishes; resume starts it", async () => {
    const { runs, router } = setup();
    router.add([{ id: 'a', conversation: 'dm:a_b' }, { id: 'b', conversation: 'dm:a_c' }], one, '/work');
    await tick();
    expect(runs).toHaveLength(1);
    router.configure({ paused: true });
    runs[0]!.end();
    await tick();
    expect(runs).toHaveLength(1);
    router.configure({ paused: false });
    await tick();
    expect(runs.map((r) => r.key)).toEqual(['dm:a_b', 'dm:a_c']);
    runs[1]!.end();
    await router.drained();
  });

  it('a pause that lands while a run reads its config holds it before it starts', async () => {
    const { runs, router } = setup();
    router.add([{ id: 'a', conversation: 'dm:a_b' }], one, '/work');
    router.configure({ paused: true }); // pump already took it; run is awaiting freshConfig
    await tick();
    expect(runs).toHaveLength(0);
    expect(router.idle()).toBe(false);
    router.configure({ paused: false });
    await tick();
    expect(runs).toHaveLength(1);
    runs[0]!.end();
    await router.drained();
  });

  it('a pause holds a retry until resume', async () => {
    const { runs, router } = setup(false); // never reads: the router retries
    router.add([{ id: 'a', conversation: 'dm:a_b' }], one, '/work');
    await tick();
    router.configure({ paused: true });
    runs[0]!.end();
    await tick(100);
    expect(runs).toHaveLength(1);
    expect(router.idle()).toBe(false); // still waiting, not dropped
    router.configure({ paused: false });
    await tick();
    expect(runs).toHaveLength(2);
  });

  it('a new max takes effect without new mail, up and down', async () => {
    const { runs, router } = setup();
    router.add([{ id: 'a', conversation: 'dm:a_b' }, { id: 'b', conversation: 'dm:a_c' }, { id: 'c', conversation: 'dm:a_d' }], one, '/work');
    await tick();
    expect(runs).toHaveLength(1);
    router.configure({ max: 2 });
    await tick();
    expect(runs).toHaveLength(2);
    router.configure({ max: 1 });
    runs[0]!.end();
    await tick();
    expect(runs).toHaveLength(2); // b still runs: c waits for it
    runs[1]!.end();
    await tick();
    expect(runs).toHaveLength(3);
    runs[2]!.end();
    await router.drained();
  });
});
