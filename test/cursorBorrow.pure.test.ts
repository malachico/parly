import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
// @ts-expect-error plain .mjs
import { borrowedByCursor } from '../plugins/parly/bin/common.mjs';

it('the Claude Code plugin stays out of Cursor, which also loads ~/.claude/plugins', () => {
  expect(borrowedByCursor('claude-code', { CURSOR_INVOKED_AS: 'agent' })).toBe(true);
  expect(borrowedByCursor('claude-code', { AGENT_CLI_SOCKET_PATH: '/tmp/s' })).toBe(true);
  expect(borrowedByCursor('claude-code', { VSCODE_PID: '1' })).toBe(true);
  expect(borrowedByCursor('claude-code', { VSCODE_PID: '1', CLAUDECODE: '1' })).toBe(false); // Claude Code in a Cursor/VS Code terminal
  expect(borrowedByCursor('claude-code', {})).toBe(false);
  expect(borrowedByCursor('cursor', { CURSOR_INVOKED_AS: 'agent' })).toBe(false); // Cursor's own plugin
});

it('hub-mcp started by Cursor with the Claude Code flag exits without serving tools', () => {
  const { CLAUDECODE: _, ...env } = process.env;
  const r = spawnSync(process.execPath, ['plugins/parly/bin/hub-mcp.mjs', '--client', 'claude-code'], {
    encoding: 'utf8',
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
    env: { ...env, CURSOR_INVOKED_AS: 'agent', A2A_HUB_CONFIG_DIR: '/nonexistent-parly-test' },
    timeout: 10_000,
  });
  expect(r.status).toBe(0);
  expect(r.stdout).toBe('');
});
