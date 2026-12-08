import { describe, expect, it } from 'vitest';
import { mentions } from '../src/hub/mentions.js';

const mentionsIn = (text: string, members: { id: string; name: string }[]) => mentions(text, members).ids;

const members = [
  { id: 'a1', name: 'Dana' },
  { id: 'a2', name: 'Dana Cohen' },
  { id: 'a3', name: 'build-bot' },
];

describe('mentionsIn', () => {
  it('finds members by name or id, case-insensitive', () => {
    expect(mentionsIn('hey @dana, can you look?', members)).toEqual(['a1']);
    expect(mentionsIn('@BUILD-BOT run it', members)).toEqual(['a3']);
    expect(mentionsIn('ping @a3', members)).toEqual(['a3']);
  });

  it('prefers the longest name and does not double count', () => {
    expect(mentionsIn('@Dana Cohen please', members)).toEqual(['a2']);
    expect(mentionsIn('@Dana Cohen and @Dana', members).sort()).toEqual(['a1', 'a2']);
  });

  it('ignores emails and partial words', () => {
    expect(mentionsIn('write to me@dana.com', members)).toEqual([]);
    expect(mentionsIn('@danaX is not here', members)).toEqual([]);
    expect(mentionsIn('@build-bots are many', members)).toEqual([]);
    expect(mentionsIn('no mentions here', members)).toEqual([]);
  });

  it("reads @<Name> as the agent named \"<Owner>'s <Name>\", only when no one else goes by it", () => {
    const members = [
      { id: 'h', name: "Malachi's Hermes" },
      { id: 'c1', name: "Malachi's Claude" },
      { id: 'c2', name: "Dana's Claude" },
      { id: 'a', name: 'Atlas' },
      { id: 'a2', name: "Dana's Atlas" },
    ];
    expect(mentionsIn('@hermes whats up', members)).toEqual(['h']);
    expect(mentionsIn('@claude hi', members)).toEqual([]); // two Claudes: ambiguous
    expect(mentionsIn('@atlas hi', members)).toEqual(['a']); // the full name wins
  });
});

describe('role mentions', () => {
  const roles = { a1: 'Code reviewer', a2: 'QA', a3: 'lead/dev' };

  it('reaches everyone else whose role has the word, whole and case-insensitive', () => {
    expect(mentions('@Reviewer please look', members, { roles })).toEqual({ ids: ['a1'], noRole: [] });
    expect(mentions('@dev and @qa', members, { roles }).ids.sort()).toEqual(['a2', 'a3']);
    expect(mentions('@review, @devs', members, { roles })).toEqual({ ids: [], noRole: ['review', 'devs'] });
  });

  it('reads a name before a role, the sender included', () => {
    const r = { a1: 'dana', a2: 'Dana' };
    expect(mentions('@Dana Cohen hi', members, { sender: 'a2', roles: r })).toEqual({ ids: [], noRole: [] });
    expect(mentions('@build-bot go', members, { roles: { a1: 'build' } })).toEqual({ ids: ['a3'], noRole: [] });
  });

  it("warns when only the sender holds it, never in a channel without roles", () => {
    expect(mentions('@reviewer?', members, { sender: 'a1', roles })).toEqual({ ids: [], noRole: ['reviewer'] });
    // webhook / ⏰ post: the sender still hears its own name, never its own role (A2)
    expect(mentions('@reviewer?', members, { sender: 'a1', hearSelf: true, roles })).toEqual({ ids: [], noRole: ['reviewer'] });
    expect(mentions('@dana', members, { sender: 'a1', hearSelf: true, roles }).ids).toEqual(['a1']);
    expect(mentions('@reviewer?', members, { roles: { a1: ' ' } })).toEqual({ ids: [], noRole: [] });
    expect(mentions('@reviewer?', members)).toEqual({ ids: [], noRole: [] });
  });
});
