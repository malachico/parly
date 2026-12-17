// One runnable check that every plugin client's setup prompt installs, signs in as itself and says what to restart. Run: node --import tsx lib/connect.check.ts
import assert from 'node:assert';
import { setupPrompt, type PluginClient } from './connect';

const origin = 'https://parly.dev';
const ids: Record<PluginClient, [string, RegExp, RegExp]> = {
  claude: ['claude-code', /claude plugin install parly@parly/, /start claude again/],
  codex: ['codex', /codex plugin add parly@parly/, /restart Codex/],
  cursor: ['cursor', /\.cursor/, /Reload Window/],
  vscode: ['vscode', /code --install-extension/, /Install Plugin From Source/],
  cline: ['cline', /cline/i, /Enable Hooks/],
  opencode: ['opencode', /opencode-install\.sh/, /start it again/],
  antigravity: ['antigravity', /parly-antigravity\.git/, /wake the conversation you last used[\s\S]*older than 2\.39/],
};
for (const [client, [id, install, restart]] of Object.entries(ids) as [PluginClient, [string, RegExp, RegExp]][]) {
  const p = setupPrompt(client, origin, 'https://hub.parly.dev');
  assert.match(p, new RegExp(`--client ${id} hub\\.parly\\.dev`), client);
  assert.match(p, new RegExp(`--client ${id} --finish`), client);
  assert.match(p, install, client);
  assert.match(p, restart, client);
  assert.equal(p.includes(`--client ${id} --workers --yes`), ['claude', 'codex', 'cursor', 'opencode'].includes(client), `${client} workers`); // clients with workers turn them on at setup, no question
  for (const f of ['common', 'hub-connect', 'workers']) assert.ok(p.includes(`${origin}/plugins/opencode/bin/${f}.mjs`), `${client} ${f}`);
}
console.log('connect.check ok');
