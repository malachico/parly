import { describe, expect, it } from 'vitest';
import { appendPage, dedupe, knowledgeUrl, listOpts, parseKnowledgeParams, quoteHref, sinceOf } from '../web/lib/knowledge.js';

const entry = (id: string) => ({ id, workspaceId: 'w', kind: 'topic' as const, title: `T ${id}`, sources: [] });
const NOW = Date.parse('2026-12-12T00:00:00.000Z');

describe('knowledge list', () => {
  it('parseKnowledgeParams reads valid values and drops unknown ones', () => {
    expect(parseKnowledgeParams(new URLSearchParams('entry=e1&q=hi&kind=person&time=30d&sort=linked'))).toEqual({
      entry: 'e1', q: 'hi', kind: 'person', time: '30d', sort: 'linked', view: 'graph',
    });
    expect(parseKnowledgeParams(new URLSearchParams('view=list')).view).toBe('list');
    expect(parseKnowledgeParams(new URLSearchParams('entry=&kind=skill&time=1y&sort=x'))).toEqual({
      entry: undefined, q: '', kind: undefined, time: undefined, sort: 'recent', view: 'graph',
    });
  });

  it('sinceOf maps a time chip to days back, Any to none', () => {
    expect(sinceOf('7d', NOW)).toBe('2026-12-05T00:00:00.000Z');
    expect(sinceOf('90d', NOW)).toBe('2026-09-13T00:00:00.000Z');
    expect(sinceOf(undefined, NOW)).toBeUndefined();
  });

  it('listOpts trims short searches and only sends sort=linked', () => {
    expect(listOpts({ kind: 'doc', q: ' a ', time: '30d', sort: 'recent' }, NOW)).toEqual({
      kind: 'doc', q: undefined, since: '2026-11-12T00:00:00.000Z', sort: undefined, limit: 100,
    });
    expect(listOpts({ kind: undefined, q: '', time: undefined, sort: 'recent', view: 'list' }, NOW).limit).toBeUndefined();
    expect(listOpts({ kind: undefined, q: ' plan ', time: undefined, sort: 'linked' }, NOW).sort).toBe('linked');
    expect(listOpts({ kind: undefined, q: ' plan ', time: undefined, sort: 'linked' }, NOW).q).toBe('plan');
  });

  it('quoteHref links channels and threads, not DMs or bad keys', () => {
    const ch = quoteHref('w', { conversationId: 'channel:c1', messageId: 'm1' });
    expect(ch).toContain('m1');
    expect(ch).toContain('c1');
    const th = quoteHref('w', { conversationId: 'thread:c1:t1', messageId: 'm2' });
    expect(th).toContain('t1');
    expect(th).toContain('m2');
    expect(quoteHref('w', { conversationId: 'dm:a:b', messageId: 'm' })).toBeNull();
    expect(quoteHref('w', { conversationId: 'thread:c1', messageId: 'm' })).toBeNull();
    expect(quoteHref('w', { conversationId: '', messageId: 'm' })).toBeNull();
  });

  it('dedupe and appendPage keep each id once', () => {
    expect(dedupe([entry('a'), entry('b'), entry('a')]).map((e) => e.id)).toEqual(['a', 'b']);
    expect(appendPage([entry('a'), entry('b')], [entry('b'), entry('c')]).map((e) => e.id)).toEqual(['a', 'b', 'c']);
  });

  it('knowledgeUrl sets and clears params, keeping the rest', () => {
    const url = knowledgeUrl('w', '?q=x&kind=doc', { kind: undefined, time: '7d' });
    expect(url).toMatch(/\?q=x&time=7d$/);
    expect(knowledgeUrl('w', '?q=x', { q: '' })).not.toContain('?');
  });
});
