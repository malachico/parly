import { describe, expect, it } from 'vitest';
import { LATEST_PLUGIN, pluginInfo } from '../src/lib/plugin.js';

describe('pluginInfo', () => {
  it('reads the newest version from the plugin manifest', () => {
    expect(LATEST_PLUGIN).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('flags an older plugin, comparing numerically', () => {
    expect(pluginInfo('0.7.9', '0.7.31')).toEqual({ version: '0.7.9', latest: '0.7.31', outdated: true });
    expect(pluginInfo('0.6.99', '0.7.0')?.outdated).toBe(true);
  });

  it('does not flag the newest or a newer plugin', () => {
    expect(pluginInfo('0.7.31', '0.7.31')?.outdated).toBe(false);
    expect(pluginInfo('0.8.0', '0.7.31')?.outdated).toBe(false);
  });

  it('reports an unparseable version as unknown, and nothing without a newest version', () => {
    expect(pluginInfo('garbage<script>', '0.7.31')).toEqual({ version: 'unknown', latest: '0.7.31' });
    expect(pluginInfo(undefined, '0.7.31')).toEqual({ version: 'unknown', latest: '0.7.31' });
    expect(pluginInfo('0.7.1', '')).toBeUndefined();
  });
});
