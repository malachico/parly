import { describe, expect, it } from 'vitest';
import type { SkillRecord } from '../src/registry/types.js';
import { checkSkillFilePath, findSecret, importSkill, parseSkillFile, skillHash } from '../src/registry/skillImport.js';

const md = (body = 'Do the thing.') =>
  Buffer.from(`---\nname: deploy\ndescription: >\n  Ship it\n  safely\n---\n${body}\n`);

function deps(bytes: Buffer, existing: Partial<SkillRecord>[] = []) {
  const calls: string[] = [];
  return {
    calls,
    d: {
      readOwned: async () => bytes,
      ownedSkills: async () => existing as SkillRecord[],
      create: async (input: { name: string }) => (calls.push(`create:${input.name}`), { id: 'new1', ...input } as unknown as SkillRecord),
      update: async (id: string) => (calls.push(`update:${id}`), { id } as SkillRecord),
    },
  };
}

describe('skill import', () => {
  it('parses frontmatter and folded scalars', () => {
    expect(parseSkillFile(md())).toEqual({ name: 'deploy', description: 'Ship it safely', instructions: 'Do the thing.' });
    expect(parseSkillFile(Buffer.from('just text'))).toEqual({ instructions: 'just text' });
    expect(() => parseSkillFile(Buffer.from([0xff, 0xfe, 0x00]))).toThrow(/UTF-8/);
  });

  it('reports secret type and line, never the value', () => {
    expect(findSecret('ok\nkey AKIAABCDEFGHIJKLMNOP')).toEqual({ type: 'AWS access key', line: 2 });
    expect(findSecret('nothing here')).toBeUndefined();
  });

  it('rejects paths outside the skill folder', () => {
    expect(checkSkillFilePath('scripts\\run.sh')).toBe('scripts/run.sh');
    for (const p of ['../x', '/etc/passwd', 'C:/x', 'a/../../b']) expect(() => checkSkillFilePath(p)).toThrow();
  });

  it('dedupes by name and hash', async () => {
    const bytes = md();
    let t = deps(bytes);
    expect((await importSkill(t.d, { fromFile: 'f', dryRun: true })).status).toBe('new');
    expect((await importSkill(t.d, { fromFile: 'f', source: 'claude-code' })).status).toBe('created');
    expect(t.calls).toEqual(['create:deploy']);

    t = deps(bytes, [{ id: 's1', name: 'Deploy', hash: skillHash(bytes) }]);
    expect(await importSkill(t.d, { fromFile: 'f', replace: true })).toMatchObject({ status: 'unchanged', id: 's1' });

    t = deps(bytes, [{ id: 's1', name: 'deploy', hash: 'old' }]);
    expect((await importSkill(t.d, { fromFile: 'f' })).status).toBe('exists');
    expect((await importSkill(t.d, { fromFile: 'f', replace: true, dryRun: true })).status).toBe('exists');
    expect((await importSkill(t.d, { fromFile: 'f', replace: true })).status).toBe('replaced');
    expect(t.calls).toEqual(['update:s1']);
  });

  it('blocks secrets on dryRun, throws without it', async () => {
    const t = deps(md('token AKIAABCDEFGHIJKLMNOP'));
    const r = await importSkill(t.d, { fromFile: 'f', dryRun: true });
    expect(r.status).toBe('blocked');
    expect(r.reason).not.toContain('AKIA');
    await expect(importSkill(t.d, { fromFile: 'f' })).rejects.toThrow(/Blocked/);
    expect(t.calls).toEqual([]);
  });
});
