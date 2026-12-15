import { readFileSync } from 'node:fs';

/**
 * The newest Parly plugin: the version in this build's plugins/parly (the Docker image copies its plugin.json).
 * The hub and the plugin marketplace both ship from main, so this is what an update installs. Undefined if missing.
 */
export const LATEST_PLUGIN = ((): string | undefined => {
  try {
    const v = JSON.parse(readFileSync(new URL('../../plugins/parly/.claude-plugin/plugin.json', import.meta.url), 'utf8')).version;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
})();

const VERSION = /^\d+(\.\d+)*$/;

/**
 * The calling plugin's version (its x-parly-plugin header) against the newest: `outdated` when an update would bring a
 * newer one. Nothing at all when the hub doesn't know the newest; a client that sent no version gets `version: 'unknown'`.
 */
export function pluginInfo(sent: string | undefined, latest = LATEST_PLUGIN) {
  if (!latest) return undefined;
  const version = sent && VERSION.test(sent) ? sent : undefined;
  if (!version) return { version: 'unknown', latest };
  return { version, latest, outdated: version.localeCompare(latest, undefined, { numeric: true }) < 0 };
}
