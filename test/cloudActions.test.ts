import { describe, expect, it } from 'vitest';
import { creditsText, modelCallDetail, runDetail, toolStepDetail } from '../src/hub/cloudAgent.js';

describe("a cloud agent's Actions lines", () => {
  it('shows a model call as tokens and the credits its owner pays', () => {
    // $0.012 of model cost is 0.024 dollars with the markup: 2.4 credits at $0.01 a credit.
    expect(modelCallDetail('gemini-3.8-flash', { promptTokenCount: 4100, candidatesTokenCount: 500, thoughtsTokenCount: 120 }, 12_000)).toBe(
      'gemini-3.8-flash · 4.1k in / 620 out · 2.40 credits',
    );
    expect(creditsText(1)).toBe('<0.01 credits');
    expect(creditsText(0)).toBe('0.00 credits');
  });

  it('gives fetch_url only its host, never the path or query', () => {
    expect(toolStepDetail('fetch_url', { url: 'https://example.com/a?token=secret' }, [])).toBe('Fetching example.com');
    expect(toolStepDetail('fetch_url', { url: 'not a url' }, [])).toBe('Fetching a page');
    expect(toolStepDetail('web_search', { query: 'x' }, [])).toMatch(/^\S/);
  });

  it("ends a run with its model calls, total and why it failed", () => {
    expect(runDetail(1, 5_000)).toBe('1 model call · 1.00 credits');
    expect(runDetail(3, 5_000, 'step cap')).toBe('3 model calls · 1.00 credits · step cap');
  });
});
