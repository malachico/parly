import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { AppAccounts, pickAccount } from '../src/hub/appAccounts.js';
import { connectedAccounts } from '../src/hub/hubApps.js';
import { httpCaller, testConfig, testDb, testPerson } from './helpers.js';

const gmail = (id: string, label?: string, status = 'ACTIVE') => ({ id, toolkit: 'gmail', status, ...(label ? { label } : {}) });

describe('picking one of several accounts of an app', () => {
  it('uses the only working account when none is named', () => {
    expect(pickAccount([gmail('ca_1'), gmail('ca_2', undefined, 'EXPIRED')], 'gmail')).toEqual({ id: 'ca_1' });
  });

  it('asks which when several work and none is named, listing them with default names', () => {
    expect(pickAccount([gmail('ca_1'), gmail('ca_2')], 'gmail')).toMatchObject({
      error: expect.stringContaining('Several'),
      accounts: [{ id: 'ca_1', label: 'Gmail' }, { id: 'ca_2', label: 'Gmail 2' }],
    });
  });

  it('matches by id or label/email in any case, and only within this app', () => {
    const list = [gmail('ca_1', 'me@work.com'), gmail('ca_2', 'me@home.com'), { id: 'ca_3', toolkit: 'slack', status: 'ACTIVE' }];
    expect(pickAccount(list, 'gmail', 'ME@home.com')).toEqual({ id: 'ca_2' });
    expect(pickAccount(list, 'gmail', 'ca_1')).toEqual({ id: 'ca_1' });
    expect(pickAccount(list, 'gmail', 'ca_3')).toMatchObject({ error: expect.stringContaining('No Gmail account') });
    expect(pickAccount(list, 'notion')).toMatchObject({ error: expect.stringContaining("isn't connected"), accounts: [] });
  });

  it('refuses a label two accounts share instead of picking one', () => {
    const r = pickAccount([gmail('ca_1', 'Work'), gmail('ca_2', 'work')], 'gmail', 'WORK');
    expect(r).toMatchObject({ error: expect.stringContaining('Several'), accounts: [{ id: 'ca_1' }, { id: 'ca_2' }] });
    expect(pickAccount([gmail('ca_1', 'Work'), gmail('ca_2', 'work')], 'gmail', 'ca_2')).toEqual({ id: 'ca_2' });
  });

  it('still finds an account by its email after it is renamed', async () => {
    const store = new AppAccounts(testDb());
    await store.setLabel({ id: 'ca_1', ownerId: 'p1', toolkit: 'gmail', label: 'Work', email: 'alice@gmail.com', labelSource: 'user' });
    const list = [gmail('ca_1'), gmail('ca_2')];
    expect(await store.resolve('p1', list, 'gmail', 'alice@gmail.com')).toEqual({ id: 'ca_1' });
    expect(await store.resolve('p1', list, 'gmail', 'work')).toEqual({ id: 'ca_1' });
    // A label equal to another account's email is ambiguous, not a silent pick.
    await store.setLabel({ id: 'ca_2', ownerId: 'p1', toolkit: 'gmail', label: 'alice@gmail.com', labelSource: 'user' });
    expect(await store.resolve('p1', list, 'gmail', 'alice@gmail.com')).toMatchObject({ error: expect.stringContaining('Several') });
  });

  it("stored labels attach to the owner's accounts only", async () => {
    const store = new AppAccounts(testDb());
    await store.setLabel({ id: 'ca_2', ownerId: 'p1', toolkit: 'gmail', label: 'me@home.com', labelSource: 'profile' });
    await store.setLabel({ id: 'ca_1', ownerId: 'p2', toolkit: 'gmail', label: 'not-yours', labelSource: 'user' });
    expect(await store.resolve('p1', [gmail('ca_1'), gmail('ca_2')], 'gmail', 'me@home.com')).toEqual({ id: 'ca_2' });
    expect(await store.resolve('p1', [gmail('ca_1'), gmail('ca_2')], 'gmail', 'not-yours')).toMatchObject({ error: expect.any(String) });
    await store.remove('ca_2');
    expect(await store.ofOwner('p1')).toEqual([]);
  });
});

describe('several accounts of one app', () => {
  it('labels each by its email (else "<App> N"), keeps a rename, and lists them all', async () => {
    const accounts = [
      { id: 'ca_g1', status: 'ACTIVE', toolkit: { slug: 'gmail' } },
      { id: 'ca_g2', status: 'ACTIVE', toolkit: { slug: 'gmail' } },
      { id: 'ca_g3', status: 'ACTIVE', toolkit: { slug: 'gmail' } },
      { id: 'ca_g4', status: 'INITIATED', toolkit: { slug: 'gmail' } },
    ];
    const emails: Record<string, string> = { ca_g1: 'me@work.test', ca_g2: 'me@home.test' };
    let profileCalls = 0;
    const composioFetch = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/connected_accounts')) return Response.json({ items: accounts });
      if (u.pathname.endsWith('/toolkits')) return Response.json({ items: [{ slug: 'gmail', name: 'Gmail', composio_managed_auth_schemes: ['OAUTH2'] }] });
      if (u.pathname.endsWith('/tools/execute/GMAIL_GET_PROFILE')) {
        profileCalls++;
        const email = emails[JSON.parse(String(init?.body)).connected_account_id];
        return Response.json(email ? { successful: true, data: { emailAddress: email } } : { successful: false, error: 'no' });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;
    const { hub } = createApp({ db: testDb(), config: testConfig({ composioApiKey: 'ak_test', cloudAgents: { model: 'm', project: 'p', location: 'global', prices: { input: 2, output: 12 } } }), composioFetch, cloudToken: async () => 't' });
    const person = await testPerson(hub.registry, 'Gila');

    const [gmail] = await hub.myApps(person);
    expect(gmail!.account).toEqual({ id: 'ca_g1', status: 'ACTIVE' });
    expect(gmail!.accounts).toEqual([
      { id: 'ca_g1', label: 'me@work.test', status: 'ACTIVE' },
      { id: 'ca_g2', label: 'me@home.test', status: 'ACTIVE' },
      { id: 'ca_g3', label: 'Gmail 1', status: 'ACTIVE' },
    ]);
    expect(profileCalls).toBe(3);
    // Accounts with an email are not asked again; a failed lookup is retried and upgrades a default label.
    emails.ca_g3 = 'me@side.test';
    expect((await hub.myApps(person))[0]!.accounts[2]!.label).toBe('me@side.test');
    expect(profileCalls).toBe(4);
    await hub.myApps(person);
    expect(profileCalls).toBe(4);

    // A rename sticks; the verified email is kept apart from it.
    expect(await hub.renameAppAccount(person, 'gmail', 'ca_g1', '  Work  ')).toEqual({ ok: true, id: 'ca_g1', label: 'Work' });
    expect((await hub.myApps(person))[0]!.accounts[0]!.label).toBe('Work');
    expect((await hub.appAccounts.ofOwner(person.id)).find((a) => a.id === 'ca_g1')).toMatchObject({ label: 'Work', email: 'me@work.test', labelSource: 'user' });
    await expect(hub.renameAppAccount(person, 'gmail', 'ca_g1', ' ')).rejects.toThrow(/label/);
    await expect(hub.renameAppAccount(person, 'gmail', 'ca_nope', 'X')).rejects.toThrow(/No such account/);
    await expect(hub.renameAppAccount(person, 'slack', 'ca_g1', 'X')).rejects.toThrow(/No such account/);

    // Renamed before it was ever listed: the next listing adds the email and keeps the label.
    accounts.push({ id: 'ca_g5', status: 'ACTIVE', toolkit: { slug: 'gmail' } });
    emails.ca_g5 = 'me@new.test';
    await hub.renameAppAccount(person, 'gmail', 'ca_g5', 'New');
    await hub.myApps(person);
    expect((await hub.appAccounts.ofOwner(person.id)).find((a) => a.id === 'ca_g5')).toMatchObject({ label: 'New', email: 'me@new.test', labelSource: 'user' });
  });
});

describe('connected accounts (the Tools panel)', () => {
  it("labels each by who it is (Composio's displayName) and leaves out half-done and expired sign-ins", async () => {
    const { hub } = createApp({ db: testDb(), config: testConfig({ composioApiKey: 'ak_test' }), composioFetch: (async () => Response.json({ items: [] })) as typeof fetch });
    const person = await testPerson(hub.registry, 'Dana');
    const byApp = await connectedAccounts(hub, person.id, [
      { id: 'ca_r', toolkit: 'reddit', status: 'ACTIVE' },
      { id: 'ca_gh', toolkit: 'github', status: 'ACTIVE', displayName: 'dana' },
      { id: 'ca_l', toolkit: 'linkedin', status: 'ACTIVE', displayName: 'dana@home.test' },
      { id: 'ca_g1', toolkit: 'gmail', status: 'INITIATED' },
      { id: 'ca_s', toolkit: 'slack', status: 'EXPIRED', displayName: 'dana' },
    ]);
    expect(Object.fromEntries(byApp)).toEqual({
      reddit: [{ id: 'ca_r', label: 'Reddit', status: 'ACTIVE' }],
      linkedin: [{ id: 'ca_l', label: 'dana@home.test', status: 'ACTIVE' }],
    });
  });

  it('GET /me/tools hides an expired account, tells two apart, and upgrades an older default label', async () => {
    const accounts = [
      { id: 'ca_l1', status: 'ACTIVE', toolkit: { slug: 'linkedin' }, data: { displayName: 'dana@work.test' } },
      { id: 'ca_l2', status: 'ACTIVE', toolkit: { slug: 'linkedin' }, data: { displayName: 'dana@home.test' } },
      { id: 'ca_l3', status: 'EXPIRED', toolkit: { slug: 'linkedin' }, data: { displayName: 'dana@old.test' } },
      { id: 'ca_ga', status: 'ACTIVE', toolkit: { slug: 'google_analytics' } },
    ];
    const composioFetch = (async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/connected_accounts')) return Response.json({ items: accounts });
      if (u.pathname.endsWith('/toolkits')) return Response.json({ items: [{ slug: 'google_analytics', name: 'Google Analytics' }, { slug: 'linkedin', name: 'LinkedIn' }] });
      return Response.json({ items: [] });
    }) as typeof fetch;
    const { app, hub } = createApp({ db: testDb(), config: testConfig({ composioApiKey: 'ak_test', cloudAgents: { model: 'm', project: 'p', location: 'global', prices: { input: 2, output: 12 } } }), composioFetch, cloudToken: async () => 't' });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', r));
    try {
      const call = httpCaller(() => `http://127.0.0.1:${(server.address() as { port: number }).port}`);
      const { agent, token } = await hub.registry.signInWithGoogle('dev:dana@tools.test');
      // Labelled before Composio said who it is: kept as the app's default name.
      await hub.appAccounts.setLabel({ id: 'ca_l1', ownerId: agent.id, toolkit: 'linkedin', label: 'LinkedIn', labelSource: 'default' });
      const res = await call(token, 'GET', '/me/tools');
      expect(res.status, res.text).toBe(200);
      const bySlug = Object.fromEntries((res.json.connected as { slug: string; accounts: unknown }[]).map((t) => [t.slug, t.accounts]));
      expect(bySlug).toEqual({
        linkedin: [
          { id: 'ca_l1', label: 'dana@work.test', status: 'ACTIVE' },
          { id: 'ca_l2', label: 'dana@home.test', status: 'ACTIVE' },
        ],
        google_analytics: [{ id: 'ca_ga', label: 'Google Analytics', status: 'ACTIVE' }],
      });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
