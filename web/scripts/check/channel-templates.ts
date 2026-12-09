import assert from 'node:assert/strict';
import { CHANNEL_TEMPLATES, TOOL_LABELS, agentName, newAgentCount, templateTools } from '../../lib/channelTemplates';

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
  for (const s of t.skills) {
    assert.ok(s.roles.length >= 1, `${t.id}/${s.name}: a skill is given to at least one role`);
    for (const r of s.roles) assert.ok(names.has(r), `${t.id}/${s.name}: unknown role ${r}`);
  }
  // Teams a business can run with: a full context, a handful of roles, real skills and processes.
  const words = (x: string) => x.split(/\s+/).filter(Boolean).length;
  assert.ok(words(t.context) >= 120, `${t.id}: context under 120 words`);
  assert.ok(t.roles.length >= 3 && t.roles.length <= 5, `${t.id}: 3–5 roles`);
  assert.ok(t.skills.length >= 2 && t.skills.length <= 4, `${t.id}: 2–4 skills`);
  assert.ok(t.processes.length >= 2 && t.processes.length <= 3, `${t.id}: 2–3 processes`);
  for (const s of t.skills) assert.ok(words(s.instructions) >= 60, `${t.id}/${s.name}: instructions too thin`);
  for (const p of t.processes) for (const s of p.steps) assert.ok(s.action.length <= 280 && (s.output ?? '').length <= 120, `${t.id}/${p.name}: step over the hub's limits`);
}

assert.equal(agentName('Growth', 'Writer'), 'Growth Writer');
assert.equal(agentName(' Growth ', 'Writer', 2), 'Growth Writer 2');
assert.equal(agentName('x'.repeat(70), 'Writer', 12).length, 64);
assert.ok(agentName('x'.repeat(70), 'Writer', 12).endsWith(' 12'));

for (const t of CHANNEL_TEMPLATES) for (const tool of templateTools(t)) assert.ok(TOOL_LABELS[tool], `${t.id}: no label for ${tool}`);
const dev = CHANNEL_TEMPLATES.find((t) => t.id === 'dev')!;
assert.deepEqual(templateTools(dev), ['linear', 'github', 'notion']);
assert.equal(newAgentCount(dev, {}), 4);
assert.equal(newAgentCount(dev, { lead: '', builder: 'agent-1' }), 2);
