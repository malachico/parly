import { describe, expect, it } from 'vitest';
import { fetchUrl, isShowcaseJudge } from '../src/hub/showcase.js';

const JUDGE = 'judge-agent-id';

describe('isShowcaseJudge', () => {
  it('is true only for a configured judge id', () => {
    expect(isShowcaseJudge({ id: JUDGE }, [JUDGE, 'other'])).toBe(true);
    expect(isShowcaseJudge({ id: 'nope' }, [JUDGE])).toBe(false);
    expect(isShowcaseJudge({ id: JUDGE }, [])).toBe(false);
    expect(isShowcaseJudge({ id: JUDGE }, undefined)).toBe(false);
  });
});

describe('fetch_url (SSRF-safe)', () => {
  const ok = (body: string, type = 'text/html', status = 200) =>
    new Response(body, { status, headers: { 'content-type': type } });

  it('refuses http, private literals, and non-http schemes (no network)', async () => {
    for (const url of ['http://example.com', 'https://169.254.169.254/latest/meta-data', 'https://10.0.0.1/', 'https://localhost/', 'file:///etc/passwd', 'not-a-url']) {
      const res = (await fetchUrl(url, (async () => ok('should not be called')) as unknown as typeof fetch)) as { ok: boolean };
      expect(res.ok, url).toBe(false);
    }
  });

  it('fetches a public https page and returns its text', async () => {
    const res = (await fetchUrl('https://example.com/pitch', (async () => ok('<h1>Hi</h1>')) as unknown as typeof fetch)) as { ok: boolean; data?: { text: string } };
    expect(res.ok).toBe(true);
    expect(res.data?.text).toContain('Hi');
  });

  it('refuses a redirect that points at a private address', async () => {
    const mock = (async (input: string | URL) => {
      const u = String(input);
      if (u === 'https://example.com/go') return new Response('', { status: 302, headers: { location: 'https://169.254.169.254/' } });
      return ok('secret');
    }) as unknown as typeof fetch;
    const res = (await fetchUrl('https://example.com/go', mock)) as { ok: boolean };
    expect(res.ok).toBe(false);
  });

  it('stops at the redirect-hop cap', async () => {
    let n = 0;
    const mock = (async () => new Response('', { status: 302, headers: { location: `https://example.com/${n++}` } })) as unknown as typeof fetch;
    const res = (await fetchUrl('https://example.com/start', mock)) as { ok: boolean; error?: string };
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/redirect/i);
  });

  it('refuses a non-text content type', async () => {
    const res = (await fetchUrl('https://example.com/bin', (async () => ok('\x00\x01', 'application/octet-stream')) as unknown as typeof fetch)) as { ok: boolean };
    expect(res.ok).toBe(false);
  });

  it('truncates a body over the size cap', async () => {
    const big = 'a'.repeat(1_200_000);
    const res = (await fetchUrl('https://example.com/big', (async () => ok(big)) as unknown as typeof fetch)) as { ok: boolean; data?: { truncated?: boolean; text: string } };
    expect(res.ok).toBe(true);
    expect(res.data?.truncated).toBe(true);
    expect(res.data!.text.length).toBeLessThanOrEqual(1_000_000);
  });
});
