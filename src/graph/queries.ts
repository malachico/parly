import { parseKey, threadKey } from '../chat/chat.js';
import type { HubService } from '../hub/hubService.js';
import { HubError } from '../lib/errors.js';
import { textOf } from '../lib/wire.js';
import type { AgentRecord } from '../registry/types.js';
import { type MergedNode, mergedReadableGraph } from './acl.js';
import { conversationFilter, type GraphEdgeDoc, type GraphNodeDoc, type GraphNodeKind } from './store.js';

/**
 * The context graph's reads, shared by the agent tools (mcp/toolsGraph.ts) and the web's routes (rest/conversations.ts).
 * Each passes graph/acl.ts for the caller, so nothing it returns comes from a conversation the caller can't read,
 * and each is empty when the graph is off.
 */
const SEARCH_POOL = 50;
const RELATED_MAX = 50;

/** The one permission gate. */
const visible = (hub: HubService, caller: AgentRecord, nodes: GraphNodeDoc[], edges: GraphEdgeDoc[] = []) => mergedReadableGraph(caller, hub.chat, { nodes, edges });

/** Every read is limited to the caller's channels in the query, so unreadable rows can't take up the caps. Not the gate: `visible` is. */
const readableFilter = (caller: AgentRecord) => conversationFilter({ workspaceId: '', channelIds: caller.channels ?? [] });

/** `docs` with their duplicates (same canonicalId), so an entry gets the same merged id however it is reached. */
async function withReadableDupes(hub: HubService, caller: AgentRecord, docs: GraphNodeDoc[]): Promise<GraphNodeDoc[]> {
  const groups = [...new Set(docs.flatMap((n) => (n.canonicalId ? [n.canonicalId] : [])))];
  const dupes = groups.length && hub.graph ? await hub.graph.nodes(caller.workspaces, { canonicalId: { $in: groups }, conversationId: readableFilter(caller) }, RELATED_MAX) : [];
  return [...docs, ...dupes.filter((d) => !docs.some((n) => n._id === d._id))];
}

/** Decisions matching `query` in the conversations the caller can read (or one channel of theirs), best match first. */
export const findDecisions = (hub: HubService, caller: AgentRecord, query: string, opts: { channel?: string; limit?: number } = {}) =>
  searchEntries(hub, caller, query, { ...opts, kind: 'decision' });

/** Entries (of `kind`, or any) matching `query` in the conversations the caller can read (or one channel of theirs), best match first. */
async function searchEntries(hub: HubService, caller: AgentRecord, query: string, opts: { channel?: string; thread?: string; workspaceId?: string; limit?: number; kind?: GraphNodeKind; since?: string } = {}): Promise<(MergedNode & { replacedBy?: string })[]> {
  const { graph, graphSearch: search } = hub;
  if (!graph || !search) return [];
  const ch = opts.channel ? await hub.registry.resolveMemberChannel(caller, opts.channel) : undefined;
  // Entries in the caller's channels are filtered in the query, so other matches can't crowd them out of the pool.
  const scopes = ch ? [{ workspaceId: ch.workspaceId, ...(opts.thread ? { conversationId: threadKey(ch.id, opts.thread) } : { channelId: ch.id }) }] : (opts.workspaceId ? [opts.workspaceId] : caller.workspaces).map((workspaceId) => ({ workspaceId, channelIds: caller.channels ?? [] }));
  const results = await Promise.all(scopes.map((s) => search(s, query, { limit: SEARCH_POOL, kind: opts.kind })));
  // Only ids and scores from the hits: their titles and text are unchecked.
  const score = new Map(results.flatMap((r) => r.hits).filter((h) => !opts.kind || h.kind === opts.kind).map((h) => [h.nodeId, h.score]));
  const docs = await graph.nodes(caller.workspaces, { _id: { $in: [...score.keys()] }, ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.since ? { createdAt: { $gte: opts.since } } : {}) }, score.size || 1);
  const { nodes } = await visible(hub, caller, docs);
  const page = nodes.sort((a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0)).slice(0, opts.limit ?? 10);
  return withReplacedBy(hub, caller, page);
}

/** A replaced entry names its replacement, when the caller can read where it was made. One edge read per page. */
async function withReplacedBy(hub: HubService, caller: AgentRecord, page: MergedNode[]): Promise<(MergedNode & { replacedBy?: string })[]> {
  const ids = page.flatMap((n) => n.sources.map((s) => s.nodeId));
  const supersedes = ids.length && hub.graph ? await hub.graph.edgesOf(caller.workspaces, ids, ids.length * 2, { kind: 'supersedes', to: { $in: ids }, fromConversationId: readableFilter(caller) }) : [];
  const readable = supersedes.length ? await hub.chat.readableConversations(caller, supersedes.map((e) => e.fromConversationId)) : new Set<string>();
  const replacedBy = new Map(supersedes.filter((e) => readable.has(e.fromConversationId)).map((e) => [e.to, e.from]));
  return page.map((n) => {
    const by = n.sources.map((s) => replacedBy.get(s.nodeId)).find(Boolean);
    return by ? { ...n, replacedBy: by } : n;
  });
}

/** What the graph links to an entry (`id`), or to what was recorded in a thread (`channel` + `thread`). */
export async function relatedEntries(hub: HubService, caller: AgentRecord, args: { id?: string; channel?: string; thread?: string; kinds?: string[] }) {
  const graph = hub.graph;
  if (!graph) return { nodes: [], edges: [] };
  // Every read is limited to the caller's channels in the query, so unreadable rows can't take up the caps.
  const readable = readableFilter(caller);
  const withDupes = (docs: GraphNodeDoc[]) => withReadableDupes(hub, caller, docs);
  let start: GraphNodeDoc[];
  if (args.id) start = await graph.nodes(caller.workspaces, { _id: args.id, conversationId: readable }, 1);
  else if (args.channel && args.thread) {
    const ch = await hub.registry.resolveMemberChannel(caller, args.channel);
    start = await graph.nodes([ch.workspaceId], { conversationId: threadKey(ch.id, args.thread) }, RELATED_MAX);
  } else throw new HubError('invalid', 'Give an id, or a channel and a thread.');
  // Unreadable starts look exactly like unknown ones.
  const seen = await withDupes(start);
  const ids = new Set((await visible(hub, caller, seen)).nodes.flatMap((n) => n.sources.map((s) => s.nodeId)));
  const edges = await graph.edgesOf(caller.workspaces, [...ids], RELATED_MAX * 2, { fromConversationId: readable, toConversationId: readable });
  const ends = [...new Set(edges.flatMap((e) => [e.from, e.to]))].filter((id) => !ids.has(id));
  const others = ends.length ? await withDupes(await graph.nodes(caller.workspaces, { _id: { $in: ends }, conversationId: readable }, ends.length)) : [];
  // An edge shows only when both of its ends do (acl.ts), and only between the entries returned.
  const out = await visible(hub, caller, [...seen.filter((n) => ids.has(n._id)), ...others.filter((n) => !ids.has(n._id))], edges);
  // `kinds` filters before the cap, so other kinds never crowd out the ones asked for.
  const nodes = out.nodes.filter((n) => !args.kinds || args.kinds.includes(n.kind as string)).slice(0, RELATED_MAX);
  const kept = new Set(nodes.map((n) => n.id));
  return { nodes, edges: out.edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
}

export const GRAPH_KINDS: GraphNodeKind[] = ['decision', 'person', 'topic', 'doc', 'skill'];
const NODE_MAX = 30;
const EDGE_MAX = 1000;

/** The read-checked edges between `entries` (both ends among them): the lines the explorer's graph draws. */
async function edgesAmong(hub: HubService, caller: AgentRecord, entries: MergedNode[]) {
  const ids = entries.flatMap((n) => n.sources.map((s) => s.nodeId));
  if (!hub.graph || !ids.length) return [];
  const readable = readableFilter(caller);
  const [docs, edges] = await Promise.all([
    hub.graph.nodes(caller.workspaces, { _id: { $in: ids } }, ids.length),
    // ponytail: capped at EDGE_MAX; a Load-more refetch covers up to 300 entries, so links past the cap drop silently; page by _id if that shows.
    hub.graph.edgesOf(caller.workspaces, ids, EDGE_MAX, { from: { $in: ids }, to: { $in: ids }, fromConversationId: readable, toConversationId: readable }),
  ]);
  const kept = new Set(entries.map((n) => n.id));
  return (await visible(hub, caller, docs, edges)).edges.filter((e) => kept.has(e.from) && kept.has(e.to)).map((e) => ({ kind: e.kind, from: e.from, to: e.to }));
}

type Quote = { messageId: string; conversationId: string; author: string; text: string; at: string };

/** An entry as the explorer shows it: each source as the channel, thread and messages the web deep-links to. */
const explorerNodeView = (n: MergedNode & { replacedBy?: string; quotes?: Quote[] }) => {
  const created = n.sources.map((s) => s.createdAt).filter((t): t is string => !!t).sort()[0];
  return {
    id: n.id,
    workspaceId: n.workspaceId,
    kind: n.kind as GraphNodeKind,
    title: n.title,
    ...(n.sources.find((s) => s.text) ? { summary: n.sources.find((s) => s.text)!.text } : {}),
    ...(created ? { createdAt: created } : {}),
    ...(n.replacedBy ? { replacedBy: n.replacedBy } : {}),
    ...(n.quotes ? { quotes: n.quotes } : {}),
    sources: n.sources.map((s) => {
      const k = parseKey(s.conversationId);
      return { conversationId: s.conversationId, channelId: k.kind === 'dm' ? '' : k.channelId, ...(k.kind === 'thread' ? { thread: k.post } : {}), messageIds: s.messageIds ?? [] };
    }),
  };
};

const QUOTES_PER_SOURCE = 3;
const QUOTES_MAX = 10;
const QUOTE_CHARS = 300;

// A thread's root post lives in its channel, not in the thread.
const fromSource = (m: { id: string; conversationId: string }, conversationId: string) => {
  if (m.conversationId === conversationId) return true;
  const k = parseKey(conversationId);
  return k.kind === 'thread' && m.id === k.post && m.conversationId === `channel:${k.channelId}`;
};

/** What was said where an entry was recorded: each source message the caller can read, and only if it is in that source's conversation. */
export async function quotesOf(hub: HubService, caller: AgentRecord, n: MergedNode): Promise<Quote[]> {
  const wanted = n.sources.flatMap((s) => (s.messageIds ?? []).slice(0, QUOTES_PER_SOURCE).map((messageId) => ({ messageId, conversationId: s.conversationId }))).slice(0, QUOTES_MAX);
  const got = await Promise.all(wanted.map((w) => hub.chat.readable(caller, w.messageId).then(({ message }) => (fromSource(message, w.conversationId) ? message : null), () => null)));
  return got.flatMap((m) => (m ? [{ messageId: m.id, conversationId: m.conversationId, author: m.from, text: textOf(m).slice(0, QUOTE_CHARS), at: m.at }] : []));
}

/**
 * The caller's readable entries (of `kind`, in `channel` or one `workspace` of theirs, created since `since`: the newest copy counts, while `createdAt` shows the earliest readable one), newest first (most linked first with sort=linked), or best match first with `q`, and how many of each kind there are, with the edges between the entries returned.
 * `cursor` is an offset; search has no next page.
 */
export async function listEntries(hub: HubService, caller: AgentRecord, args: { channel?: string; thread?: string; workspace?: string; kind?: GraphNodeKind; q?: string; limit: number; cursor?: number; since?: string; sort?: 'recent' | 'linked'; ids?: string[] }) {
  if (args.thread && !args.channel) throw new HubError('invalid', 'A thread needs a channel.');
  const graph = hub.graph;
  if (!graph) return { entries: [], edges: [], counts: {}, nextCursor: null };
  const ch = args.channel ? await hub.registry.resolveMemberChannel(caller, args.channel) : undefined;
  const ws = args.workspace ? (await hub.registry.resolveMemberWorkspace(caller, args.workspace)).id : undefined;
  if (ch && ws && ch.workspaceId !== ws) throw new HubError('not_found', 'No such channel in that workspace.');
  const workspaces = ch ? [ch.workspaceId] : ws ? [ws] : caller.workspaces;
  // Channel and thread conversations of the caller's channels: what the ACL lets them read, minus DMs and skills.
  const scope = { conversationId: ch ? args.thread ? threadKey(ch.id, args.thread) : conversationFilter({ workspaceId: ch.workspaceId, channelId: ch.id }) : readableFilter(caller) };
  // Counts come with the first page only; later pages keep the first page's.
  const counts = args.cursor || args.ids ? {} : await graph.countByKind(workspaces, scope);
  if (args.q) {
    const found = await searchEntries(hub, caller, args.q, { channel: args.channel, thread: args.thread, workspaceId: ws, kind: args.kind, limit: args.limit, since: args.since });
    return { entries: found.map(explorerNodeView), edges: await edgesAmong(hub, caller, found), counts, nextCursor: null };
  }
  if (args.ids) {
    // Just these entries (the ones a client already has), so it can draw the links between pages.
    const page = await graph.nodes(workspaces, { ...scope, _id: { $in: args.ids } }, args.ids.length);
    const { nodes } = await visible(hub, caller, await withReadableDupes(hub, caller, page));
    const asked = new Set(args.ids);
    const shown = nodes.filter((n) => n.sources.some((s) => asked.has(s.nodeId)));
    return { entries: shown.map(explorerNodeView), edges: await edgesAmong(hub, caller, shown), counts, nextCursor: null };
  }
  const skip = args.cursor ?? 0;
  // ponytail: offset paging, so a node updated between pages can repeat or be skipped; keyset on (updatedAt, _id) if that shows.
  const filter = { ...scope, ...(args.kind ? { kind: args.kind } : {}), ...(args.since ? { createdAt: { $gte: args.since } } : {}) };
  const page = args.sort === 'linked' ? await graph.linkedNodes(workspaces, filter, readableFilter(caller), args.limit, skip) : await graph.nodes(workspaces, filter, args.limit, { newestFirst: true, skip });
  const rank = new Map(page.map((n, i) => [n._id, i]));
  const { nodes } = await visible(hub, caller, await withReadableDupes(hub, caller, page));
  // A group may show up on more than one page (its members' updatedAt differ); within a page it is one entry, at its newest member.
  const at = (n: MergedNode) => Math.min(...n.sources.map((s) => rank.get(s.nodeId) ?? Infinity));
  const shown = nodes.filter((n) => at(n) < Infinity).sort((a, b) => at(a) - at(b));
  return { entries: (await withReplacedBy(hub, caller, shown)).map(explorerNodeView), edges: await edgesAmong(hub, caller, shown), counts, nextCursor: page.length === args.limit ? String(skip + page.length) : null };
}

/**
 * One entry with what the graph links to it: its direct neighbours grouped by relation, and (depth 2) theirs, up to 30 entries.
 * Each hop goes through `relatedEntries`, so each is read-checked on its own. Not found if the caller can't read it.
 */
export async function nodeDetails(hub: HubService, caller: AgentRecord, id: string, depth: 1 | 2) {
  const first = await relatedEntries(hub, caller, { id });
  const node = first.nodes.find((n) => n.sources.some((s) => s.nodeId === id));
  if (!node) throw new HubError('not_found', 'No such graph entry.');
  const nodes = new Map<string, MergedNode>([[node.id, node]]);
  const near = first.nodes.filter((n) => n.id !== node.id);
  for (const n of near.slice(0, NODE_MAX - 1)) nodes.set(n.id, n);
  let edges = first.edges;
  if (depth === 2 && nodes.size < NODE_MAX) {
    // In parallel, merged in neighbour order so the cap keeps the same entries.
    for (const next of await Promise.all(near.slice(0, NODE_MAX - 1).map((n) => relatedEntries(hub, caller, { id: n.id })))) {
      edges = [...edges, ...next.edges];
      for (const m of next.nodes) if (nodes.size < NODE_MAX && !nodes.has(m.id)) nodes.set(m.id, m);
    }
  }
  const seen = new Set<string>();
  const kept = edges.filter((e) => nodes.has(e.from) && nodes.has(e.to) && !seen.has(`${e.kind}\u0000${e.from}\u0000${e.to}`) && seen.add(`${e.kind}\u0000${e.from}\u0000${e.to}`));
  const neighbours: Record<string, { id: string; direction: 'out' | 'in' }[]> = {};
  for (const e of kept) {
    if (e.from === node.id && e.to !== node.id) (neighbours[e.kind] ??= []).push({ id: e.to, direction: 'out' });
    else if (e.to === node.id && e.from !== node.id) (neighbours[e.kind] ??= []).push({ id: e.from, direction: 'in' });
  }
  const [marked, quotes] = await Promise.all([withReplacedBy(hub, caller, [...nodes.values()]), quotesOf(hub, caller, node)]);
  return {
    node: explorerNodeView({ ...marked[0]!, quotes }),
    neighbours,
    nodes: marked.slice(1).map(explorerNodeView),
    edges: kept.map((e) => ({ kind: e.kind, from: e.from, to: e.to })),
  };
}
