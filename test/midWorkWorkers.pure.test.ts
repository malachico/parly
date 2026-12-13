import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs, no types
import { createRouter, markRead, spool, takeSpool, workerNudge } from '../plugins/parly/bin/workers.mjs';

const settings = { max: 2, permissionMode: 'bypassPermissions' };
const HOOK = path.join(__dirname, '../plugins/parly/bin/hub-events.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'midwork-workers-'));
const tick = () => new Promise((r) => setTimeout(r, 20));
const useDir = () => {
  const dir = tmp();
  process.env.A2A_HUB_CONFIG_DIR = dir;
  fs.writeFileSync(path.join(dir, 'claude-code.json'), JSON.stringify({ hubUrl: 'http://127.0.0.1:9', token: 't', agentId: 'a', workers: settings }));
  return dir;
};

describe('worker spool (workers.mjs)', () => {
  it('hands each conversation only its own mail, once, and keeps it private', () => {
    const dir = useDir();
    spool('claude-code', 'dm:a_b', { id: 'm1', from: 'Ann', preview: 'hi' });
    spool('claude-code', 'thread:c1:p1', { id: 'm2', from: 'Bob', preview: 'yo' });
    spool('claude-code', 'dm:a_b', { id: 'm3', from: 'Ann', preview: 'again' });
    expect(takeSpool('claude-code', 'dm:a_b', 100).map((e: { id: string }) => e.id)).toEqual(['m1', 'm3']);
    expect(takeSpool('claude-code', 'dm:a_b', 200)).toEqual([]); // already shown
    expect(takeSpool('claude-code', 'thread:c1:p1', 300).map((e: { id: string }) => e.id)).toEqual(['m2']);
    const files = fs.readdirSync(path.join(dir, 'claude-code.workers'));
    expect(files.filter((f) => f.endsWith('.pending'))).toHaveLength(2);
    for (const f of files) expect(fs.statSync(path.join(dir, 'claude-code.workers', f)).mode & 0o777).toBe(0o600);
  });

  it('nudges with who wrote and a preview', () => {
    expect(workerNudge('dm:a_b', [{ id: 'm1', from: 'Ann', preview: 'can you look?' }])).toBe(
      'New message in dm:a_b: call check_inbox with conversation "dm:a_b", answer it, then carry on\n- Ann: can you look?',
    );
  });
});

describe('router: mail answered mid-run (workers.mjs)', () => {
  it('drops only mail the session was shown and read after; the rest goes in the next run', async () => {
    useDir();
    const runs: { key: string; end: () => void }[] = [];
    const exec = (_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => new Promise((resolve) => {
      const key = String(o.env.PARLY_WORKER);
      markRead('claude-code', key);
      runs.push({ key, end: () => resolve({ status: 0, stdout: '{"is_error":false}', stderr: '' }) });
    });
    const done: string[][] = [];
    const router = createRouter('claude-code', { exec, onDone: (d: string[]) => done.push(d) });
    router.add([{ id: 'm1', conversation: 'dm:a_b' }], settings, '/work');
    await tick();
    router.add([{ id: 'm2', conversation: 'dm:a_b', from: 'Ann', text: 'read\nme' }], settings, '/work');
    // The session's tool hook shows it m2, then it reads its inbox; m3 comes after and is never shown.
    expect(takeSpool('claude-code', 'dm:a_b', Date.now() - 1000)).toEqual([{ id: 'm2', from: 'Ann', preview: 'read me' }]);
    markRead('claude-code', 'dm:a_b');
    router.add([{ id: 'm3', conversation: 'dm:a_b', from: 'Ann', text: 'later' }], settings, '/work');
    runs[0]!.end();
    await tick();
    expect(done).toEqual([['m2'], ['m1']]);
    expect(runs).toHaveLength(2); // m3 was never shown: it goes in a run of its own
    runs[1]!.end();
    await router.drained();
    expect(done).toEqual([['m2'], ['m1'], ['m3']]);
  });

  it('keeps mail shown but not read after', async () => {
    useDir();
    const runs: { end: () => void }[] = [];
    const exec = (_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => new Promise((resolve) => {
      markRead('claude-code', String(o.env.PARLY_WORKER));
      runs.push({ end: () => resolve({ status: 0, stdout: '{"is_error":false}', stderr: '' }) });
    });
    const done: string[][] = [];
    const router = createRouter('claude-code', { exec, onDone: (d: string[]) => done.push(d) });
    router.add([{ id: 'm1', conversation: 'dm:a_b' }], settings, '/work');
    await tick();
    router.add([{ id: 'm2', conversation: 'dm:a_b' }], settings, '/work');
    takeSpool('claude-code', 'dm:a_b', Date.now() + 60_000); // shown after the last read
    runs[0]!.end();
    await tick();
    expect(done).toEqual([['m1']]);
    expect(runs).toHaveLength(2);
    runs[1]!.end();
    await router.drained();
    expect(done).toEqual([['m1'], ['m2']]);
  });

  it('keeps mail read mid-run when the run then fails', async () => {
    useDir();
    const runs: { end: () => void }[] = [];
    let status = 1;
    const exec = (_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => new Promise((resolve) => {
      markRead('claude-code', String(o.env.PARLY_WORKER));
      const s = status;
      runs.push({ end: () => resolve({ status: s, stdout: s ? '' : '{"is_error":false}', stderr: s ? 'API error' : '' }) });
    });
    const done: string[][] = [];
    const router = createRouter('claude-code', { exec, onDone: (d: string[]) => done.push(d) });
    router.add([{ id: 'm1', conversation: 'dm:a_b' }], settings, '/work');
    await tick();
    router.add([{ id: 'm2', conversation: 'dm:a_b' }], settings, '/work');
    takeSpool('claude-code', 'dm:a_b', Date.now() - 1000);
    markRead('claude-code', 'dm:a_b');
    status = 0;
    runs[0]!.end();
    await tick();
    expect(done).toEqual([['m1']]); // the failed run's own mail, said to have failed; m2 not acked
    expect(runs).toHaveLength(2);
    runs[1]!.end();
    await router.drained();
    expect(done).toEqual([['m1'], ['m2']]);
  });

  it.each([
    [5000, false], // read sent the same ms it was shown: may have been under way already
    [5001, true],
  ])('counts mail shown at 5000 as read only by a read sent after it (sent at %i: %s)', async (sentAt, acked) => {
    useDir();
    const runs: { end: () => void }[] = [];
    const exec = (_c: string, _a: string[], o: { env: NodeJS.ProcessEnv }) => new Promise((resolve) => {
      markRead('claude-code', String(o.env.PARLY_WORKER), 1); // reads its inbox, long before m2 was shown
      runs.push({ end: () => resolve({ status: 0, stdout: '{"is_error":false}', stderr: '' }) });
    });
    const done: string[][] = [];
    const router = createRouter('claude-code', { exec, onDone: (d: string[]) => done.push(d) });
    router.add([{ id: 'm1', conversation: 'dm:a_b' }], settings, '/work');
    await tick();
    router.add([{ id: 'm2', conversation: 'dm:a_b' }], settings, '/work');
    takeSpool('claude-code', 'dm:a_b', 5000);
    markRead('claude-code', 'dm:a_b', sentAt);
    runs[0]!.end();
    await tick();
    expect(done).toEqual(acked ? [['m2'], ['m1']] : [['m1']]);
    expect(runs).toHaveLength(acked ? 1 : 2);
    runs[1]?.end();
    await router.drained();
  });

  it('keeps the newest read when an older request finishes last', async () => {
    useDir();
    const runs: { end: () => void }[] = [];
    const exec = () => new Promise((resolve) => runs.push({ end: () => resolve({ status: 0, stdout: '{"is_error":false}', stderr: '' }) }));
    const done: string[][] = [];
    const router = createRouter('claude-code', { exec, onDone: (d: string[]) => done.push(d) });
    router.add([{ id: 'm1', conversation: 'dm:a_b' }], settings, '/work');
    await tick();
    router.add([{ id: 'm2', conversation: 'dm:a_b' }], settings, '/work');
    takeSpool('claude-code', 'dm:a_b', 5000);
    markRead('claude-code', 'dm:a_b', 6000);
    markRead('claude-code', 'dm:a_b', 4000); // sent before m2 was shown, answered after
    runs[0]!.end();
    await router.drained();
    expect(done).toEqual([['m2'], ['m1']]);
  });
});

describe('worker tool hook (hub-events.mjs --event tool, PARLY_WORKER)', () => {
  const hook = (client: string, dir: string, key: string) =>
    spawnSync(process.execPath, [HOOK, '--client', client, '--event', 'tool'], { encoding: 'utf8', input: '{}', env: { ...process.env, A2A_HUB_CONFIG_DIR: dir, PARLY_WORKER: key } });

  it('shows its own spool as PostToolUse context (Claude Code, Codex), once', () => {
    const dir = useDir();
    spool('claude-code', 'dm:a_b', { id: 'm1', from: 'Ann', preview: 'hi' });
    spool('claude-code', 'dm:x_y', { id: 'm9', from: 'Zed', preview: 'not yours' });
    const out = JSON.parse(hook('claude-code', dir, 'dm:a_b').stdout);
    expect(out).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: workerNudge('dm:a_b', [{ id: 'm1', from: 'Ann', preview: 'hi' }]) } });
    expect(hook('claude-code', dir, 'dm:a_b').stdout).toBe('');
  });

  it("answers Cursor's postToolUse with additional_context, and {} when there's nothing", () => {
    const dir = tmp();
    process.env.A2A_HUB_CONFIG_DIR = dir;
    spool('cursor', 'dm:a_b', { id: 'm1', from: 'Ann', preview: 'hi' });
    expect(JSON.parse(hook('cursor', dir, 'dm:a_b').stdout)).toEqual({ additional_context: workerNudge('dm:a_b', [{ id: 'm1', from: 'Ann', preview: 'hi' }]) });
    expect(JSON.parse(hook('cursor', dir, 'dm:a_b').stdout)).toEqual({});
  });

  it("still answers Cursor {} when its spool can't be read", () => {
    const dir = tmp();
    process.env.A2A_HUB_CONFIG_DIR = dir;
    spool('cursor', 'dm:a_b', { id: 'm1', from: 'Ann', preview: 'hi' });
    const workers = path.join(dir, 'cursor.workers');
    const pending = fs.readdirSync(workers).find((f) => f.endsWith('.pending'))!;
    fs.mkdirSync(path.join(workers, pending.replace(/\.pending$/, '.delivered'))); // takeSpool's write throws
    const r = hook('cursor', dir, 'dm:a_b');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({});
  });

  it('stays quiet for every other event', () => {
    const dir = useDir();
    spool('claude-code', 'dm:a_b', { id: 'm1', from: 'Ann', preview: 'hi' });
    const r = spawnSync(process.execPath, [HOOK, '--client', 'claude-code', '--event', 'prompt'], { encoding: 'utf8', input: '{}', env: { ...process.env, A2A_HUB_CONFIG_DIR: dir, PARLY_WORKER: 'dm:a_b' } });
    expect(r.stdout).toBe('');
    expect(takeSpool('claude-code', 'dm:a_b')).toHaveLength(1); // still unshown
  });
});
