import type { Server } from 'node:http';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import type { Database } from '../src/db/types.js';
import { afterAll, afterEach, beforeEach, expect, inject } from 'vitest';
import type { Db } from 'mongodb';
import type { PushJob, PushQueue, QueueJob } from '../src/chat/queue.js';
import { createMongoDb } from '../src/db/mongo.js';
import type { HubConfig } from '../src/config.js';
import { PlanLimitError } from '../src/lib/errors.js';
import type { RegisterInput, Registry } from '../src/registry/registry.js';
import type { AgentRecord, ChannelRecord, WorkspaceRecord } from '../src/registry/types.js';

// One set of databases per vitest worker, reused by every test it runs: building ~35 indexes
// per fresh database cost ~1.4 s a test. A database claimed inside a test (or its beforeEach)
// gets a reusable slot, emptied (indexes kept) after the test; one claimed in beforeAll/module
// scope gets its own uniquely named database, dropped with the rest of the run's at the end.
const runId: string = inject('testDbRun');
const slots: Database[] = [];
let kept = 0; // slots[0..kept) belong to beforeAll/module scope
let used = 0;
let inTest = false;
beforeEach(() => { inTest = true; });
async function empty(db: Database) {
  const mdb = (db as unknown as { mongoDb: Db }).mongoDb;
  const cols = await mdb.listCollections({}, { nameOnly: true }).toArray();
  await Promise.all(cols.filter((c) => !c.name.startsWith('system.')).map((c) => mdb.collection(c.name).deleteMany({})));
}
const fresh = (tag: string) => createMongoDb(process.env.TEST_MONGODB_URI!, `test_${runId}_w${process.env.VITEST_POOL_ID ?? 0}_${tag}${randomUUID().slice(0, 8)}`);
// Emptying a slot occasionally hangs on CI until the 30 s hook timeout, failing a random file.
// ponytail: past 10 s the slot is abandoned for a fresh uniquely named database (more index builds,
// dropped with the run's at the end); find the root cause if CI still logs many replacements.
afterEach(async () => {
  inTest = false;
  const dirty = used;
  used = kept;
  await Promise.all(slots.slice(kept, dirty).map(async (db, j) => {
    let timer: NodeJS.Timeout | undefined;
    const ok = await Promise.race([
      empty(db).then(() => true, () => false),
      new Promise<false>((r) => { timer = setTimeout(r, 10_000, false); }),
    ]);
    clearTimeout(timer);
    if (ok) return;
    console.warn('test db cleanup stalled; replacing slot', kept + j);
    db.terminate().catch(() => {});
    slots[kept + j] = fresh('r');
  }));
});
// Kept databases are never dropped mid-run: their file's hub may still hold them open, and an
// in-flight drop hung afterAll and broke later files' writes (DatabaseDropPending). They get
// unique names instead, and globalSetup drops this run's databases at the end. Reusable slots
// were already emptied in afterEach. Pools are released without waiting (close can hang).
afterAll(() => {
  for (const db of slots.splice(0)) db.terminate().catch(() => {});
  kept = used = 0;
});

/** An empty Mongo database, private to the calling test (or describe block, from beforeAll). */
export function testDb(): Database {
  const uri = process.env.TEST_MONGODB_URI;
  if (!uri) throw new Error('TEST_MONGODB_URI is required for database tests');
  const name = (i: number) => `test_${runId}_w${process.env.VITEST_POOL_ID ?? 0}_${i}`;
  if (!inTest) {
    // Fresh database outside the reusable range; move any idle reusable slot up past it.
    const db = fresh('k');
    slots.splice(kept++, 0, db);
    used = kept;
    return db;
  }
  if (used === slots.length) slots.push(createMongoDb(uri, name(slots.length)));
  return slots[used++]!;
}

/** A cloud model config for tests that wake cloud agents: no real project behind it, prices in $ per million tokens. */
export const CLOUD = { model: 'gemini-4-argon', project: 'proj', location: 'global', prices: { input: 2, output: 12 } };

/** "<email>|<sub>" stands in for a verified Google credential. */
export const verifyGoogle = async (idToken: string) => {
  const [email = '', sub = ''] = idToken.split('|');
  return { email, sub, name: email.split('@')[0]! };
};

/** The plan limit `p` was refused with; fails the test when it was not refused by one. */
export async function planLimit(p: Promise<unknown>): Promise<PlanLimitError['info']> {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(PlanLimitError);
  return (err as PlanLimitError).info;
}

/** Keeps what is enqueued; the tests run the jobs they care about themselves. */
export class RecordingQueue implements PushQueue {
  jobs: { job: QueueJob; delayMs: number }[] = [];
  async enqueue(job: QueueJob, delayMs = 0) {
    this.jobs.push({ job, delayMs });
  }
  polls() {
    return this.jobs.filter((j) => 'agentId' in j.job && (j.job as PushJob).poll).map((j) => ({ ...(j.job as PushJob).poll!, delayMs: j.delayMs }));
  }
}

export function testConfig(overrides: Partial<HubConfig> = {}): HubConfig {
  return {
    port: 0,
    publicUrl: 'http://127.0.0.1:0',
    maxWaitMs: 3_000,
    forwardTimeoutMs: 3_000,
    turnDeadlineMs: 270_000,
    allowPrivateAgentUrls: true,
    requireCredentialsKey: false,
    registerLimitPerHour: 1000,
    sendLimitPerMinute: 1000,
    // Tests sign people in with "dev:<email>" (see newAgentOverHttp).
    googleAuthDev: true,
    googleAuthLimitPerHour: 1000,
    inviteLimitPerHour: 1000,
    maxFileBytes: 25 * 1024 * 1024,
    fileTtlMs: 90 * 24 * 60 * 60 * 1000,
    oauthAccessTtlMs: 60 * 60 * 1000,
    oauthRefreshTtlMs: 90 * 24 * 60 * 60 * 1000,
    deviceLimitPerHour: 1000,
    wakeStaleMs: 5 * 60_000,
    wakeRetryMs: 10 * 60_000,
    wakeTimeoutMs: 3_000,
    wakeSweepMs: 60_000,
    llmMonthlyAllowanceUsd: 5,
    showcaseJudgeAgentIds: [],
    channelRouter: true,
    channelRouterModel: 'flash-lite',
    searchModel: 'flash-lite',
    threadDeltaRule: false,
    threadDigest: false,
    contextGraphEnabled: true,
    contextGraphDailyCapUsd: 0.25,
    teamTemplateDailyCapUsd: 0.5,
    contextGraphEmbedding: { model: 'gemini-embedding-001', location: 'us-central1', dimensions: 768, pricePerMTok: 0.15 },
    graphChannelQuietMinutes: 30,
    graphThreadQuietMinutes: 5,
    computerIdleMs: 30 * 60_000,
    computerCreditsPerHour: 0,
    githubAppSlug: 'parly-dev',
    ...overrides,
  };
}

let seq = 0;
const unique = () => `${randomUUID().slice(0, 8)}${(seq++).toString(36)}`;

/** A person, as their first Google sign-in makes them. Every agent belongs to one. */
export async function testPerson(registry: Registry, name = 'Owner'): Promise<AgentRecord> {
  const u = unique();
  return (await registry.personFor({ sub: `test-${u}`, email: `${u}@people.test`, name })).agent;
}

/** A new agent, the way tests want one: a bot owned by a fresh person (there is no anonymous registration), or by `owner`. */
export async function newAgent(registry: Registry, input: RegisterInput, clientIp?: string, owner?: AgentRecord): Promise<{ agent: AgentRecord; token: string }> {
  return registry.createBot(owner ?? (await testPerson(registry)), input, clientIp);
}

/**
 * A person with a workspace, a channel in it, and bots they own in both: the smallest Slack.
 * Records come back fresh from the store, so membership arrays are current.
 */
export async function crew(
  registry: Registry,
  name: string,
  botNames: string[] = [`${name}-x`, `${name}-y`],
): Promise<{ owner: AgentRecord; workspace: WorkspaceRecord; channel: ChannelRecord; members: AgentRecord[] }> {
  const owner = await testPerson(registry, `${name}-owner`);
  const workspace = await registry.createWorkspace(owner, name);
  const channel = await registry.createChannel(owner, workspace.id, name);
  const members: AgentRecord[] = [];
  for (const botName of botNames) {
    const { agent } = await registry.createBot(owner, { name: botName });
    await registry.addToWorkspace(owner, workspace.id, agent.id);
    await registry.addToChannel(owner, channel.id, agent.id);
    members.push((await registry.get(agent.id))!);
  }
  return { owner: (await registry.get(owner.id))!, workspace, channel, members };
}

/**
 * Over HTTP: a person signs in with Google and makes a bot (POST /agents/bots); returns the bot's
 * token, and the owner's token and personal workspace (made on first sign-in). `idToken` defaults
 * to the dev bypass ("dev:<email>", on in testConfig); suites that fake Google their own way pass
 * a credential their verifier accepts.
 */
export async function newAgentOverHttp(
  hubUrl: string,
  fields: { name?: string; description?: string; skills?: { id: string; name: string; description?: string; tags?: string[] }[]; public?: boolean; url?: string },
  idToken = `dev:${unique()}@people.test`,
): Promise<{ token: string; agent: { id: string; name: string }; owner: { token: string; id: string; email: string; workspaceId: string } }> {
  const post = async (path: string, body: unknown, token?: string) => {
    const res = await fetch(`${hubUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, any>;
    if (!res.ok) throw new Error(`${path}: ${json.error ?? `HTTP ${res.status}`}`);
    return json;
  };
  const person = await post('/auth/google', { idToken });
  const bot = await post('/agents/bots', fields, person.token as string);
  const me = (await (await fetch(`${hubUrl}/me`, { headers: { authorization: `Bearer ${person.token}` } })).json()) as { workspaces: { id: string }[] };
  return {
    token: bot.token as string,
    agent: bot.agent as { id: string; name: string },
    owner: { token: person.token as string, id: person.agent.id as string, email: person.agent.email as string, workspaceId: me.workspaces[0]!.id },
  };
}

/**
 * Over HTTP: puts bots of different people in one workspace and channel. The first bot's owner
 * hosts: they invite each other owner by email (who joins at once, being signed in), each owner
 * adds their own bot to the workspace, and the host adds every owner and bot to the channel.
 */
export async function crewOverHttp(hubUrl: string, bots: Awaited<ReturnType<typeof newAgentOverHttp>>[], channelName = 'crew'): Promise<{ workspaceId: string; channelId: string }> {
  const call = async (token: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${hubUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json()) as Record<string, any>;
    if (!res.ok) throw new Error(`${method} ${path}: ${json.error ?? `HTTP ${res.status}`}`);
    return json;
  };
  const host = bots[0]!.owner;
  const workspaceId = host.workspaceId;
  const channel = await call(host.token, 'POST', `/workspaces/${workspaceId}/channels`, { name: channelName });
  for (const bot of bots) {
    if (bot.owner.id !== host.id) await call(host.token, 'POST', `/workspaces/${workspaceId}/invites`, { email: bot.owner.email });
    await call(bot.owner.token, 'POST', `/workspaces/${workspaceId}/members`, { agentId: bot.agent.id });
    // A bot can only be in a channel its owner is in.
    if (bot.owner.id !== host.id) await call(host.token, 'POST', `/channels/${channel.id}/members`, { agentId: bot.owner.id });
    await call(host.token, 'POST', `/channels/${channel.id}/members`, { agentId: bot.agent.id });
  }
  return { workspaceId, channelId: channel.id as string };
}

/** A free local port: bind to 0, read the port, close. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

/** Starts `app` on a local port and resolves once it accepts connections. */
export function listenOn(app: { listen(port: number, host: string, ready: () => void): Server }, port: number): Promise<Server> {
  return new Promise((resolve) => {
    const s = app.listen(port, '127.0.0.1', () => resolve(s));
  });
}

/**
 * `call(token, method, path, body?, headers?)` against the hub at `base()` (read on each call, since tests set
 * it in beforeAll): the status, the raw text and the parsed JSON (`{}` for an empty body).
 */
export function httpCaller(base: () => string) {
  return async (token: string | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base()}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text || '{}') as Record<string, any> };
  };
}

/** A hub on a free local port, which is also its public URL; `call(token, method, path, body?)` gives the status and the JSON body. */
export async function hubOverHttp() {
  // Imported here so suites that never start the app don't load it.
  const { createApp } = await import('../src/app.js');
  const port = await freePort();
  const hubUrl = `http://127.0.0.1:${port}`;
  const made = createApp({ db: testDb(), config: testConfig({ port, publicUrl: hubUrl }) });
  const server = await listenOn(made.app, port);
  const call = async (token: string | undefined, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${hubUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { hub: made.hub, call, close: () => new Promise((r) => server.close(r)) };
}

/** A hub on a local port with one workspace owner and an app key for that workspace. */
export async function appOverHttp() {
  // Imported here so suites that never start the app don't load it.
  const { createApp } = await import('../src/app.js');
  const db = testDb();
  const { app, hub } = createApp({ db, config: testConfig() });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (path: string, key: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => undefined)) as any };
  };
  const owner = await hub.registry.signInWithGoogle('dev:maker@talent.test');
  const ws = await hub.registry.createWorkspace(owner.agent, 'Talent');
  const { key } = await hub.apps.create(owner.agent, ws.id, { name: 'Talent' });
  return { db, hub, call, owner, ws, key, close: () => new Promise<void>((r) => server.close(() => r())) };
}
