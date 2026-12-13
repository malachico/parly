import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { VIEW_AS_HEADER } from '../src/lib/viewAs.js';
import { freePort, httpCaller, newAgentOverHttp, testConfig, testDb } from './helpers.js';

// The web server action runs against a real hub; only Next's request scope is faked.
const h = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock('../web/node_modules/next/headers.js', () => ({
  cookies: async () => ({
    get: (n: string) => (h.jar.has(n) ? { name: n, value: h.jar.get(n) } : undefined),
    set: (n: string, v: string) => (v ? h.jar.set(n, v) : h.jar.delete(n)),
    delete: (n: string) => h.jar.delete(n),
  }),
  headers: async () => new Headers({ host: 'localhost' }),
}));
vi.mock('../web/node_modules/next/navigation.js', () => ({ redirect: () => undefined }));
vi.mock('../web/node_modules/next/cache.js', () => ({ revalidatePath: () => undefined }));

let server: Server | undefined;
afterAll(async () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  await new Promise((r) => server?.close(r));
});

it('logging out mid view-as revokes the admin session on the hub, so the old bearer + marker stop working', async () => {
  process.env.SUPER_ADMIN_EMAILS = 'root@admin.test';
  const port = await freePort();
  const hubUrl = `http://127.0.0.1:${port}`;
  process.env.HUB_URL = hubUrl;
  const { app } = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl, credentialsKey: randomBytes(32) }) });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
  });
  const call = httpCaller(() => hubUrl);
  const admin = (await call(undefined, 'POST', '/auth/google', { idToken: 'dev:root@admin.test' })).json.token as string;
  const target = await newAgentOverHttp(hubUrl, { name: 'target-bot', public: true });
  const marker = (await call(admin, 'POST', '/admin/view-as', { targetId: target.owner.id })).json.marker as string;
  expect((await call(admin, 'GET', '/me', undefined, { [VIEW_AS_HEADER]: marker })).status).toBe(200);

  const { TOKEN_COOKIE } = await import('../web/lib/auth-cookie.js');
  const { VIEW_AS_COOKIE } = await import('../web/lib/viewAs.js');
  h.jar.set(TOKEN_COOKIE, admin);
  h.jar.set(VIEW_AS_COOKIE, JSON.stringify({ marker, exp: Date.now() + 60_000, targetId: target.owner.id, name: 't' }));
  const { logout } = await import('../web/lib/actions/auth.js');
  await logout();

  expect(h.jar.has(TOKEN_COOKIE) || h.jar.has(VIEW_AS_COOKIE)).toBe(false);
  expect((await call(admin, 'GET', '/me', undefined, { [VIEW_AS_HEADER]: marker })).status).toBe(401);
  expect((await call(admin, 'GET', '/me')).status).toBe(401);
});
