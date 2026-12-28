import { describe, expect, it } from 'vitest';
import { compact } from '../src/hub/cloudTools.js';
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

  const page = (body: string) => (async () => ok(body, 'text/plain')) as unknown as typeof fetch;

  it('opens only the listed sites, on every hop; a subdomain or port is another site', async () => {
    const opened: string[] = [];
    const mock = (async (input: string | URL) => {
      opened.push(String(input));
      return new Response('', { status: 301, headers: { location: 'https://other.example.com/ads.txt' } });
    }) as unknown as typeof fetch;
    const sites = ['example.com'];
    for (const url of ['https://www.example.com/', 'https://example.com:8443/', 'https://example.com.evil.net/', 'https://example.com@evil.net/']) {
      expect((await fetchUrl(url, mock, { sites })).ok, url).toBe(false);
    }
    expect(opened).toEqual([]);
    const res = await fetchUrl('https://example.com/ads.txt', mock, { sites });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('other.example.com');
    expect(opened).toEqual(['https://example.com/ads.txt']);
  });

  it('the agent sees where a redirect ended, after compact', async () => {
    const mock = (async (input: string | URL) =>
      String(input).includes('www.') ? ok('x.com, 1, DIRECT', 'text/plain') : new Response('', { status: 301, headers: { location: 'https://www.example.com/ads.txt' } })) as unknown as typeof fetch;
    const { data } = compact(await fetchUrl('https://example.com/ads.txt', mock), 0, true) as { data: Record<string, unknown> };
    expect(data.address).toBe('https://www.example.com/ads.txt');
    expect(data.redirected).toBe('https://example.com/ads.txt redirects to https://www.example.com/ads.txt');
  });

  it('find reaches past what a whole page shows, and a cut page says so', async () => {
    const long = `${'filler.com, 1, RESELLER\n'.repeat(5000)}Exchange.com, 7782, DIRECT\n`;
    const whole = (await fetchUrl('https://example.com/ads.txt', page(long))) as { data: { cut?: string; text: string } };
    expect(whole.data.text).not.toContain('7782');
    expect(whole.data.cut).toMatch(/Use find/);
    const found = (await fetchUrl('https://example.com/ads.txt', page(long), { find: 'exchange.COM' })) as { data: { matches: unknown[] } };
    expect(found.data.matches).toEqual([{ line: 4991, text: `${'filler.com, 1, RESELLER\n'.repeat(10)}Exchange.com, 7782, DIRECT\n` }]);
    expect((await fetchUrl('https://example.com/ads.txt', page(long), { find: '4410' })).data).toMatchObject({ found: 0 });
  });

  it('find gives a piece of a minified file, and says when the file was not read to its end', async () => {
    const json = `{"sellers":[${'{"seller_id":"1"},'.repeat(100)}{"seller_id":"7782","seller_type":"INTERMEDIARY"}${',{"seller_id":"1"}'.repeat(100)}]}`;
    const { data } = (await fetchUrl('https://example.com/sellers.json', page(json), { find: '7782' })) as { data: { matches: { text: string }[] } };
    expect(data.matches).toHaveLength(1);
    expect(data.matches[0]!.text).toContain('INTERMEDIARY');
    expect(data.matches[0]!.text.length).toBeLessThan(600);
    const cut = (await fetchUrl('https://example.com/big', page('a'.repeat(5_200_000)), { find: '7782' })) as { data: { found: number; note?: string } };
    expect(cut.data).toMatchObject({ found: 0, note: expect.stringMatching(/first 5 MB/) });
    const deep = await fetchUrl('https://example.com/big', page(`${'a'.repeat(1_500_000)}7782`), { find: '7782' });
    expect(deep.data).toMatchObject({ found: 1 });
  });

  it('find shows the whole record of a pretty-printed file, and says when matches are left out', async () => {
    const seller = (id: number) => ({ seller_id: String(id), name: 'Some Media Company GmbH', domain: 'some-media-company.example', seller_type: id === 7782 ? 'INTERMEDIARY' : 'PUBLISHER' });
    const json = JSON.stringify({ sellers: Array.from({ length: 1000 }, (_, i) => seller(7000 + i)) }, null, 2);
    const one = (await fetchUrl('https://example.com/sellers.json', page(json), { find: '7782' })) as { data: { found: number; matches: { line: number; text: string }[] } };
    expect(one.data.found).toBe(1);
    expect(one.data.matches[0]!.text).toContain('"seller_type": "INTERMEDIARY"');
    expect(json.split('\n').slice(one.data.matches[0]!.line - 1).join('\n').startsWith(one.data.matches[0]!.text)).toBe(true);

    const many = await fetchUrl('https://example.com/sellers.json', page(json), { find: 'SELLER_ID' });
    expect(many.data).toMatchObject({ more: expect.stringMatching(/^Only the first \d+ matches/) });
    expect(JSON.stringify(many).length).toBeLessThan(24_000);
    expect((await fetchUrl('https://example.com/a', page('a.b axb'), { find: 'a.b' })).data).toMatchObject({ found: 1 });
  });

  it('truncates a body over the size cap', async () => {
    const big = 'a'.repeat(1_200_000);
    const res = (await fetchUrl('https://example.com/big', (async () => ok(big)) as unknown as typeof fetch)) as { ok: boolean; data?: { truncated?: boolean; text: string } };
    expect(res.ok).toBe(true);
    expect(res.data?.truncated).toBe(true);
    expect(res.data!.text.length).toBeLessThanOrEqual(1_000_000);
  });
});
