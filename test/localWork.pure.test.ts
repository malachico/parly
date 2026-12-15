import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs, no types
import { actionOf, activityPayload, CHANGE_GAP_MS, clientScrub, flushActions, flushDue, OFF_MS, reportDue, reportWork, SAME_GAP_MS, SPOOL_GAP_MS, SPOOL_MAX, workClass } from '../plugins/parly/bin/localWork.mjs';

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

  it('backs off for ten minutes when the hub says no (403 or 404)', async () => {
    const answer = (status: number) => (async () => ({ status })) as unknown as typeof fetch;
    expect(await reportWork({ hubUrl: 'http://x', token: 't' }, 'edit', 5, answer(403))).toEqual({ offUntil: 5 + OFF_MS });
    expect(await reportWork({ hubUrl: 'http://x', token: 't' }, 'edit', 5, answer(404))).toEqual({ offUntil: 5 + OFF_MS });
    expect(await reportWork({ hubUrl: 'http://x', token: 't' }, 'edit', 5, answer(200))).toEqual({ cls: 'edit', at: 5 });
  });

  it('scrubs secrets on the machine and keeps the useful part', () => {
    const cases: Array<[string, string[], string[]]> = [
      ['curl -H "Authorization: Bearer abc123def" https://x.io', ['abc123def'], ['curl', 'https://x.io']],
      ['echo "token": "abc def"', ['abc', 'def'], ['echo']],
      ['git clone https://me:hunter2@github.com/a/b', ['hunter2'], ['git clone', 'github.com/a/b']],
      ['export OPENAI_API_KEY=sk-proj-aaaaaaaaaaaaaaaaaaaa', ['sk-proj-aaaa'], ['export']],
      ['gh secret set X --body "s3cr3t value"', ['s3cr3t'], ['gh secret set X']],
      ['mysql -u root -pS3cret db', ['S3cret'], ['mysql -u root']],
      ['echo ghp_' + 'a'.repeat(36), ['ghp_aaaa'], ['echo']],
      ['echo eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', ['eyJhbGci'], ['echo']],
      ['echo ' + 'ab12'.repeat(10), ['ab12ab12ab12'], ['echo']],
      ["cat <<'EOF' > f\npassword=topsecret\nEOF", ['topsecret'], ['cat <<']],
      ['curl -u admin:hunter2 https://x.io', ['hunter2'], ['curl -u admin:', 'https://x.io']],
      ['curl --user=admin:hunter2 x', ['hunter2'], ['curl']],
      ['echo {"password":"hunter2"}', ['hunter2'], ['echo']],
      ['sshpass -p hunter2 ssh box', ['hunter2'], ['sshpass -p', 'ssh box']],
      ['git clone https://me:p@ss@github.com/a/b', ['p@ss', 'ss@'], ['github.com/a/b']],
    ];
    for (const [input, gone, kept] of cases) {
      const out = clientScrub(input);
      for (const g of gone) expect(out, input).not.toContain(g);
      for (const k of kept) expect(out, input).toContain(k);
    }
    expect(clientScrub('docker run -p 8080:80 x && mkdir -p a/b && git-push-p')).toBe('docker run -p 8080:80 x && mkdir -p a/b && git-push-p');
    expect(clientScrub('x'.repeat(300)).length).toBeLessThanOrEqual(141);
    const longPath = '/Users/me/workspace/parly/plugins/parly/bin/localWork.mjs';
    expect(clientScrub(`cat ${longPath}`)).toBe(`cat ${longPath}`);
  });

  it('turns a hook event into one action: Parly tools skipped, other MCP tools by name only', () => {
    expect(actionOf({ tool_name: 'Bash', tool_input: { command: 'npm test\nmore' } })).toEqual({ tool: 'Bash', ok: true, detail: 'npm test' });
    expect(actionOf({ tool_name: 'Edit', tool_input: { file_path: '/a/b.ts' }, tool_response: { is_error: true } })).toEqual({ tool: 'Edit', ok: false, detail: '/a/b.ts' });
    expect(actionOf({ tool_name: 'mcp__plugin_parly_parly__reply', tool_input: { text: 'hi' } })).toBeUndefined();
    expect(actionOf({ tool_name: 'mcp__github__create_issue', tool_input: { body: 'private' } })).toEqual({ tool: 'mcp__github__create_issue', ok: true });
  });

  it('flushes the spool when full or old, and drops it when the hub says off', async () => {
    expect(flushDue([], 0)).toBe(false);
    expect(flushDue([{ at: 0 }], SPOOL_GAP_MS - 1)).toBe(false);
    expect(flushDue([{ at: 0 }], SPOOL_GAP_MS)).toBe(true);
    expect(flushDue(Array(SPOOL_MAX).fill({ at: 0 }), 1)).toBe(true);
    const answer = (status: number) => (async () => ({ status, ok: status < 300 })) as unknown as typeof fetch;
    const spool = [{ tool: 'Bash', ok: true, at: 1 }];
    expect(await flushActions({ hubUrl: 'http://x', token: 't' }, spool, 5, answer(403))).toEqual({ offUntil: 5 + OFF_MS, actions: [] });
    expect((await flushActions({ hubUrl: 'http://x', token: 't' }, spool, 5, answer(200))).actions).toEqual([]);
    expect(await flushActions({ hubUrl: 'http://x', token: 't' }, spool, 5, answer(503))).toEqual({ actions: spool, retryAt: 5 + SPOOL_GAP_MS });
    // after a 5xx the spool waits SPOOL_GAP_MS, even when full
    expect(flushDue(Array(SPOOL_MAX).fill({ at: 0 }), 5 + SPOOL_GAP_MS - 1, 5 + SPOOL_GAP_MS)).toBe(false);
    expect(flushDue(Array(SPOOL_MAX).fill({ at: 0 }), 5 + SPOOL_GAP_MS, 5 + SPOOL_GAP_MS)).toBe(true);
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
