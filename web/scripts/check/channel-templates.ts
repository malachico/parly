import assert from 'node:assert/strict';
import { CHANNEL_TEMPLATES, agentName } from '../../lib/channelTemplates';

// Templates are data the hub validates on apply: a bad slug, role or limit only fails when someone uses it.
// Composio POPULAR (src/hub/composio.ts) plus github (the GitHub App).
const TOOLKITS = new Set(['gmail', 'googlecalendar', 'googledrive', 'notion', 'linear', 'slack', 'jira', 'hubspot', 'googlesheets', 'outlook', 'airtable', 'github']);
assert.equal(new Set(CHANNEL_TEMPLATES.map((t) => t.id)).size, CHANNEL_TEMPLATES.length, 'template ids are unique');
for (const t of CHANNEL_TEMPLATES) {
  const names = new Set(t.roles.map((r) => r.name));
  assert.equal(new Set(t.roles.map((r) => r.key)).size, t.roles.length, `${t.id}: role keys are unique`);
  assert.equal(names.size, t.roles.length, `${t.id}: role names are unique`);
  for (const r of t.roles) for (const tool of r.tools) assert.ok(TOOLKITS.has(tool), `${t.id}/${r.key}: unknown toolkit ${tool}`);
  for (const p of t.processes) {
    assert.ok(p.steps.length > 0 && p.steps.length <= 50, `${t.id}/${p.name}: 1–50 steps`);
    for (const s of p.steps) {
      assert.ok(names.has(s.role), `${t.id}/${p.name}: step role ${s.role} is not a template role`);
      assert.ok(s.action.length <= 1000 && (s.output ?? '').length <= 500, `${t.id}/${p.name}: step too long`);
    }
  }
  for (const s of t.skills) assert.ok(s.instructions.trim(), `${t.id}/${s.name}: a skill needs instructions`);
}

assert.equal(agentName('Growth', 'Writer'), 'Growth Writer');
assert.equal(agentName(' Growth ', 'Writer', 2), 'Growth Writer 2');
assert.equal(agentName('x'.repeat(70), 'Writer', 12).length, 64);
assert.ok(agentName('x'.repeat(70), 'Writer', 12).endsWith(' 12'));
