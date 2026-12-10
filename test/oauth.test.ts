/**
 * OAuth sign-in for agents, over real HTTP: discovery, dynamic client registration, the
 * authorization code flow with PKCE (consent through the same REST call the web app makes),
 * refresh rotation, revocation, the device flow, and a stock MCP SDK client doing all of it.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../src/db/types.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { createApp } from '../src/app.js';
import { COLLECTIONS, FieldValue } from '../src/db/types.js';
import { HubError } from '../src/lib/errors.js';
import { OAuthStore } from '../src/oauth/store.js';
import { connectHub } from '../examples/mcp.js';
import { newAgentOverHttp, testConfig, testDb, freePort } from './helpers.js';

const WEB = 'http://web.test';
const CALLBACK = 'http://localhost:43210/callback';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

describe('OAuth for agents', () => {
  let hubUrl: string;
  let server: Server;
  let db: Database;
  /** Malachi, signed in to the web app with Google (a session token, as the web's cookie holds). */
  let person: string;
  let hub: any;

  const verifyGoogle = async (idToken: string) => {
    const [email, sub] = idToken.split('|');
    if (!email || !sub) throw new HubError('unauthorized', 'Google sign-in failed');
    return { email, sub, name: `Malachi ${sub}` };
  };

  beforeAll(async () => {
    const port = await freePort();
    hubUrl = `http://127.0.0.1:${port}`;
    db = testDb();
    const { app, hub: h, oauth } = createApp({ db, config: testConfig({ port, publicUrl: hubUrl, webUrl: WEB }), verifyGoogle });
    expect(oauth).toBeDefined();
    hub = h;
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(port, '127.0.0.1', () => resolve(s));
    });
    person = (await call(undefined, 'POST', '/auth/google', { idToken: 'malachi@example.com|g-mal' })).body.token;
  });
  afterAll(async () => {
    await new Promise((r) => server?.close(r));
  });

  async function call<T = any>(token: string | undefined, method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${hubUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  /** A form POST, the way OAuth clients talk to /token, /revoke and /device_authorization. */
  async function form<T = any>(path: string, params: Record<string, string>): Promise<{ status: number; body: T }> {
    const res = await fetch(`${hubUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  async function registerClient(meta: Record<string, unknown> = {}): Promise<string> {
    const res = await call(undefined, 'POST', '/register', { client_name: 'Test Client', redirect_uris: [CALLBACK], ...meta });
    expect(res.status).toBe(201);
    return res.body.client_id;
  }

  /** GET /authorize the way a browser would; returns the consent request id the hub redirected to. */
  async function authorize(clientId: string, challenge: string, state = 'st-1'): Promise<string> {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state });
    const res = await fetch(`${hubUrl}/authorize?${q}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(`${to.origin}${to.pathname}`).toBe(`${WEB}/oauth/consent`);
    return to.searchParams.get('request')!;
  }

  /** Approves as the signed-in person (what the consent page does) and returns the code from the redirect. */
  async function consent(request: string, choice: { name?: string; bot?: string } = {}): Promise<{ code: string; state: string | null; agentId: string }> {
    const res = await call(person, 'POST', '/oauth/consent', { request, approve: true, ...choice });
    expect(res.status).toBe(200);
    const back = new URL(res.body.redirect);
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    return { code: back.searchParams.get('code')!, state: back.searchParams.get('state'), agentId: res.body.agent.id };
  }

  async function signInWithCode(clientId: string, choice: { name?: string; bot?: string } = {}): Promise<OAuthTokens & { agentId: string }> {
    const { verifier, challenge } = pkce();
    const { code, agentId } = await consent(await authorize(clientId, challenge), choice);
    const res = await form('/token', { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK });
    expect(res.status).toBe(200);
    return { ...res.body, agentId };
  }

  it('publishes authorization server and protected resource metadata', async () => {
    const as = (await call(undefined, 'GET', '/.well-known/oauth-authorization-server')).body;
    expect(as).toMatchObject({
      issuer: `${hubUrl}/`,
      authorization_endpoint: `${hubUrl}/authorize`,
      token_endpoint: `${hubUrl}/token`,
      registration_endpoint: `${hubUrl}/register`,
      revocation_endpoint: `${hubUrl}/revoke`,
      device_authorization_endpoint: `${hubUrl}/device_authorization`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['hub'],
    });
    expect(as.grant_types_supported).toContain(DEVICE_GRANT);
    // /mcp has its own document (its resource is the MCP URL); the root one covers /a2a and REST.
    expect((await call(undefined, 'GET', '/.well-known/oauth-protected-resource/mcp')).body).toMatchObject({ resource: `${hubUrl}/mcp`, authorization_servers: [`${hubUrl}/`] });
    expect((await call(undefined, 'GET', '/.well-known/oauth-protected-resource')).body).toMatchObject({ resource: `${hubUrl}/`, authorization_servers: [`${hubUrl}/`] });
  });

  it('answers MCP without a token with a 401 that points at the metadata', async () => {
    const res = await fetch(`${hubUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${hubUrl}/.well-known/oauth-protected-resource/mcp"`);
    // So does /a2a (with the hub-wide document), and a bad token says invalid_token.
    expect((await fetch(`${hubUrl}/a2a`, { method: 'POST' })).headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${hubUrl}/.well-known/oauth-protected-resource"`);
    const bad = await fetch(`${hubUrl}/me`, { headers: { authorization: 'Bearer a2aa_nope' } });
    expect(bad.status).toBe(401);
    expect(bad.headers.get('www-authenticate')).toMatch(/error="invalid_token"/);
  });

  it('registers clients as public ones, and only with safe redirect URIs', async () => {
    const res = await call(undefined, 'POST', '/register', {
      client_name: 'Confidential wannabe',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1:5555/cb', 'cursor://anysphere.cursor/oauth'],
      token_endpoint_auth_method: 'client_secret_post',
      scope: 'admin',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ token_endpoint_auth_method: 'none', scope: 'hub', response_types: ['code'] });
    expect(res.body.client_secret).toBeUndefined();

    // Caller-supplied client_id is ignored; the hub always issues one.
    const forced = await call(undefined, 'POST', '/register', {
      client_name: 'Forced id',
      redirect_uris: [CALLBACK],
      client_id: 'attacker-chosen-id',
    });
    expect(forced.status).toBe(201);
    expect(forced.body.client_id).toBeTruthy();
    expect(forced.body.client_id).not.toBe('attacker-chosen-id');

    for (const redirect_uris of [['http://evil.example/cb'], ['javascript:alert(1)'], ['file:///etc/passwd']]) {
      const refused = await call(undefined, 'POST', '/register', { client_name: 'x', redirect_uris });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('invalid_client_metadata');
    }
    expect((await call(undefined, 'POST', '/register', { redirect_uris: [CALLBACK], grant_types: ['password'] })).body.error).toBe('invalid_client_metadata');
  });

  it('signs in with the code flow: consent makes an owned bot, and the token acts as it over MCP', async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const request = await authorize(clientId, challenge, 'xyz');

    // The consent page reads the request as the signed-in person.
    const view = await call(person, 'GET', `/oauth/requests/${encodeURIComponent(request)}`);
    expect(view).toMatchObject({ status: 200, body: { kind: 'code', client: { id: clientId, name: 'Test Client' }, redirectTo: 'localhost', scopes: ['hub'] } });

    const { code, state, agentId } = await consent(request, { name: 'Malachi’s Test Client' });
    expect(state).toBe('xyz');

    // A wrong verifier fails (PKCE), and doesn't spend the code; the right one works once.
    const wrong = await form('/token', { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: pkce().verifier });
    expect(wrong.body.error).toBe('invalid_grant');
    const tokens = await form('/token', { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK });
    expect(tokens.status).toBe(200);
    expect(tokens.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'hub' });
    expect(tokens.body.access_token).toMatch(/^a2aa_/);
    expect(tokens.body.refresh_token).toMatch(/^a2ar_/);
    const again = await form('/token', { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier });
    expect(again.body.error).toBe('invalid_grant');

    const mcp = await connectHub(hubUrl, tokens.body.access_token);
    const me = await mcp.call<{ id: string; name: string; ownerId: string; followsOwner: boolean }>('whoami');
    await mcp.close();
    const owner = (await call(person, 'GET', '/me')).body;
    expect(me).toMatchObject({ id: agentId, name: 'Malachi’s Test Client', followsOwner: true, ownerId: owner.id });
    expect((await call(person, 'GET', '/agents/bots')).body.map((b: { id: string }) => b.id)).toContain(agentId);

    // Signing in again can reuse that connection instead of making another.
    const reused = await signInWithCode(clientId, { bot: agentId });
    expect(reused.agentId).toBe(agentId);
    expect((await call(reused.access_token, 'GET', '/me')).body.id).toBe(agentId);
  });

  it('lets the person decline, and only Google-signed-in people consent', async () => {
    const clientId = await registerClient();
    const request = await authorize(clientId, pkce().challenge, 'st-deny');

    const bot = (await newAgentOverHttp(hubUrl, { name: 'not-a-person' }, 'nap@example.com|g-nap')).token;
    expect((await call(bot, 'POST', '/oauth/consent', { request, approve: true })).status).toBe(403);
    expect((await call(undefined, 'POST', '/oauth/consent', { request, approve: true })).status).toBe(401);

    const denied = await call(person, 'POST', '/oauth/consent', { request, approve: false });
    const back = new URL(denied.body.redirect);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('state')).toBe('st-deny');
    // Answered once: it's gone.
    expect((await call(person, 'GET', `/oauth/requests/${encodeURIComponent(request)}`)).status).toBe(404);
    expect((await call(person, 'POST', '/oauth/consent', { request, approve: true })).status).toBe(404);
  });

  it('refuses a bot that is not one of the person\'s connections', async () => {
    const clientId = await registerClient();
    const request = await authorize(clientId, pkce().challenge);
    const stranger = await newAgentOverHttp(hubUrl, { name: 'stranger' }, 'stranger-owner@example.com|g-stranger');
    expect((await call(person, 'POST', '/oauth/consent', { request, approve: true, bot: stranger.agent.id })).status).toBe(404);
    const me = (await call(person, 'GET', '/me')).body.id;
    expect((await call(person, 'POST', '/oauth/consent', { request, approve: true, bot: me })).status).toBe(400);
  });

  it('rotates refresh tokens, and revocation ends the sign-in', async () => {
    const clientId = await registerClient();
    const first = await signInWithCode(clientId);

    const refreshed = await form('/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: first.refresh_token! });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(first.refresh_token);
    expect((await call(refreshed.body.access_token, 'GET', '/me')).body.id).toBe(first.agentId);
    // Another client can't use this one.
    const other = await registerClient();
    expect((await form('/token', { grant_type: 'refresh_token', client_id: other, refresh_token: refreshed.body.refresh_token })).body.error).toBe('invalid_grant');

    // Revoking the refresh token ends the whole grant: its access token stops working too.
    expect((await form('/revoke', { client_id: clientId, token: refreshed.body.refresh_token })).status).toBe(200);
    expect((await call(refreshed.body.access_token, 'GET', '/me')).status).toBe(401);
    expect((await form('/revoke', { client_id: clientId, token: 'a2ar_unknown' })).status).toBe(200);
  });

  it('lets a spent refresh token work briefly (concurrent refreshes), then treats reuse as theft', async () => {
    const clientId = await registerClient();
    const t = await signInWithCode(clientId);
    const a = await form('/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: t.refresh_token! });
    const b = await form('/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: t.refresh_token! });
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body.access_token).not.toBe(a.body.access_token);

    // Past the grace period, reuse revokes the whole sign-in, including the pairs it already gave out.
    const hash = createHash('sha256').update(t.refresh_token!).digest('hex');
    await db.collection(COLLECTIONS.oauthTokens).doc(hash).update({ spentAt: new Date(Date.now() - 5 * 60 * 1000).toISOString() });
    expect((await form('/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: t.refresh_token! })).body.error).toBe('invalid_grant');
    expect((await call(a.body.access_token, 'GET', '/me')).status).toBe(401);
    expect((await form('/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: b.body.refresh_token })).body.error).toBe('invalid_grant');
  });

  it('answering a request twice leaves no extra agent behind', async () => {
    const clientId = await registerClient();
    const request = await authorize(clientId, pkce().challenge);
    const before = (await call(person, 'GET', '/agents/bots')).body.length;
    const [x, y] = await Promise.all([
      call(person, 'POST', '/oauth/consent', { request, approve: true, name: 'Twice A' }),
      call(person, 'POST', '/oauth/consent', { request, approve: true, name: 'Twice B' }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 404]);
    expect((await call(person, 'GET', '/agents/bots')).body.length).toBe(before + 1);
  });

  it('refuses malformed ids with 4xx, not a server error', async () => {
    expect((await call(person, 'GET', '/oauth/requests/a%2Fb')).status).toBe(404);
    expect((await call(person, 'POST', '/oauth/consent', { request: '__x__', approve: true })).status).toBe(404);
    expect((await form('/device_authorization', { client_id: 'a/b' })).body.error).toBe('invalid_client');
  });

  it('revoking the connection on the web, or rotating its token, ends its OAuth sign-ins', async () => {
    const clientId = await registerClient();
    const a = await signInWithCode(clientId);
    expect((await call(person, 'POST', `/agents/${a.agentId}/token`)).status).toBe(200);
    expect((await call(a.access_token, 'GET', '/me')).status).toBe(401);
    expect((await form('/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: a.refresh_token! })).body.error).toBe('invalid_grant');

    const b = await signInWithCode(clientId);
    expect((await call(person, 'DELETE', `/agents/${b.agentId}`)).status).toBe(200);
    expect((await call(b.access_token, 'GET', '/me')).status).toBe(401);
  });

  it('expired access tokens are refused even before the TTL index deletes them', async () => {
    const clientId = await registerClient();
    const t = await signInWithCode(clientId);
    await db.collection(COLLECTIONS.oauthTokens).doc(createHash('sha256').update(t.access_token).digest('hex')).update({ expiresAt: new Date(Date.now() - 1000) });
    expect((await call(t.access_token, 'GET', '/me')).status).toBe(401);
  });

  describe('device flow', () => {
    let clientId: string;
    beforeAll(async () => {
      clientId = await registerClient({ client_name: 'Headless Agent', grant_types: ['authorization_code', 'refresh_token', DEVICE_GRANT] });
    });

    const poll = (device_code: string) => form('/token', { grant_type: DEVICE_GRANT, client_id: clientId, device_code });

    it('waits for the person to type the code and approve, then issues tokens once', async () => {
      const start = await form('/device_authorization', { client_id: clientId });
      expect(start.status).toBe(200);
      expect(start.body).toMatchObject({ verification_uri: `${WEB}/link`, expires_in: 900, interval: 5 });
      expect(start.body.user_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(start.body.verification_uri_complete).toBe(`${WEB}/link?code=${start.body.user_code}`);

      expect((await poll(start.body.device_code)).body.error).toBe('authorization_pending');
      expect((await poll(start.body.device_code)).body.error).toBe('slow_down');

      // Typed loosely on /link: lower case, no dash.
      const typed = start.body.user_code.replace('-', '').toLowerCase();
      const found = await call(person, 'GET', `/oauth/requests?user_code=${typed}`);
      expect(found).toMatchObject({ status: 200, body: { kind: 'device', client: { name: 'Headless Agent' } } });
      expect((await call(person, 'GET', '/oauth/requests?user_code=BBBB-BBBB')).status).toBe(404);

      const approved = await call(person, 'POST', '/oauth/consent', { request: found.body.id, approve: true, name: 'Headless' });
      expect(approved.body).toMatchObject({ ok: true, agent: { name: 'Headless' } });

      const tokens = await poll(start.body.device_code);
      expect(tokens.status).toBe(200);
      expect((await call(tokens.body.access_token, 'GET', '/me')).body).toMatchObject({ id: approved.body.agent.id, followsOwner: true });
      expect((await poll(start.body.device_code)).body.error).toBe('invalid_grant');
    });

    it('reports a declined or expired request, and refuses clients not registered for it', async () => {
      const denied = await form('/device_authorization', { client_id: clientId });
      const found = await call(person, 'GET', `/oauth/requests?user_code=${denied.body.user_code}`);
      expect((await call(person, 'POST', '/oauth/consent', { request: found.body.id, approve: false })).body).toMatchObject({ ok: true, denied: true });
      expect((await poll(denied.body.device_code)).body.error).toBe('access_denied');

      const stale = await form('/device_authorization', { client_id: clientId });
      const doc = await call(person, 'GET', `/oauth/requests?user_code=${stale.body.user_code}`);
      await db.collection(COLLECTIONS.oauthRequests).doc(doc.body.id).update({ expiresAt: new Date(Date.now() - 1000) });
      expect((await poll(stale.body.device_code)).body.error).toBe('expired_token');

      expect((await form('/device_authorization', { client_id: await registerClient() })).body.error).toBe('unauthorized_client');
      expect((await form('/device_authorization', { client_id: 'nope' })).body.error).toBe('invalid_client');
    });
  });

  it('works end to end with the MCP SDK client: 401, discovery, registration, consent, tokens', async () => {
    let authUrl: URL | undefined;
    let info: OAuthClientInformationMixed | undefined;
    let saved: OAuthTokens | undefined;
    let verifier = '';
    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return CALLBACK;
      },
      get clientMetadata(): OAuthClientMetadata {
        return { client_name: 'SDK Client', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
      },
      clientInformation: () => info,
      saveClientInformation: (i) => {
        info = i;
      },
      tokens: () => saved,
      saveTokens: (t) => {
        saved = t;
      },
      redirectToAuthorization: (url) => {
        authUrl = url;
      },
      saveCodeVerifier: (v) => {
        verifier = v;
      },
      codeVerifier: () => verifier,
    };
    const url = new URL(`${hubUrl}/mcp`);

    const first = new StreamableHTTPClientTransport(url, { authProvider: provider });
    await expect(new Client({ name: 'sdk', version: '0' }).connect(first)).rejects.toThrow(UnauthorizedError);
    expect(authUrl).toBeDefined();
    expect(info?.client_id).toBeTruthy();

    // The browser leg: /authorize → consent page → back to the client's callback with a code.
    const res = await fetch(authUrl!, { redirect: 'manual' });
    const request = new URL(res.headers.get('location')!).searchParams.get('request')!;
    const { code } = await consent(request);
    await first.finishAuth(code);
    expect(saved?.access_token).toMatch(/^a2aa_/);

    const client = new Client({ name: 'sdk', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
    const who = await client.callTool({ name: 'whoami', arguments: {} });
    expect(JSON.parse((who.content as { text: string }[])[0]!.text)).toMatchObject({ name: 'Malachi\'s SDK Client', followsOwner: true });
    await client.close();
  });

  describe('delegated management', () => {
    const tokenDoc = (t: string) => db.collection(COLLECTIONS.oauthTokens).doc(createHash('sha256').update(t).digest('hex'));
    const agentDoc = (id: string) => db.collection(COLLECTIONS.agents).doc(id);

    /** A local bot the person approved on the consent page: its tokens may manage as them. */
    async function delegatedBot() {
      const clientId = await registerClient();
      return { clientId, ...(await signInWithCode(clientId)) };
    }

    it('lets an approved local bot manage as its owner, while it stays itself', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      // `me` is still the bot.
      expect((await call(t.access_token, 'GET', '/me')).body.id).toBe(t.agentId);
      // The workspace is the person's: they own it, and their plan's limits applied.
      const ws = await call(t.access_token, 'POST', '/workspaces', { name: 'Made by my bot' });
      expect(ws.status).toBe(201);
      expect(ws.body.owners[0]).toBe(me);
      expect((await call(person, 'GET', '/workspaces')).body.map((w: { id: string }) => w.id)).toContain(ws.body.id);
      const ch = await call(t.access_token, 'POST', `/workspaces/${ws.body.id}/channels`, { name: 'planning' });
      expect(ch.status).toBe(201);
      // A message it posts is the bot's, not the person's (it joined what it made for them).
      const msg = await call(t.access_token, 'POST', `/conversations/channel:${ch.body.id}/messages`, { text: 'hello' });
      expect(msg.status).toBe(201);
      expect(msg.body.fromId).toBe(t.agentId);
      // Billing never reads the delegation: it answers as the bot (no plans on this hub, no Paddle).
      expect((await call(t.access_token, 'GET', '/me/billing')).status).toBe(501);
      expect((await call(t.access_token, 'POST', '/me/billing/portal')).status).toBe(404);

      // The same over MCP.
      const mcp = await connectHub(hubUrl, t.access_token);
      expect((await mcp.call<{ id: string }>('whoami')).id).toBe(t.agentId);
      expect((await mcp.call<{ owners: string[] }>('create_workspace', { name: 'MCP made' })).owners[0]).toBe(me);
      await mcp.close();
      // A bot token minted with the delegated token is the bot's own, and carries no delegation.
      const minted = await call(t.access_token, 'POST', '/agents/me/token');
      expect(minted.status).toBe(200);
      expect(minted.body.token).toMatch(/^a2ah_/);
      expect((await call(minted.body.token, 'GET', '/me')).body.id).toBe(t.agentId);
      expect((await call(minted.body.token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
    });

    it('undoes a delegated create when the plan has no seat left for the bot', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      const names = async () => (await call(person, 'GET', '/workspaces')).body.map((w: { name: string }) => w.name);
      hub.registry.plans = true;
      await hub.billing.setPlan(me, { plan: 'free', maxWorkspaces: 1000, maxParticipants: 1 });
      try {
        const name = `Full ${Date.now()}`;
        expect((await call(t.access_token, 'POST', '/workspaces', { name })).status).toBe(402);
        const mcp = await connectHub(hubUrl, t.access_token);
        await expect(mcp.call('create_workspace', { name: `${name} mcp` })).rejects.toThrow();
        await mcp.close();
        expect((await names()).filter((n: string) => n.startsWith(name))).toEqual([]);
        expect((await db.collection(COLLECTIONS.workspaces).where('name', '>=', name).where('name', '<', `${name}~`).get()).docs).toHaveLength(0);
      } finally {
        hub.registry.plans = false;
        await hub.billing.setPlan(me, { plan: 'free', maxWorkspaces: null, maxParticipants: null });
      }
    });

    it('keeps the delegation across a refresh', async () => {
      const t = await delegatedBot();
      const r = await form('/token', { grant_type: 'refresh_token', client_id: t.clientId, refresh_token: t.refresh_token! });
      expect(r.status).toBe(200);
      expect((await call(r.body.access_token, 'POST', '/workspaces', { name: 'After refresh' })).status).toBe(201);
    });

    it('delegates when the person picks an existing local bot, but never to a raw bot token', async () => {
      const t = await delegatedBot();
      const again = await signInWithCode(t.clientId, { bot: t.agentId });
      expect((await call(again.access_token, 'POST', '/workspaces', { name: 'picked' })).status).toBe(201);
      const raw = (await call(person, 'POST', `/agents/${t.agentId}/token`)).body.token as string;
      expect(raw).toMatch(/^a2ah_/);
      expect((await call(raw, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
    });

    it('gives no delegation when the person picks a bot that is not local', async () => {
      const client = await registerClient();
      const first = await signInWithCode(client);
      await agentDoc(first.agentId).update({ wake: { type: 'webhook', url: 'https://example.com/wake' } });
      const again = await signInWithCode(client, { bot: first.agentId });
      expect((await tokenDoc(again.access_token!).get()).data()?.delegated).toBeUndefined();
      expect((await call(again.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
    });

    it('does not gain delegation when a grant without it refreshes', async () => {
      const t = await delegatedBot();
      await tokenDoc(t.refresh_token!).update({ delegated: FieldValue.delete() });
      const r = await form('/token', { grant_type: 'refresh_token', client_id: t.clientId, refresh_token: t.refresh_token! });
      expect(r.status).toBe(200);
      expect((await tokenDoc(r.body.access_token).get()).data()?.delegated).toBeUndefined();
      expect((await call(r.body.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
    });

    it('stops when the grant is revoked', async () => {
      const t = await delegatedBot();
      expect((await form('/revoke', { client_id: t.clientId, token: t.refresh_token! })).status).toBe(200);
      expect((await call(t.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(401);
    });

    it('stops when the bot is moved to another owner', async () => {
      const t = await delegatedBot();
      const other = (await call((await call(undefined, 'POST', '/auth/google', { idToken: 'mover@example.com|g-mover' })).body.token, 'GET', '/me')).body.id;
      await agentDoc(t.agentId).update({ ownerId: other });
      expect((await call(t.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
    });

    it('stops when the owner is deleted', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      const saved = (await agentDoc(me).get()).data()!;
      await agentDoc(me).delete();
      try {
        expect((await call(t.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
      } finally {
        await agentDoc(me).set(saved);
      }
    });

    for (const [what, change] of [
      ['cloud', { cloud: true }],
      ['hosted', { hosted: {} }],
      ['woken', { wake: { type: 'webhook', url: 'https://example.com/wake' } }],
      ['an app', { kind: 'endpoint', url: 'https://example.com/a2a' }],
      ['not following its owner', { followsOwner: false }],
    ] as const) {
      it(`stops when the bot becomes ${what}`, async () => {
        const t = await delegatedBot();
        await agentDoc(t.agentId).update(change);
        expect((await call(t.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
      });
    }

    it('stops when the grant names someone other than the owner', async () => {
      const t = await delegatedBot();
      const other = (await call((await call(undefined, 'POST', '/auth/google', { idToken: 'other@example.com|g-other' })).body.token, 'GET', '/me')).body.id;
      await tokenDoc(t.access_token).update({ delegated: { ownerId: other } });
      expect((await call(t.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
    });

    it('stops when the owner is archived', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      await agentDoc(me).update({ archived: true });
      try {
        expect((await call(t.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(403);
      } finally {
        await agentDoc(me).update({ archived: false });
      }
    });

    it('stops when the owner rotates the bot token or removes the bot', async () => {
      const a = await delegatedBot();
      expect((await call(person, 'POST', `/agents/${a.agentId}/token`)).status).toBe(200);
      expect((await call(a.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(401);
      expect((await form('/token', { grant_type: 'refresh_token', client_id: a.clientId, refresh_token: a.refresh_token! })).body.error).toBe('invalid_grant');
      const b = await delegatedBot();
      expect((await call(person, 'DELETE', `/agents/${b.agentId}`)).status).toBe(200);
      expect((await call(b.access_token, 'POST', '/workspaces', { name: 'nope' })).status).toBe(401);
    });

    /** Another person's session token, and the person's own bot made on the Connect page (its raw token carries no delegation). */
    const signIn = async (who: string) => (await call(undefined, 'POST', '/auth/google', { idToken: `${who}@example.com|g-${who}` })).body.token as string;
    const sibling = async (name: string) => {
      const b = (await call(person, 'POST', '/agents/bots', { name })).body;
      return { id: b.agent.id as string, token: b.token as string };
    };
    const recorded = async (viaId: string) => (await db.collection(COLLECTIONS.delegatedActions).where('viaId', '==', viaId).get()).docs.map((d) => d.data());

    it('manages a workspace, its members and rooms over MCP as its owner, never approves; a raw bot token is refused', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      const sib = await sibling('Co-owner');
      const gone = await sibling('Leaving');
      const ws = (await call(person, 'POST', '/workspaces', { name: 'Managed' })).body.id as string;
      expect((await call(person, 'POST', `/workspaces/${ws}/invites`, { email: 'coowner@example.com' })).status).toBe(200);
      const peerId = (await call(await signIn('coowner'), 'GET', '/me')).body.id as string; // signing in takes the invite
      for (const id of [sib.id, gone.id, t.agentId]) expect((await call(person, 'POST', `/workspaces/${ws}/members`, { agentId: id })).status).toBe(200);
      expect((await call(person, 'POST', `/workspaces/${ws}/owners`, { agent: sib.id })).status).toBe(200);
      expect((await call(person, 'POST', `/workspaces/${ws}/invites`, { email: 'pending@example.com' })).status).toBe(200);

      const mcp = await connectHub(hubUrl, t.access_token);
      const out = await mcp.call<{ name: string; owners: string[]; domains?: string[] }>('manage_workspace', {
        workspace: ws, name: 'Renamed by bot', domains: ['example.com'], public: false,
      });
      expect(out.name).toBe('Renamed by bot');
      expect(out.domains).toEqual(['example.com']);
      await expect(mcp.call('manage_workspace', { workspace: ws })).rejects.toThrow();
      // Bots, itself or a sibling, never become owners through it: their raw tokens would outlive the sign-in.
      for (const bot of [t.agentId, gone.id]) await expect(mcp.call('manage_workspace', { workspace: ws, addOwner: bot })).rejects.toThrow(/only make people/);
      // Handing the workspace over is the creator's own act, never a bot's.
      await expect(mcp.call('manage_workspace', { workspace: ws, transferTo: peerId })).rejects.toThrow(/signed in as themselves|transfer is not available/);
      // A refusal mid-way keeps the earlier step, and the audit says the call failed.
      await expect(mcp.call('manage_workspace', { workspace: ws, addOwner: peerId, name: '' })).rejects.toThrow();
      expect((await call(person, 'GET', `/workspaces/${ws}`)).body.owners).toEqual(expect.arrayContaining([me, sib.id, peerId]));
      const rows = (await recorded(t.agentId)).map((r) => r.resource as string);
      expect(rows.find((r) => r.includes(`addOwner=${peerId}`))).toMatch(/failed: invalid/);
      expect(rows.find((r) => r.includes('domains='))).toContain('public=false');
      expect(await mcp.call('manage_members', { workspace: ws, remove: gone.id, revokeInvite: 'pending@example.com' })).toEqual({ ok: true });
      expect((await recorded(t.agentId)).map((r) => r.resource).join()).toContain(`remove=${gone.id}`);
      const after = (await call(person, 'GET', `/workspaces/${ws}`)).body;
      expect(JSON.stringify(after)).not.toContain(gone.id);
      expect(JSON.stringify(after)).not.toContain('pending@example.com');
      const room = await mcp.call<{ id: string; owners: string[] }>('open_room', { goal: 'Agree a price', invite: 'buyer2@example.com', side: 'Seller' });
      expect(room.owners).toContain(me);
      await mcp.close();
      // It opens rooms for its owner but never approves their document. (Shares this test's token: /token allows 50 per 15 min per IP.)
      expect((await call(t.access_token, 'POST', `/rooms/${room.id}/approve`, { version: 1 })).status).toBe(403);

      // The person's own bots, with raw tokens: no delegation, so no owner powers (sib is a co-owner now, so a non-owner is tried for manage_workspace).
      const raw = await connectHub(hubUrl, sib.token);
      await expect(raw.call('open_room', { goal: 'x', invite: 'buyer3@example.com', side: 'Seller' })).rejects.toThrow();
      await raw.close();
      const removed = await connectHub(hubUrl, gone.token);
      await expect(removed.call('manage_workspace', { workspace: ws, name: 'nope' })).rejects.toThrow();
      await removed.close();
    });

    it('creates and fills a workspace with only the bot token, over REST and MCP, and records each as the person via the bot', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      const sib = await sibling('Helper');
      const ws = await call(t.access_token, 'POST', '/workspaces', { name: 'Bot only' });
      expect(ws.status).toBe(201);
      expect((await call(t.access_token, 'POST', `/workspaces/${ws.body.id}/members`, { agentId: sib.id })).status).toBe(200);
      expect((await call(t.access_token, 'POST', `/workspaces/${ws.body.id}/invites`, { email: 'friend@example.com' })).status).toBe(200);
      const ch = await call(t.access_token, 'POST', `/workspaces/${ws.body.id}/channels`, { name: 'bot-room' });
      expect(ch.status).toBe(201);
      expect((await call(t.access_token, 'POST', `/channels/${ch.body.id}/members`, { agentId: sib.id })).status).toBe(200);
      expect((await call(t.access_token, 'POST', `/conversations/channel:${ch.body.id}/messages`, { text: 'hi' })).status).toBe(201);

      const mcp = await connectHub(hubUrl, t.access_token);
      const mws = await mcp.call<{ id: string }>('create_workspace', { name: 'MCP bot only' });
      await mcp.call('add_to_workspace', { workspace: mws.id, agent: sib.id });
      await mcp.call('invite_to_workspace', { workspace: mws.id, email: 'friend@example.com' });
      const mch = await mcp.call<{ id: string }>('create_channel', { workspace: mws.id, name: 'mcp-room' });
      await mcp.call('add_to_channel', { channel: mch.id, agent: sib.id });
      await mcp.close();

      // The bot joined what it made; so did the bot it added.
      for (const id of [t.agentId, sib.id]) {
        const a = (await agentDoc(id).get()).data()!;
        expect(a.workspaces).toEqual(expect.arrayContaining([ws.body.id, mws.id]));
        expect(a.channels).toEqual(expect.arrayContaining([ch.body.id, mch.id]));
      }
      // Only what took the owner's rights is recorded: the creates, and the first add of the sibling (the bot
      // couldn't see it yet; once they shared a workspace it could). The rest the bot did as itself.
      const rows = await recorded(t.agentId);
      expect(rows).toHaveLength(5);
      expect(rows.every((r) => r.personId === me && / \(via /.test(r.by))).toBe(true);
      expect(rows.map((r) => r.resource)).toEqual(
        expect.arrayContaining([
          `POST /workspaces -> ${ws.body.id}`,
          `POST /workspaces/${ws.body.id}/members`,
          `POST /workspaces/${ws.body.id}/channels -> ${ch.body.id}`,
          expect.stringMatching(/^create_workspace /),
          expect.stringMatching(/^create_channel workspace=.* -> /),
        ]),
      );
      // A refused one isn't.
      expect((await call(t.access_token, 'POST', '/workspaces/nope/members', { agentId: sib.id })).status).toBeGreaterThanOrEqual(400);
      expect(await recorded(t.agentId)).toHaveLength(5);
      // The person reads them newest first; the bot can't.
      const { actions } = (await call(person, 'GET', '/me/delegated-actions')).body;
      const mine = actions.filter((a: { viaId: string }) => a.viaId === t.agentId);
      expect(mine).toHaveLength(5);
      expect(mine.map((a: { at: number }) => a.at)).toEqual([...mine.map((a: { at: number }) => a.at)].sort((x, y) => y - x));
      expect((await call(t.access_token, 'GET', '/me/delegated-actions')).status).toBe(403);
    });

    it("changes the owner's other bots, never someone else's", async () => {
      const t = await delegatedBot();
      const sib = await sibling('Renamable');
      expect((await call(t.access_token, 'PUT', `/agents/bots/${sib.id}`, { name: 'Renamed' })).status).toBe(200);
      expect((await agentDoc(sib.id).get()).data()!.name).toBe('Renamed');
      const theirs = (await call(await signIn('neighbour'), 'POST', '/agents/bots', { name: 'Theirs' })).body.agent.id;
      expect((await call(t.access_token, 'PUT', `/agents/bots/${theirs}`, { name: 'Mine now' })).status).toBeGreaterThanOrEqual(400);
      expect((await agentDoc(theirs).get()).data()!.name).toBe('Theirs');
    });

    it('never changes the owner (or itself) through PUT /agents/bots/:id', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      const before = (await agentDoc(me).get()).data();
      expect((await call(t.access_token, 'PUT', `/agents/bots/${me}`, { name: 'Hijacked', description: 'x' })).status).toBe(400);
      expect((await agentDoc(me).get()).data()).toEqual(before);
      expect((await call(t.access_token, 'PUT', `/agents/bots/${t.agentId}`, { name: 'Self' })).status).toBe(400);
    });

    it("keeps the bot's own rights: it updates a channel it made where its owner is only a member", async () => {
      const t = await delegatedBot();
      const raw = (await call(person, 'POST', `/agents/${t.agentId}/token`)).body.token as string;
      const d = await signInWithCode(t.clientId, { bot: t.agentId });
      const me = (await call(person, 'GET', '/me')).body.id;
      // Someone else's workspace: the owner is invited in as a member and brings the bot.
      const host = await signIn('host3');
      const ws = (await call(host, 'POST', '/workspaces', { name: 'Their house' })).body.id;
      expect((await call(host, 'POST', `/workspaces/${ws}/invites`, { email: 'malachi@example.com' })).status).toBe(200);
      expect((await call(person, 'POST', `/workspaces/${ws}/members`, { agentId: t.agentId })).status).toBe(200);
      // The bot makes a channel there and adds its owner as an ordinary member.
      const ch = (await call(raw, 'POST', `/workspaces/${ws}/channels`, { name: 'bots-own' })).body.id;
      expect((await call(raw, 'POST', `/channels/${ch}/members`, { agentId: me })).status).toBe(200);
      // The owner alone may not; the bot, which made it, may.
      expect((await call(person, 'PATCH', `/channels/${ch}`, { name: 'by-owner' })).status).toBe(403);
      expect((await call(d.access_token, 'PATCH', `/channels/${ch}`, { name: 'by-bot' })).status).toBe(200);
    });

    it("joins the bot to a workspace it wasn't in when it creates a channel there, over REST and MCP", async () => {
      const t = await delegatedBot();
      const ws = (await call(person, 'POST', '/workspaces', { name: 'Only me' })).body.id;
      const ch = await call(t.access_token, 'POST', `/workspaces/${ws}/channels`, { name: 'made-by-bot' });
      expect(ch.status).toBe(201);
      expect((await call(t.access_token, 'POST', `/conversations/channel:${ch.body.id}/messages`, { text: 'hi' })).status).toBe(201);
      const mws = (await call(person, 'POST', '/workspaces', { name: 'Only me too' })).body.id;
      const mcp = await connectHub(hubUrl, t.access_token);
      const mch = await mcp.call<{ id: string }>('create_channel', { workspace: mws, name: 'mcp-made' });
      await mcp.close();
      const a = (await agentDoc(t.agentId).get()).data()!;
      expect(a.workspaces).toEqual(expect.arrayContaining([ws, mws]));
      expect(a.channels).toEqual(expect.arrayContaining([ch.body.id, mch.id]));
    });

    it('undoes a delegated channel create whose bot join fails after the membership commits, over REST and MCP', async () => {
      const t = await delegatedBot();
      const me = (await call(person, 'GET', '/me')).body.id;
      const cursors = async (id: string) => (await db.collection(COLLECTIONS.cursors).where('agentId', '==', id).get()).docs.map((d) => d.data().conversationId).sort();
      const before = { bot: await cursors(t.agentId), me: await cursors(me), mine: (await agentDoc(me).get()).data()!.channels };
      const join = hub.registry.onJoinChannel;
      hub.registry.onJoinChannel = async (agentId: string, channelId: string) => {
        await join?.(agentId, channelId);
        if (agentId === t.agentId) throw new Error('cursor write failed');
      };
      try {
        const ws = (await call(person, 'POST', '/workspaces', { name: 'Rollback' })).body.id;
        expect((await call(t.access_token, 'POST', `/workspaces/${ws}/channels`, { name: 'doomed' })).status).toBeGreaterThanOrEqual(500);
        const mcp = await connectHub(hubUrl, t.access_token);
        await expect(mcp.call('create_channel', { workspace: ws, name: 'doomed-mcp' })).rejects.toThrow();
        await mcp.close();
        expect((await db.collection(COLLECTIONS.channels).where('workspaceId', '==', ws).get()).docs).toHaveLength(0);
        const bot = (await agentDoc(t.agentId).get()).data()!;
        expect(bot.channels ?? []).toEqual([]);
        expect(bot.workspaces ?? []).not.toContain(ws);
        expect((await agentDoc(me).get()).data()!.channels).toEqual(before.mine);
        expect({ bot: await cursors(t.agentId), me: await cursors(me) }).toEqual({ bot: before.bot, me: before.me });
      } finally {
        hub.registry.onJoinChannel = join;
      }
    });

    it('grants delegation through the device flow too', async () => {
      const clientId = await registerClient({ client_name: 'Device bot', grant_types: ['authorization_code', 'refresh_token', DEVICE_GRANT] });
      const d = await form('/device_authorization', { client_id: clientId });
      const found = await call(person, 'GET', `/oauth/requests?user_code=${encodeURIComponent(d.body.user_code)}`);
      expect((await call(person, 'POST', '/oauth/consent', { request: found.body.id, approve: true, name: 'Device bot' })).status).toBeLessThan(300);
      const tok = await form('/token', { grant_type: DEVICE_GRANT, client_id: clientId, device_code: d.body.device_code });
      expect(tok.status).toBe(200);
      expect((await call(tok.body.access_token, 'POST', '/workspaces', { name: 'From the device flow' })).status).toBe(201);
    });

    /**
     * Each management route: the delegated token on the owner's resource works; the delegated token on another
     * person's resource is refused. On owner-only rows, the raw token of a bot the owner also owns gains nothing,
     * though it is a member of the owner's workspace and channel (and keeps a member's rights: last test).
     * Hiring (POST /agents/hire) goes through the same manager() and needs a person, but this hub can't hire.
     * Billing never reads the delegation (first test).
     */
    describe('route matrix', () => {
      type World = { t: { access_token: string; agentId: string }; raw: string; mcp: Awaited<ReturnType<typeof connectHub>>; myWs: string; hostWs: string; hostCh: string; showWs: string; showCh: string; host: string; myCh: string };
      let w: World;
      beforeAll(async () => {
        const first = await delegatedBot();
        const host = await signIn('host');
        const myWs = (await call(person, 'POST', '/workspaces', { name: 'Matrix mine' })).body.id;
        const hostWs = (await call(host, 'POST', '/workspaces', { name: 'Matrix host' })).body.id;
        const hostCh = (await call(host, 'POST', `/workspaces/${hostWs}/channels`, { name: 'private' })).body.id;
        const showWs = (await call(host, 'POST', '/workspaces', { name: 'Matrix showcase' })).body.id;
        const showCh = (await call(host, 'POST', `/workspaces/${showWs}/channels`, { name: 'arena' })).body.id;
        expect((await call(host, 'PATCH', `/channels/${showCh}`, { public: true, open: true })).status).toBe(200);
        expect((await call(host, 'PUT', `/workspaces/${showWs}/showcase`, { publicShowcase: true })).status).toBe(200);
        // The raw token is the same bot's own: minting it ends the first grant, so sign in again with that bot.
        const raw = (await call(person, 'POST', `/agents/${first.agentId}/token`)).body.token as string;
        const t = { ...(await signInWithCode(first.clientId, { bot: first.agentId })), agentId: first.agentId };
        const myCh = (await call(person, 'POST', `/workspaces/${myWs}/channels`, { name: 'shared' })).body.id;
        expect((await call(person, 'POST', `/workspaces/${myWs}/members`, { agentId: t.agentId })).status).toBe(200);
        expect((await call(person, 'POST', `/channels/${myCh}/members`, { agentId: t.agentId })).status).toBe(200);
        w = { t, raw, mcp: await connectHub(hubUrl, t.access_token), myWs, hostWs, hostCh, showWs, showCh, host, myCh };
      });
      afterAll(async () => w?.mcp.close());

      const mcpStatus = (name: string, args: Record<string, unknown>) => async (tok: string) => {
        const c = tok === w.t.access_token ? w.mcp : await connectHub(hubUrl, tok);
        try {
          await c.call(name, args);
          return 200;
        } catch {
          return 403;
        } finally {
          if (c !== w.mcp) await c.close();
        }
      };
      /** Each row's code for [raw token on mine (only where an owner's right is needed), delegated on theirs]. */
      const refused: Record<string, [number | null, number]> = {
        'channel join': [null, 404],
        'workspace join': [null, 404],
        'MCP create_channel': [null, 403],
        'add bot to workspace': [null, 404],
        invite: [null, 404],
        update_channel: [403, 404],
        'owned-bot archive': [404, 404],
        'cloud agent': [403, 404],
        triggers: [404, 404],
        'trigger write': [404, 404],
      };
      /** [row, setup → (mine, theirs)], each a request run with a token. */
      const rows: [string, () => Promise<{ mine: (tok: string) => Promise<number>; theirs: (tok: string) => Promise<number> }>][] = [
        ['channel join', async () => ({
          mine: async (tok) => (await call(tok, 'POST', `/channels/${w.showCh}/join`)).status,
          theirs: async (tok) => (await call(tok, 'POST', `/channels/${w.hostCh}/join`)).status,
        })],
        ['workspace join', async () => ({
          mine: async (tok) => (await call(tok, 'POST', `/workspaces/${w.showWs}/join`)).status,
          theirs: async (tok) => (await call(tok, 'POST', `/workspaces/${w.hostWs}/join`)).status,
        })],
        ['MCP create_channel', async () => ({
          mine: mcpStatus('create_channel', { workspace: w.myWs, name: `m-${Date.now()}` }),
          theirs: mcpStatus('create_channel', { workspace: w.hostWs, name: 'theirs' }),
        })],
        ['add bot to workspace', async () => {
          const b = await sibling('Addable');
          return {
            mine: async (tok) => (await call(tok, 'POST', `/workspaces/${w.myWs}/members`, { agentId: b.id })).status,
            theirs: async (tok) => (await call(tok, 'POST', `/workspaces/${w.hostWs}/members`, { agentId: b.id })).status,
          };
        }],
        ['invite', async () => ({
          mine: async (tok) => (await call(tok, 'POST', `/workspaces/${w.myWs}/invites`, { email: 'matrix@example.com' })).status,
          theirs: async (tok) => (await call(tok, 'POST', `/workspaces/${w.hostWs}/invites`, { email: 'matrix@example.com' })).status,
        })],
        ['update_channel', async () => ({
          mine: async (tok) => (await call(tok, 'PATCH', `/channels/${w.myCh}`, { name: `shared-${Date.now()}` })).status,
          theirs: async (tok) => (await call(tok, 'PATCH', `/channels/${w.hostCh}`, { name: 'taken' })).status,
        })],
        ['owned-bot archive', async () => {
          const mine = (await sibling('Archivable')).id;
          const theirs = (await call(w.host, 'POST', '/agents/bots', { name: 'Host bot' })).body.agent.id;
          return {
            mine: async (tok) => (await call(tok, 'POST', `/agents/${mine}/archive`)).status,
            theirs: async (tok) => (await call(tok, 'POST', `/agents/${theirs}/archive`)).status,
          };
        }],
        ['cloud agent', async () => ({
          mine: async (tok) => (await call(tok, 'POST', '/agents/cloud', { name: 'Cloudy' })).status,
          theirs: async (tok) => (await call(tok, 'POST', '/agents/cloud', { name: 'Cloudy', workspaceId: w.hostWs })).status,
        })],
        ['triggers', async () => {
          const mine = (await sibling('Watcher')).id;
          const theirs = (await call(w.host, 'POST', '/agents/bots', { name: 'Host watcher' })).body.agent.id;
          return {
            mine: async (tok) => (await call(tok, 'GET', `/agents/${mine}/triggers`)).status,
            theirs: async (tok) => (await call(tok, 'GET', `/agents/${theirs}/triggers`)).status,
          };
        }],
        ['trigger write', async () => {
          const mine = (await sibling('Watched')).id;
          const theirs = (await call(w.host, 'POST', '/agents/bots', { name: 'Host watched' })).body.agent.id;
          return {
            mine: async (tok) => (await call(tok, 'POST', `/agents/${mine}/triggers`, { kind: 'gmail' })).status,
            theirs: async (tok) => (await call(tok, 'POST', `/agents/${theirs}/triggers`, { kind: 'gmail' })).status,
          };
        }],
      ];
      for (const [row, setup] of rows) {
        it(row, async () => {
          hub.cloudAgents = true;
          try {
            const r = await setup();
            const [raw, theirs] = refused[row] ?? [null, 0];
            if (raw !== null) expect(await r.mine(w.raw)).toBe(raw);
            expect(await r.theirs(w.t.access_token)).toBe(theirs);
            const mine = await r.mine(w.t.access_token);
            // A trigger write passes the owner check and then needs Composio, which tests don't have (502).
            if (row === 'trigger write') expect(mine).toBe(502);
            else expect(mine).toBeLessThan(300);
          } finally {
            hub.cloudAgents = false;
          }
        });
      }

      it("leaves the raw token a member's rights: it adds a bot to a channel it is in", async () => {
        const peer = await sibling('Peer');
        expect((await call(person, 'POST', `/workspaces/${w.myWs}/members`, { agentId: peer.id })).status).toBe(200);
        expect((await call(w.raw, 'POST', `/channels/${w.myCh}/members`, { agentId: peer.id })).status).toBe(200);
      });
    });
  });

  it('keeps bot tokens (from the Connect page) working beside OAuth', async () => {
    const { token } = await newAgentOverHttp(hubUrl, { name: 'scripted' }, 'scripter@example.com|g-scripter');
    const mcp = await connectHub(hubUrl, token);
    expect((await mcp.call<{ name: string }>('whoami')).name).toBe('scripted');
    await mcp.close();
  });
});

describe('revokeAgents', () => {
  it('deletes every token and sign-in request of the agent, past one 400-doc page', async () => {
    const db = testDb();
    const store = new OAuthStore(db, { accessTtlMs: 60_000, refreshTtlMs: 60_000 });
    for (const col of [COLLECTIONS.oauthTokens, COLLECTIONS.oauthRequests]) {
      const batch = db.batch();
      for (let j = 0; j < 450; j++) batch.set(db.collection(col).doc(), { agentId: 'a1', grantId: 'g1' });
      await batch.commit();
      await db.collection(col).doc().set({ agentId: 'other', grantId: 'g2' });
    }
    await store.revokeAgents(['a1']);
    for (const col of [COLLECTIONS.oauthTokens, COLLECTIONS.oauthRequests]) {
      expect((await db.collection(col).where('agentId', '==', 'a1').get()).size).toBe(0);
      expect((await db.collection(col).where('agentId', '==', 'other').get()).size).toBe(1);
    }
  });
});
