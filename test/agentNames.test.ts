import { describe, expect, it } from 'vitest';
import { nextFreeName as webNextFreeName } from '../web/lib/agentNames.js';
import type * as W from '../web/lib/hub-types.js';
import type { CanvasNote } from '../src/hub/canvasNotes.js';
import type { AgentTrigger } from '../src/hub/triggers.js';
import { nextFreeName } from '../src/registry/fields.js';
import type * as H from '../src/registry/types.js';
import type { TelegramLinkCodeView } from '../src/telegram/store.js';

const cases: [string, string[], number?][] = [
  ['Bot', []],
  ['Bot', ['bot']],
  ['Bot', ['Bot', 'Bot 2']],
  ['Bot 2', ['Bot', 'Bot 2']],
  ['x'.repeat(64), ['x'.repeat(64)]],
  ['Ab 9', ['ab 9', 'AB 10'], 5],
];

describe('nextFreeName', () => {
  it('numbers past taken names, ignoring case', () => {
    expect(nextFreeName('Bot', [])).toBe('Bot');
    expect(nextFreeName('Bot', ['bot'])).toBe('Bot 2');
    expect(nextFreeName('Bot', ['Bot', 'Bot 2'])).toBe('Bot 3');
    expect(nextFreeName('Bot 2', ['Bot', 'Bot 2'])).toBe('Bot 3');
    expect(nextFreeName('x'.repeat(64), ['x'.repeat(64)])).toBe(`${'x'.repeat(62)} 2`);
  });

  it("web's copy answers the same as the hub's", () => {
    for (const [name, taken, max] of cases) expect(webNextFreeName(name, taken, max)).toBe(nextFreeName(name, taken, max));
  });
});

// web/lib/hub-types.ts copies these hub shapes (web can't import hub code): a drift fails typecheck here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
it("web's copies of hub types stay in step", () => {
  const inStep: [
    Same<W.SkillScope, H.SkillScope>,
    Same<W.SkillType, H.SkillType>,
    Same<W.SkillAttachmentSource, H.SkillAttachmentSource>,
    Same<W.AgentStatus, H.AgentStatus>,
    Same<W.CanvasBox, H.CanvasBox>,
    // The web view leaves out the hub's ids (agentId, ownerId, composioId, …): the fields it keeps must match.
    Same<W.AgentTrigger, Pick<AgentTrigger, keyof W.AgentTrigger>>,
    Same<W.CanvasNote, CanvasNote>,
    Same<W.TelegramLinkCodeView, TelegramLinkCodeView>,
  ] = [true, true, true, true, true, true, true, true];
  expect(inStep.every(Boolean)).toBe(true);
});
