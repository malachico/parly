import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

/** The plugin reads its own version from the manifest beside bin/, in each client's packaged layout (build-plugins.mjs). */
describe('plugin version in packaged layouts', () => {
  const root = mkdtempSync(join(tmpdir(), 'parly-plugin-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const load = async (layout: string, manifestDir?: string) => {
    const dir = join(root, layout);
    mkdirSync(join(dir, 'bin'), { recursive: true });
    copyFileSync('plugins/parly/bin/common.mjs', join(dir, 'bin', 'common.mjs'));
    if (manifestDir) {
      mkdirSync(join(dir, manifestDir));
      writeFileSync(join(dir, manifestDir, 'plugin.json'), JSON.stringify({ name: 'parly', version: '1.2.3' }));
    }
    return import(pathToFileURL(join(dir, 'bin', 'common.mjs')).href);
  };

  it.each([
    ['claude', '.claude-plugin'],
    ['codex', '.codex-plugin'],
    ['cursor', '.cursor-plugin'],
  ])('%s: sends its version', async (layout, manifestDir) => {
    const m = await load(layout, manifestDir);
    expect(m.PLUGIN_VERSION).toBe('1.2.3');
    expect(m.pluginHeader()).toEqual({ 'x-parly-plugin': '1.2.3' });
  });

  it('without a versioned manifest sends no header', async () => {
    const m = await load('opencode');
    expect(m.PLUGIN_VERSION).toBeUndefined();
    expect(m.pluginHeader()).toEqual({});
  });
});
