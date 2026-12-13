import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs, no types
import { toolHookOutput } from '../plugins/parly/bin/common.mjs';
// @ts-expect-error plain .js, no types
import opencode from '../plugins/parly/opencode/parly.js';

const { withNote, gate } = opencode;
const note = 'New Parly messages: …';

describe('toolHookOutput', () => {
  it('answers Cline every time, with the news as contextModification', () => {
    expect(toolHookOutput('cline', '')).toEqual({ cancel: false });
    expect(toolHookOutput('cline', note)).toEqual({ cancel: false, contextModification: note });
  });
  it('gives VS Code both the top-level and the hookSpecificOutput field', () => {
    expect(toolHookOutput('vscode', note)).toEqual({ additionalContext: note, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } });
    expect(toolHookOutput('vscode', '')).toBeUndefined();
  });
  it('gives Claude Code, Codex and OpenCode hookSpecificOutput only, and nothing without news', () => {
    for (const client of ['claude-code', 'codex', 'opencode']) {
      expect(toolHookOutput(client, note)).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } });
      expect(toolHookOutput(client, '')).toBeUndefined();
    }
  });
});

describe("OpenCode's withNote", () => {
  it('appends to string content', () => {
    expect(withNote({ content: 'ok' }, note)).toEqual({ content: `ok\n\n${note}` });
  });
  it('adds a text part to array content', () => {
    const file = { type: 'file', uri: 'file:///a.png', mime: 'image/png' };
    expect(withNote({ content: [file] }, note)).toEqual({ content: [file, { type: 'text', text: note }] });
  });
  it('keeps the output the model would otherwise have seen when there is no content', () => {
    expect(withNote({ output: 'done' }, note).content).toEqual([
      { type: 'text', text: 'done' },
      { type: 'text', text: note },
    ]);
    expect(withNote({ output: { files: 2 }, content: [] }, note).content).toEqual([
      { type: 'text', text: '{"files":2}' },
      { type: 'text', text: note },
    ]);
  });
  it('keeps output and metadata, and copes with no result', () => {
    expect(withNote({ output: 'x', content: 'y', metadata: { a: 1 } }, note)).toEqual({ output: 'x', content: `y\n\n${note}`, metadata: { a: 1 } });
    expect(withNote(undefined, note)).toEqual({ content: [{ type: 'text', text: note }] });
  });
  it('leaves the original result alone', () => {
    const result = { content: [{ type: 'text', text: 'a' }] };
    withNote(result, note);
    expect(result.content).toHaveLength(1);
  });
});

describe("OpenCode's tool-check gate", () => {
  it('opens at once, then at most once per interval', () => {
    let t = 1_000;
    const due = gate(20_000, () => t);
    expect(due()).toBe(true);
    t += 19_999;
    expect(due()).toBe(false);
    t += 1;
    expect(due()).toBe(true);
    expect(due()).toBe(false);
  });
});
