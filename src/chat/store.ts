import { randomUUID } from 'node:crypto';
import { COLLECTIONS, FieldValue, isAlreadyExists, Timestamp, type DocumentReference, type Database } from '../db/types.js';
import { HubError } from '../lib/errors.js';
import { nowIso, textOf, type WirePart } from '../lib/wire.js';
import type { ActivityDoc } from './activity.js';
import { channelKey, cursorId, keptSkillLoads, takeSkillLoads, type CommitTime, type ConversationDoc, type ConversationKind, type CursorDoc, type MessageDoc, type SkillLoad, type ThreadTask, threadKey } from './chat.js';

/** A push an endpoint may call back about (#861 A12). Agent and conversation come from here, never from the callback. */
export interface ForwardDoc {
  agentId: string;
  conversationId: string;
  /** The message asked about: the activity run's id. */
  messageId: string;
  /** The endpoint's A2A task, once known. */
  taskId?: string;
  /** sha256 (hex) of the per-forward token; the token itself is never stored. */
  tokenHash: string;
  state: 'running' | 'done';
  /** When a callback first said the task finished: later ones don't fetch it again. */
  finalAt?: string;
  /** How long the answer is followed (the poll's `until`). */
  untilMs: number;
  createdAt: string;
  expiresAt: Date;
  /** Followed over SSE (the card streams and doesn't push), not by callbacks: the tokenHash is never handed out. */
  stream?: boolean;
  /** The hub instance holding the SSE subscription, until its lease lapses (renewed while it streams). */
  streamOwner?: { instanceId: string; untilMs: number };
}

/** What a new message is, before the conversation numbers it. */
interface NewMessage {
  replyTo?: MessageDoc['replyTo'];
  /** Set when the message must be stored once only (an endpoint agent's answer): a second append returns the first. */
  id: string;
  from: string;
  fromId: string;
  /** People reset the conversation's run of agents' messages; agents add to it. */
  human: boolean;
  external?: boolean;
  parts: WirePart[];
  mentions?: string[];
  to?: string[];
  forAgents?: string[];
  meta?: MessageDoc['meta'];
  slack?: MessageDoc['slack'];
  telegram?: MessageDoc['telegram'];
}

/** What a conversation is, for the message that starts it. */
export interface NewConversation {
  id: string;
  kind: ConversationKind;
  channelId?: string;
  workspaceId?: string;
  post?: string;
  participants: string[];
  /** DMs: both sides' names, kept so the conversation still shows who it was with once one side is gone. */
  names?: Record<string, string>;
}

const RECENT = 3;
/** How much of the newest message a conversation keeps for previews. */
const PREVIEW = 200;
/** A commit-time boundary as a Date: the adapter stores Dates as is (a plain {seconds,nanoseconds} would be stored as a map and match nothing). */
const commitDate = (at: CommitTime) => new Date(at.seconds * 1000 + Math.round(at.nanoseconds / 1e6));

/** The chat's three collections: conversations, messages, cursors (see chat.ts). */
/** What a task change makes of a thread's task: the new task without its version, or undefined for no change. */
export type TaskMutate = (prev: ThreadTask | undefined) => Omit<ThreadTask, 'version'> | undefined;

export class ChatStore {
  constructor(private readonly db: Database) {}

  private conv(id: string): DocumentReference {
    return this.db.collection(COLLECTIONS.conversations).doc(id);
  }

  private msg(id: string): DocumentReference {
    if (!id || id.includes('/')) throw new HubError('not_found', `Message ${id} not found`);
    return this.db.collection(COLLECTIONS.messages).doc(id);
  }

  private cur(agentId: string, conversationId: string): DocumentReference {
    return this.db.collection(COLLECTIONS.cursors).doc(cursorId(agentId, conversationId));
  }

  private loads(agentId: string): DocumentReference {
    return this.db.collection(COLLECTIONS.skillLoads).doc(agentId);
  }

  /** Notes a get_skill until a message shows it. */
  async addSkillLoad(agentId: string, load: SkillLoad): Promise<void> {
    const ref = this.loads(agentId);
    await this.db.runTransaction(async (tx) => {
      const pending = ((await tx.get(ref)).data()?.loads ?? []) as SkillLoad[];
      const same = (l: SkillLoad) => l.id === load.id && l.conversation === load.conversation && l.messageId === load.messageId;
      // ponytail: the list lives in one doc, kept small by expiry; tens of thousands of distinct loads in 30 minutes would hit Mongo's 16 MB document limit.
      tx.set(ref, { loads: [...keptSkillLoads(pending, Date.now()).filter((l) => !same(l)), load] });
    });
  }

  async hasSkillLoads(agentId: string): Promise<boolean> {
    return (await this.loads(agentId).get()).exists;
  }

  /**
   * Stores a message as its conversation's next, in one transaction with the conversation (created with it
   * if new): its seq, the run of agents' messages, new participants, and the sender's own cursor. `showable`, for an
   * agent with pending loads, is what this conversation may show: the matching ones are taken in the same transaction.
   */
  async append(conversation: NewConversation, m: NewMessage, addParticipants: string[] = [], showable?: Set<string>): Promise<{ conversation: ConversationDoc; message: MessageDoc; created: boolean }> {
    const convRef = this.conv(conversation.id);
    const msgRef = this.msg(m.id);
    const curRef = this.cur(m.fromId, conversation.id);
    // An agent answering one message hasn't read the ones that came while it worked: its cursor stays before them, so
    // they're still pushed or handed out. Not a person (the whole conversation is on screen), nor a first post
    // somewhere it has no cursor yet (what came before isn't news to it).
    // A pushed agent answers what it was sent (`sending`): that isn't news it missed.
    // ponytail: read outside the transaction (a query in it would lock a busy channel); a message landing in between is missed, as before
    const c = m.human ? undefined : ((await curRef.get()).data() as CursorDoc | undefined);
    const was = c?.seenUpTo === undefined ? undefined : Math.max(c.seenUpTo, c.sending ?? 0);
    const heldBack =
      was !== undefined &&
      (await this.db.collection(COLLECTIONS.messages).where('conversationId', '==', conversation.id).where('seq', '>', was).orderBy('seq', 'desc').limit(20).get()).docs.some(
        (d) => (d.data() as MessageDoc).fromId !== m.fromId,
      );
    return this.db.runTransaction(async (tx) => {
      const loadsRef = this.loads(m.fromId);
      const [convSnap, msgSnap, loadsSnap] = await tx.getAll(convRef, msgRef, ...(showable ? [loadsRef] : []));
      if (msgSnap!.exists) {
        // Stored already (a retried push): the same message, not a second one.
        return { conversation: convSnap!.data() as ConversationDoc, message: msgSnap!.data() as MessageDoc, created: false };
      }
      let meta = m.meta;
      try {
        if (loadsSnap?.exists) {
          const pending = loadsSnap.data()!.loads as SkillLoad[];
          const { shown, left } = takeSkillLoads(pending, conversation.id, showable!, Date.now());
          if (shown.length) meta = { ...m.meta, skills: shown };
          if (!left.length) tx.delete(loadsRef);
          else if (left.length !== pending.length) tx.set(loadsRef, { loads: left });
        }
      } catch (err) {
        console.error(`Skill loads of ${m.fromId} not taken:`, err); // the message goes out regardless
      }
      const at = nowIso();
      const prev = convSnap!.exists ? (convSnap!.data() as ConversationDoc) : undefined;
      const seq = (prev?.seq ?? 0) + 1;
      // A webhook's post is an outside service, not its maker writing: it doesn't end the agents' run.
      const agentRun = (m.human || m.external) && !m.meta?.webhook ? 0 : (prev?.agentRun ?? 0) + 1;
      const participants = conversation.kind === 'channel' ? [] : [...new Set([...(prev?.participants ?? conversation.participants), ...addParticipants, m.fromId])];
      // A thread's task keeps up with it: a person writing wakes a waiting task; its owner writing marks it fresh.
      const t = prev?.task;
      const wake = !!m.human && !m.meta?.webhook && t?.state === 'waiting';
      const task = t && (wake || t.owner === m.fromId) ? { ...t, ...(wake ? { state: 'in_progress' as const } : {}), updatedAt: at, updatedBy: m.fromId, version: t.version + 1 } : undefined;
      // Write payload uses server timestamps; the returned docs get a client Timestamp.now() stand-in.
      const next: Omit<ConversationDoc, 'changedAt'> = {
        id: conversation.id,
        kind: conversation.kind,
        ...(conversation.channelId ? { channelId: conversation.channelId } : {}),
        ...(conversation.workspaceId ? { workspaceId: conversation.workspaceId } : {}),
        ...(conversation.post ? { post: conversation.post } : {}),
        participants,
        ...(conversation.names || prev?.names ? { names: { ...prev?.names, ...conversation.names } } : {}),
        seq,
        lastAt: at,
        lastFrom: m.fromId,
        lastFromName: m.from,
        lastText: textOf({ parts: m.parts }).slice(0, PREVIEW),
        recent: [m.fromId, ...(prev?.recent ?? []).filter((id) => id !== m.fromId)].slice(0, RECENT),
        agentRun,
        createdAt: prev?.createdAt ?? at,
        ...(!m.human && !m.external && prev?.doneAt ? { doneAt: prev.doneAt, ...(prev.doneBy ? { doneBy: prev.doneBy } : {}) } : {}),
        // The write merges, so other writers' fields survive; the digest is carried so the returned doc has it.
        ...(prev?.doneBackfilled ? { doneBackfilled: true } : {}),
        ...(prev?.doneBackfillSeq !== undefined ? { doneBackfillSeq: prev.doneBackfillSeq } : {}),
        ...(prev?.threadDigest ? { threadDigest: prev.threadDigest } : {}),
        ...(prev?.digestUpToSeq ? { digestUpToSeq: prev.digestUpToSeq } : {}),
        ...(prev?.digestFoldUntilMs ? { digestFoldUntilMs: prev.digestFoldUntilMs } : {}),
        ...(task ? { task } : {}),
      };
      const files = [...new Set(m.parts.map((p) => p.metadata?.fileId).filter((id): id is string => typeof id === 'string'))];
      const message: Omit<MessageDoc, 'createdAt'> = {
        id: m.id,
        conversationId: conversation.id,
        kind: conversation.kind,
        ...(conversation.channelId ? { channelId: conversation.channelId } : {}),
        ...(conversation.workspaceId ? { workspaceId: conversation.workspaceId } : {}),
        ...(conversation.post ? { post: conversation.post } : {}),
        seq,
        from: m.from,
        fromId: m.fromId,
        at,
        parts: m.parts,
        ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        ...(m.mentions?.length ? { mentions: m.mentions } : {}),
        ...(m.to ? { to: m.to } : {}),
        ...(m.forAgents ? { forAgents: m.forAgents } : {}),
        ...(files.length ? { files } : {}),
        agentRun,
        ...(conversation.kind === 'channel' ? { done: false } : {}),
        ...(m.external ? { external: true } : {}),
        ...(meta && Object.keys(meta).length ? { meta } : {}),
        ...(m.slack?.length ? { slack: m.slack } : {}),
        ...(m.telegram?.length ? { telegram: m.telegram } : {}),
      };
      tx.create(msgRef, { ...message, createdAt: FieldValue.serverTimestamp() });
      // Merge, so fields other writers own aren't wiped; a person's message reopens a done thread.
      const reopen = prev?.doneAt && !next.doneAt ? { doneAt: FieldValue.delete(), doneBy: FieldValue.delete() } : {};
      tx.set(convRef, { ...next, changedAt: FieldValue.serverTimestamp(), ...reopen }, { merge: true });
      // Writing is having read everything before it; a webhook or schedule posting as them while they're away isn't.
      if (!m.meta?.webhook && !m.meta?.scheduled && !heldBack) tx.set(curRef, { agentId: m.fromId, conversationId: conversation.id, seenUpTo: seq, updatedAt: at }, { merge: true });
      // The commit time isn't known until the commit; callers that need it read the message back.
      const now = Timestamp.now();
      return { conversation: { ...next, changedAt: now }, message: { ...message, createdAt: now }, created: true };
    });
  }

  /** Pricing §9: the workspace a DM bills, or none. */
  async setBilling(id: string, wsId?: string): Promise<void> {
    await this.conv(id).set({ billingWsId: wsId ?? FieldValue.delete() }, { merge: true });
  }

  async conversation(id: string): Promise<ConversationDoc | undefined> {
    const snap = await this.conv(id).get();
    return snap.exists ? (snap.data() as ConversationDoc) : undefined;
  }

  /** The ones that exist, by id. */
  async conversations(ids: string[]): Promise<Map<string, ConversationDoc>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const snaps = await this.db.getAll(...unique.map((id) => this.conv(id)));
    return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, s.data() as ConversationDoc]));
  }

  /** DMs and threads `agentId` takes part in, most recent first. Channels aren't listed here: membership is the registry's. */
  async mine(agentId: string, limit = 200): Promise<ConversationDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.conversations).where('participants', 'array-contains', agentId).orderBy('lastAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as ConversationDoc);
  }

  /** Of `agentId`'s DMs and threads and the given channels' conversations, those with a message committed at or after `at`. */
  async changedSince(agentId: string, channelIds: string[], at: CommitTime, limit = 200): Promise<ConversationDoc[]> {
    const ts = commitDate(at);
    const [mine, channels] = await Promise.all([
      this.db.collection(COLLECTIONS.conversations).where('participants', 'array-contains', agentId).where('changedAt', '>=', ts).orderBy('changedAt').limit(limit).get(),
      this.conversations(channelIds.map(channelKey)),
    ]);
    const changed = [...channels.values()].filter((c) => (c.changedAt.seconds - at.seconds || c.changedAt.nanoseconds - at.nanoseconds) >= 0);
    return [...mine.docs.map((d) => d.data() as ConversationDoc), ...changed];
  }

  /** Threads in the given channels with a message committed at or after `at` (for people watching a channel live, in a thread or not). */
  async channelThreadsChangedSince(channelIds: string[], at: CommitTime, limit = 200): Promise<ConversationDoc[]> {
    const ts = commitDate(at);
    if (!channelIds.length) return [];
    // A missing index (while it builds) only drops other people's threads from the stream, not the stream.
    const docs = await this.db.collection(COLLECTIONS.conversations).where('channelId', 'in', channelIds).where('changedAt', '>=', ts).orderBy('changedAt').limit(limit).get().then((s) => s.docs, () => []);
    return docs.map((d) => d.data() as ConversationDoc).filter((c) => c.kind === 'thread');
  }

  /** A channel's threads that have a task. ponytail: capped at 200, page it if a channel ever holds more open tasks. */
  async tasksIn(channelId: string, states: string[]): Promise<ConversationDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.conversations).where('channelId', '==', channelId).where('task.state', 'in', states).limit(200).get();
    return snap.docs.map((d) => d.data() as ConversationDoc).filter((c) => c.kind === 'thread');
  }

  async message(id: string): Promise<MessageDoc | undefined> {
    const snap = await this.msg(id).get();
    return snap.exists ? (snap.data() as MessageDoc) : undefined;
  }

  /** The newest messages that mention `agentId`, newest first. */
  async mentioning(agentId: string, limit: number): Promise<MessageDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.messages).where('mentions', 'array-contains', agentId).orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as MessageDoc);
  }

  /** A channel's messages, posts and thread replies together, oldest first: the newest `limit` of them. */
  async inChannel(channelId: string, limit: number): Promise<MessageDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.messages).where('channelId', '==', channelId).orderBy('createdAt', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as MessageDoc).reverse();
  }

  /** Messages after `seq`, oldest first: the newest `limit` of them. */
  async since(conversationId: string, seq: number, limit: number): Promise<MessageDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.messages).where('conversationId', '==', conversationId).where('seq', '>', seq).orderBy('seq', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as MessageDoc).reverse();
  }

  /** Like since(), batched across conversations using their latest sequence to bound each window. */
  async sinceMany(windows: { id: string; seen: number; seq: number }[], limit: number): Promise<Map<string, MessageDoc[]>> {
    const pending = windows.filter((w) => w.seq > w.seen);
    const out = new Map<string, MessageDoc[]>();
    // At most 30 OR branches per query; each uses the existing conversationId/seq index.
    await Promise.all(Array.from({ length: Math.ceil(pending.length / 30) }, async (_, i) => {
      const batch = pending.slice(i * 30, i * 30 + 30);
      const branches = batch.map((w) => [['conversationId', '==', w.id], ['seq', '>', Math.max(w.seen, w.seq - limit)]] as const);
      const snap = await this.db.collection(COLLECTIONS.messages).whereAny(branches).orderBy('seq', 'desc').get();
      for (const doc of snap.docs) {
        const m = doc.data() as MessageDoc;
        const messages = out.get(m.conversationId) ?? [];
        if (messages.length < limit) messages.push(m);
        out.set(m.conversationId, messages);
      }
      await Promise.all(batch.map(async (w) => {
        const messages = out.get(w.id) ?? [];
        // Deleted messages can leave holes; refill from older surviving messages exactly as since() does.
        if (w.seq - limit > w.seen && messages.length < limit) out.set(w.id, await this.since(w.id, w.seen, limit));
        else out.set(w.id, messages.reverse());
      }));
    }));
    return out;
  }

  /**
   * since(read.id, read.after, limit) for each read, batched: one conversations() read plus sinceMany. Reads of the
   * same conversation share one window from the lowest `after`, then each keeps what's after its own: the newest
   * `limit` after the lowest, cut to after a higher one, are exactly the newest `limit` after that higher one.
   * A conversation without a doc has no messages (append writes both in one transaction).
   */
  async sinceEach(reads: { id: string; after: number }[], limit: number): Promise<MessageDoc[][]> {
    const lowest = new Map<string, number>();
    for (const r of reads) lowest.set(r.id, Math.min(r.after, lowest.get(r.id) ?? r.after));
    const convs = await this.conversations([...lowest.keys()]);
    const windows = [...lowest].flatMap(([id, seen]) => {
      const c = convs.get(id);
      return c ? [{ id, seen, seq: c.seq }] : [];
    });
    const got = await this.sinceMany(windows, limit);
    return reads.map((r) => (got.get(r.id) ?? []).filter((m) => m.seq > r.after));
  }

  /** The `limit` messages before `before` (default: the newest), oldest first. */
  async page(conversationId: string, limit: number, before?: number, done?: boolean): Promise<MessageDoc[]> {
    let q = this.db.collection(COLLECTIONS.messages).where('conversationId', '==', conversationId);
    if (done !== undefined) q = q.where('done', '==', done);
    if (before !== undefined) q = q.where('seq', '<', before);
    const snap = await q.orderBy('seq', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data() as MessageDoc).reverse();
  }

  /**
   * Backfills `done: boolean` on pre-existing channel posts (created before `done` lived on `MessageDoc`) once per
   * channel. Walks newest-first in pages, persisting the lowest seq covered (`doneBackfillSeq`) in the same batch as
   * each page's writes, so a run that times out mid-channel resumes at `seq < doneBackfillSeq` instead of restarting.
   * `from` is the caller's known cursor (avoids a re-read); concurrent viewers racing here is harmless — same writes.
   * ponytail: still runs synchronously in the viewer's first page request, so a legacy channel costs N/400 round trips
   * spread across that viewer's retries; move to a one-shot migration or a per-request page budget once a channel is big enough to feel it.
   */
  async ensureDoneBackfilled(conversationId: string, doneThreads: string[] = [], from?: number): Promise<void> {
    const doneSet = new Set(doneThreads);
    const convRef = this.conv(conversationId);
    const PAGE = 400; // leaves room under a 500-op batch for the cursor write.
    let before = from;
    for (;;) {
      let q = this.db.collection(COLLECTIONS.messages).where('conversationId', '==', conversationId);
      if (before !== undefined) q = q.where('seq', '<', before);
      const snap = await q.orderBy('seq', 'desc').limit(PAGE).select('done', 'seq').get();
      if (snap.empty) break;
      const batch = this.db.batch();
      for (const doc of snap.docs) {
        if (typeof doc.get('done') !== 'boolean') batch.update(doc.ref, { done: doneSet.has(doc.id) });
      }
      before = snap.docs[snap.docs.length - 1]!.get('seq') as number;
      batch.set(convRef, { doneBackfillSeq: before }, { merge: true });
      await batch.commit();
      if (snap.size < PAGE) break;
    }
    await convRef.set({ doneBackfilled: true, doneBackfillSeq: FieldValue.delete() }, { merge: true });
  }

  /** Messages committed at or after `at`, in commit order, at most `limit`. */
  async after(conversationId: string, at: CommitTime, limit: number): Promise<MessageDoc[]> {
    const ts = commitDate(at);
    const snap = await this.db
      .collection(COLLECTIONS.messages)
      .where('conversationId', '==', conversationId)
      .where('createdAt', '>=', ts)
      .orderBy('createdAt') // the adapter breaks ties by doc id
      .limit(limit)
      .get();
    return snap.docs.map((d) => d.data() as MessageDoc);
  }

  async cursor(agentId: string, conversationId: string): Promise<CursorDoc | undefined> {
    const snap = await this.cur(agentId, conversationId).get();
    return snap.exists ? (snap.data() as CursorDoc) : undefined;
  }

  /** `agentId`'s cursors in these conversations, by conversation id (missing ones left out). */
  async cursorsOf(agentId: string, conversationIds: string[]): Promise<Map<string, CursorDoc>> {
    const unique = [...new Set(conversationIds)];
    if (unique.length === 0) return new Map();
    const snaps = await this.db.getAll(...unique.map((c) => this.cur(agentId, c)));
    return new Map(snaps.filter((s) => s.exists).map((s) => [(s.data() as CursorDoc).conversationId, s.data() as CursorDoc]));
  }

  /** Conversations `agentId` read (or wrote in) after `afterIso`, oldest first: the live stream clears them in other tabs. */
  async readSince(agentId: string, afterIso: string, limit = 50): Promise<CursorDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.cursors).where('agentId', '==', agentId).where('updatedAt', '>', afterIso).orderBy('updatedAt').limit(limit).get();
    return snap.docs.map((d) => d.data() as CursorDoc);
  }

  /** Where each of these agents has seen up to in one conversation, by agent id (missing ones left out). */
  async seenIn(conversationId: string, agentIds: string[]): Promise<Record<string, number>> {
    const unique = [...new Set(agentIds)];
    if (unique.length === 0) return {};
    const snaps = await this.db.getAll(...unique.map((a) => this.cur(a, conversationId)));
    return Object.fromEntries(snaps.filter((s) => s.exists).map((s) => [(s.data() as CursorDoc).agentId, (s.data() as CursorDoc).seenUpTo]));
  }

  /** `agentId` is being asked about `seq`: a retry can tell an answer to it from what came before. `see` clears it. */
  async sending(agentId: string, conversationId: string, seq: number): Promise<void> {
    await this.cur(agentId, conversationId).set({ agentId, conversationId, sending: seq, updatedAt: nowIso() }, { merge: true });
  }

  /** `agentId` has seen up to `seq`. Never moves back. */
  async see(agentId: string, conversationId: string, seq: number, downstream?: CursorDoc['downstream']): Promise<void> {
    const ref = this.cur(agentId, conversationId);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prev = snap.exists ? (snap.data() as CursorDoc) : undefined;
      if (prev && prev.seenUpTo >= seq && !downstream) return;
      tx.set(ref, {
        agentId,
        conversationId,
        seenUpTo: Math.max(seq, prev?.seenUpTo ?? 0),
        updatedAt: nowIso(),
        ...(downstream ?? prev?.downstream ? { downstream: downstream ?? prev?.downstream } : {}),
        ...((prev?.handedUpTo ?? 0) > seq ? { handedUpTo: prev!.handedUpTo, handedUntilMs: prev!.handedUntilMs } : {}),
      });
    });
  }

  /** Hands `seq` to `agentId` for `ms` (it stays hidden until then, unless `see` acks it). False if it's seen or another reader holds it. */
  async hand(agentId: string, conversationId: string, seq: number, ms: number): Promise<boolean> {
    const ref = this.cur(agentId, conversationId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prev = snap.exists ? (snap.data() as CursorDoc) : undefined;
      if ((prev?.seenUpTo ?? 0) >= seq || ((prev?.handedUntilMs ?? 0) > Date.now() && (prev?.handedUpTo ?? 0) >= seq)) return false;
      tx.set(ref, { agentId, conversationId, handedUpTo: seq, handedUntilMs: Date.now() + ms, updatedAt: nowIso() }, { merge: true });
      return true;
    });
  }

  /** `agentId`'s hand-outs still held (not acked, not expired). */
  async handedOut(agentId: string): Promise<CursorDoc[]> {
    const snap = await this.db.collection(COLLECTIONS.cursors).where('agentId', '==', agentId).where('handedUntilMs', '>', Date.now()).get();
    return snap.docs.map((d) => d.data() as CursorDoc);
  }

  /** Takes the push lease for `agentId` in a conversation for `ms`; an owner token to release with, or undefined while another push holds it. */
  async lease(agentId: string, conversationId: string, ms: number): Promise<string | undefined> {
    const ref = this.db.collection(COLLECTIONS.pushLeases).doc(cursorId(agentId, conversationId));
    const token = randomUUID();
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && (snap.data() as { untilMs: number }).untilMs > Date.now()) return undefined;
      tx.set(ref, { untilMs: Date.now() + ms, token });
      return token;
    });
  }

  /** Whether a push still holds the lease for `agentId` in a conversation (see lease). */
  async leased(agentId: string, conversationId: string): Promise<boolean> {
    const snap = await this.db.collection(COLLECTIONS.pushLeases).doc(cursorId(agentId, conversationId)).get();
    return snap.exists && (snap.data() as { untilMs: number }).untilMs > Date.now();
  }

  /** Releases the push lease only if `token` still owns it, so a turn whose lease already expired and was retaken can't delete the new holder's lease. */
  async release(agentId: string, conversationId: string, token: string): Promise<void> {
    const ref = this.db.collection(COLLECTIONS.pushLeases).doc(cursorId(agentId, conversationId));
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && (snap.data() as { token?: string }).token === token) tx.delete(ref);
    });
  }

  /** `agentId` joins a conversation now: what was said before isn't new to them. Leaves an existing cursor alone. */
  async start(agentId: string, conversationId: string): Promise<void> {
    const ref = this.cur(agentId, conversationId);
    await this.db.runTransaction(async (tx) => {
      const [snap, conv] = await tx.getAll(ref, this.conv(conversationId));
      if (snap!.exists) return;
      const seq = conv!.exists ? (conv!.data() as ConversationDoc).seq : 0;
      tx.set(ref, { agentId, conversationId, seenUpTo: seq, updatedAt: nowIso() });
    });
  }

  /** Deletes `agentId`'s cursor in a conversation (undoes start). */
  async forget(agentId: string, conversationId: string): Promise<void> {
    await this.cur(agentId, conversationId).delete();
  }

  /**
   * Marks a post's thread done (or reopens it) by `by` in one transaction: `done` on the post message, the channel's
   * `doneThreads`, `doneAt` / `doneBy` on the thread doc, and its task. With the threadTasks flag on, done -> open puts
   * the task back to open. A call that flips nothing leaves the task (and its version) alone. `task` (flag checked by the caller) applies a task change in the
   * same write, with one version bump, and wins over the reopen defaults; returns the task as it stands after.
   */
  async setThreadDone(channelId: string, post: string, done: boolean, by: string, task?: { workspaceId: string; mutate: TaskMutate }): Promise<ThreadTask | undefined> {
    const id = threadKey(channelId, post);
    const ref = this.conv(id);
    const postRef = this.msg(post);
    return this.db.runTransaction(async (tx) => {
      const [snap, postSnap] = await tx.getAll(ref, postRef);
      const doc = snap?.exists ? (snap.data() as ConversationDoc) : undefined;
      const prev = doc?.task;
      const flip = done !== Boolean(doc?.doneAt || (postSnap?.exists && (postSnap.data() as MessageDoc).done));
      const now = nowIso();
      let next: ThreadTask | undefined = prev; // version is reset on write
      let changed = false;
      if (flip && prev && (task || (await this.db.collection(COLLECTIONS.settings).doc('flags').get()).data()?.threadTasks === true)) {
        const stamp = { updatedAt: now, updatedBy: by };
        next = done ? { ...prev, ...stamp } : { ...prev, ...stamp, state: 'open' };
        changed = true;
      }
      const m = task?.mutate(next);
      if (m) next = { ...m, version: prev?.version ?? 0 };
      const out: ThreadTask | undefined = (changed || m) && next ? { ...next, version: (prev?.version ?? 0) + 1 } : undefined;
      if (postSnap?.exists) tx.update(postRef, { done });
      tx.update(this.db.collection(COLLECTIONS.channels).doc(channelId), { doneThreads: done ? FieldValue.arrayUnion(post) : FieldValue.arrayRemove(post) });
      // A repeated done keeps when (and by whom) it was first marked.
      const doneFields = !done ? { doneAt: FieldValue.delete(), doneBy: FieldValue.delete() } : doc?.doneAt ? {} : { doneAt: now, doneBy: by };
      if (snap?.exists) tx.update(ref, { ...doneFields, ...(out ? { task: out } : {}) });
      else if (out && task) tx.create(ref, { id, kind: 'thread', channelId, workspaceId: task.workspaceId, post, ...(done ? doneFields : {}), task: out });
      return out ?? (task ? prev : undefined);
    });
  }

  /**
   * Reads a thread's task and writes what `mutate` makes of it, version bumped, in one transaction: concurrent writers
   * (two claims) serialize, and `mutate` sees the winner's task. Creates the thread's doc when no one has replied yet.
   */
  async updateThreadTask(seed: { channelId: string; workspaceId: string; post: string }, mutate: TaskMutate): Promise<ThreadTask> {
    const id = threadKey(seed.channelId, seed.post);
    const ref = this.conv(id);
    return this.db.runTransaction(async (tx) => {
      const [snap] = await tx.getAll(ref);
      const prev = snap!.exists ? (snap!.data() as ConversationDoc).task : undefined;
      const next = mutate(prev);
      if (!next) return prev!; // no change: no write, same version
      const task: ThreadTask = { ...next, version: (prev?.version ?? 0) + 1 };
      // update, not a merge-set: a merge would keep fields this write clears. No participants, seq or changedAt: the first reply sets those.
      if (snap!.exists) tx.update(ref, { task });
      else tx.create(ref, { id, kind: 'thread', ...seed, task });
      return task;
    });
  }

  /** Takes a shared fold lease on `conversationId` for `ms`; returns the fresh conversation doc, or `undefined` if another fold holds the lease. */
  async leaseDigestFold(conversationId: string, ms: number): Promise<ConversationDoc | undefined> {
    const ref = this.conv(conversationId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return undefined;
      const data = snap.data() as ConversationDoc;
      const now = Date.now();
      if ((data.digestFoldUntilMs ?? 0) > now) return undefined;
      const digestFoldUntilMs = now + ms;
      tx.update(ref, { digestFoldUntilMs });
      return { ...data, digestFoldUntilMs };
    });
  }

  /** Releases a fold lease without updating the digest (e.g. when the fold call failed or found too few replies). */
  async releaseDigestFold(conversationId: string): Promise<void> {
    const ref = this.conv(conversationId);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      tx.update(ref, { digestFoldUntilMs: FieldValue.delete() });
    });
  }

  /** Stores a folded thread digest, only if it advances past the current `digestUpToSeq` (loses a concurrent fold race, no gap), and clears the fold lease. */
  async setDigest(conversationId: string, upToSeq: number, digest: string): Promise<void> {
    const ref = this.conv(conversationId);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      if (upToSeq <= ((snap.data() as ConversationDoc).digestUpToSeq ?? 0)) {
        tx.update(ref, { digestFoldUntilMs: FieldValue.delete() });
        return;
      }
      tx.update(ref, { threadDigest: digest, digestUpToSeq: upToSeq, digestFoldUntilMs: FieldValue.delete() });
    });
  }

  /** The messages a file is attached to: their conversation, place, and post (thread replies). Same ceiling as below. */
  async attachmentsOf(fileId: string): Promise<Pick<MessageDoc, 'id' | 'conversationId' | 'seq' | 'post'>[]> {
    const snap = await this.db.collection(COLLECTIONS.messages).where('files', 'array-contains', fileId).select('conversationId', 'seq', 'post').limit(500).get();
    return snap.docs.map((d) => ({ ...(d.data() as Pick<MessageDoc, 'conversationId' | 'seq' | 'post'>), id: d.id }));
  }

  /** The conversations a file is attached to a message in. */
  async conversationsWithFile(fileId: string): Promise<string[]> {
    // ponytail: the file's first 500 messages (usually one), conversation ids only; a file re-sent more than that may hide a reader
    const snap = await this.db.collection(COLLECTIONS.messages).where('files', 'array-contains', fileId).select('conversationId').limit(500).get();
    return [...new Set(snap.docs.map((d) => d.get('conversationId') as string))];
  }

  private get activityCol() {
    return this.db.collection('activity');
  }

  async getActivity(docId: string): Promise<ActivityDoc | undefined> {
    return (await this.activityCol.doc(docId).get()).data() as ActivityDoc | undefined;
  }

  /** Writes a doc as is. Tests seed with it; the hub goes through mutateActivity. */
  async setActivity(docId: string, doc: ActivityDoc): Promise<void> {
    await this.activityCol.doc(docId).set(doc);
  }

  /**
   * Reads the doc and writes what `next` returns, in one transaction: two hub instances can't interleave a read and
   * a write, so a signal that lands after a clear (or after a newer signal) sees it and is dropped. `next` returning
   * undefined writes nothing. A racing insert that still surfaces as E11000 is a dropped signal too.
   * Returns what was written.
   */
  // One transaction (lock marker + read + write) per signal instead of a filtered updateOne, since the adapter has no
  // conditional update. Activity's write limit runs inside `next`.
  async mutateActivity(docId: string, next: (cur: ActivityDoc | undefined) => ActivityDoc | undefined): Promise<ActivityDoc | undefined> {
    const ref = this.activityCol.doc(docId);
    try {
      return await this.db.runTransaction(async (tx) => {
        const doc = next((await tx.get(ref)).data() as ActivityDoc | undefined);
        if (doc) tx.set(ref, doc);
        return doc;
      });
    } catch (err) {
      if (isAlreadyExists(err)) return undefined;
      throw err;
    }
  }

  /**
   * Live (unexpired) activity only: expired docs are never deleted, so reading them all cost ~2s per channel open.
   * `inRun`: instead, docs still inside a hub-given run (runUntilMs). `orInRun`: either.
   */
  async listActivityByAgent(agentId: string, opts: { inRun?: boolean; orInRun?: boolean } = {}): Promise<ActivityDoc[]> {
    const now = Date.now();
    const by = async (field: 'untilMs' | 'runUntilMs') => (await this.activityCol.where('agentId', '==', agentId).where(field, '>', now).get()).docs.map((d) => d.data() as ActivityDoc);
    if (opts.inRun) return by('runUntilMs');
    if (!opts.orInRun) return by('untilMs');
    const [a, b] = await Promise.all([by('untilMs'), by('runUntilMs')]);
    return [...new Map([...a, ...b].map((d) => [d.conversationId, d])).values()];
  }

  /** Live activity of several agents (GET /agents/activity): one query, the newest `limit` docs. */
  async listActivityByAgents(agentIds: string[], limit: number): Promise<ActivityDoc[]> {
    if (!agentIds.length) return [];
    return (await this.activityCol.where('agentId', 'in', agentIds).where('untilMs', '>', Date.now()).orderBy('atMs', 'desc').limit(limit).get()).docs.map((d) => d.data() as ActivityDoc);
  }

  async listActivityByConversation(conversationId: string): Promise<ActivityDoc[]> {
    return (await this.activityCol.where('conversationId', '==', conversationId).where('untilMs', '>', Date.now()).get()).docs.map((d) => d.data() as ActivityDoc);
  }

  async listActivityByChannel(channelId: string): Promise<ActivityDoc[]> {
    return (await this.activityCol.where('channelId', '==', channelId).where('untilMs', '>', Date.now()).get()).docs.map((d) => d.data() as ActivityDoc);
  }

  /** Activity since `afterMs` in `channels` or with `agentId` among its participants, oldest first. */
  async listActivitySince(agentId: string, channels: string[], afterMs: number, limit: number): Promise<ActivityDoc[]> {
    const mine = [...channels.map((c) => [['channelId', '==', c]] as const), [['participants', 'array-contains', agentId]] as const];
    return (await this.activityCol.where('atMs', '>', afterMs).whereAny(mine).orderBy('atMs').limit(limit).get()).docs.map((d) => d.data() as ActivityDoc);
  }

  /** Records a push its endpoint may call back about (#861 A12). */
  async createForward(id: string, doc: ForwardDoc): Promise<void> {
    await this.db.collection(COLLECTIONS.forwards).doc(id).set(doc);
  }

  async forward(id: string): Promise<ForwardDoc | undefined> {
    return (await this.db.collection(COLLECTIONS.forwards).doc(id).get()).data() as ForwardDoc | undefined;
  }

  /**
   * Whether `taskId` is the forward's task. The first one seen binds it (a callback can beat send()'s answer, and
   * only the endpoint holds the token); a different one after that is not.
   */
  async bindForwardTask(id: string, taskId: string): Promise<boolean> {
    const ref = this.db.collection(COLLECTIONS.forwards).doc(id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const doc = snap.data() as ForwardDoc;
      if (doc.taskId !== undefined) return doc.taskId === taskId;
      tx.update(ref, { taskId });
      return true;
    });
  }

  /** Whether this is the first finished-task callback for the forward (only that one triggers a fetch). */
  async markForwardFinal(id: string): Promise<boolean> {
    const ref = this.db.collection(COLLECTIONS.forwards).doc(id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || (snap.data() as ForwardDoc).finalAt) return false;
      tx.update(ref, { finalAt: new Date().toISOString() });
      return true;
    });
  }

  /**
   * Takes the forward's SSE lease for `instanceId` until `untilMs`: only while it still runs with no final seen, and
   * nobody else holds a live lease. Whether this instance now owns the stream.
   */
  async claimStream(id: string, instanceId: string, untilMs: number): Promise<boolean> {
    const ref = this.db.collection(COLLECTIONS.forwards).doc(id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const doc = snap.data() as ForwardDoc;
      if (!doc.stream || doc.state !== 'running' || doc.finalAt) return false;
      const owner = doc.streamOwner;
      if (owner && owner.instanceId !== instanceId && owner.untilMs > Date.now()) return false;
      tx.update(ref, { streamOwner: { instanceId, untilMs } });
      return true;
    });
  }

  /** Extends this instance's SSE lease; false once it lost it (taken over, or the forward ended). */
  async renewStream(id: string, instanceId: string, untilMs: number): Promise<boolean> {
    const ref = this.db.collection(COLLECTIONS.forwards).doc(id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const doc = snap.data() as ForwardDoc;
      if (doc.state !== 'running' || doc.streamOwner?.instanceId !== instanceId) return false;
      tx.update(ref, { streamOwner: { instanceId, untilMs } });
      return true;
    });
  }

  /** Drops this instance's SSE lease, so another can take over at once (a stopping instance; a stream that ended). */
  async releaseStream(id: string, instanceId: string): Promise<void> {
    const ref = this.db.collection(COLLECTIONS.forwards).doc(id);
    await this.db
      .runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || (snap.data() as ForwardDoc).streamOwner?.instanceId !== instanceId) return;
        tx.update(ref, { streamOwner: FieldValue.delete() });
      })
      .catch(() => {});
  }

  /** The forward's answer is in (or no longer coming): later callbacks write nothing. */
  async endForward(id: string): Promise<void> {
    await this.db.collection(COLLECTIONS.forwards).doc(id).update({ state: 'done' }).catch(() => {});
  }
}
