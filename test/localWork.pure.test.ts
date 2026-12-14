import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs, no types
import { activityPayload, CHANGE_GAP_MS, OFF_MS, reportDue, reportWork, SAME_GAP_MS, workClass } from '../plugins/parly/bin/localWork.mjs';

const HOOK = path.join(__dirname, '../plugins/parly/bin/hub-events.mjs');

describe('local work hook (#861 PR 11)', () => {
  it('classes tools coarsely, and leaves MCP and unknown tools alone', () => {
    expect(workClass({ tool_name: 'Edit', tool_input: { file_path: '/secret/plan.md' } })).toBe('edit');
    expect(workClass({ tool_name: 'Bash', tool_input: { command: 'cat ~/.ssh/id_rsa' } })).toBe('command');
    expect(workClass({ tool_name: 'Grep' })).toBe('read');
    expect(workClass({ tool_name: 'apply_patch' })).toBe('edit'); // Codex
    expect(workClass({ postToolUse: { toolName: 'execute_command' } })).toBe('command'); // Cline
    expect(workClass({ tool_name: 'mcp__parly__reply' })).toBeUndefined();
    expect(workClass({ tool_name: 'WebFetch' })).toBeUndefined();
    expect(workClass({})).toBeUndefined();
  });

  it('the payload carries a class and nothing else', () => {
    expect(activityPayload('edit')).toEqual({ class: 'edit' });
  });

  it('reports a new class soon, the same class once a minute, nothing while the hub says off', () => {
    const now = 1_000_000;
    expect(reportDue(undefined, 'edit', now)).toBe(true);
    expect(reportDue({ cls: 'edit', at: now - SAME_GAP_MS + 1 }, 'edit', now)).toBe(false);
    expect(reportDue({ cls: 'edit', at: now - SAME_GAP_MS }, 'edit', now)).toBe(true);
    expect(reportDue({ cls: 'edit', at: now - CHANGE_GAP_MS + 1 }, 'read', now)).toBe(false);
    expect(reportDue({ cls: 'edit', at: now - CHANGE_GAP_MS }, 'read', now)).toBe(true);
    expect(reportDue({ offUntil: now + 1 }, 'edit', now)).toBe(false);
    expect(reportDue(undefined, undefined, now)).toBe(false);
  });

  it('backs off for ten minutes when the hub says no (403, or 404 with the flag off)', async () => {
    const answer = (status: number) => (async () => ({ status })) as unknown as typeof fetch;
    expect(await reportWork({ hubUrl: 'http://x', token: 't' }, 'edit', 5, answer(403))).toEqual({ offUntil: 5 + OFF_MS });
    expect(await reportWork({ hubUrl: 'http://x', token: 't' }, 'edit', 5, answer(404))).toEqual({ offUntil: 5 + OFF_MS });
    expect(await reportWork({ hubUrl: 'http://x', token: 't' }, 'edit', 5, answer(200))).toEqual({ cls: 'edit', at: 5 });
  });

  it('the real hook sends only the class, never the path or the command it saw', async () => {
    const bodies: string[] = [];
    const server = createServer((req, res) => {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', () => {
        if (req.url === '/agents/me/activity') bodies.push(b);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ result: 'written' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'localwork-'));
    try {
      const hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      fs.writeFileSync(path.join(dir, 'vscode.json'), JSON.stringify({ hubUrl, token: 'tok' }));
      fs.writeFileSync(path.join(dir, 'vscode.state.json'), JSON.stringify({ lastToolCheck: Date.now() })); // no news check
      const { PARLY_WORKER: _, ...env } = process.env; // as the main session, though these tests may run inside a worker
      const run = (input: object, worker?: string) =>
        new Promise<void>((resolve) => {
          const p = spawn('node', [HOOK, '--client', 'vscode', '--event', 'tool'], { env: { ...env, A2A_HUB_CONFIG_DIR: dir, ...(worker ? { PARLY_WORKER: worker } : {}) } });
          p.on('close', () => resolve());
          p.stdin.end(JSON.stringify(input));
        });
      await run({ tool_name: 'Bash', tool_input: { command: 'rm -rf /home/me/secret-project' }, tool_response: 'done' });
      expect(bodies).toEqual([JSON.stringify({ class: 'command' })]);
      await run({ tool_name: 'Bash', tool_input: { command: 'ls' } }); // same class within the minute: nothing sent
      expect(bodies).toHaveLength(1);
      const statePath = path.join(dir, 'vscode.state.json');
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      fs.writeFileSync(statePath, JSON.stringify({ ...state, work: { ...state.work, at: state.work.at - CHANGE_GAP_MS } })); // past the gap for a new class
      await run({ tool_name: 'Write', tool_input: { file_path: '/home/me/notes.md', content: 'private' } }, 'thread:c:t'); // a worker session reports too
      expect(bodies).toEqual([JSON.stringify({ class: 'command' }), JSON.stringify({ class: 'edit' })]);
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
