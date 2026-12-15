'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { People } from '@/components/Avatar';
import { ChannelPanel } from '@/components/ChannelPanel';
import { ChannelShell } from '@/components/ChannelShell';
import { Composer } from '@/components/Composer';
import { type DmBundle, DmConversation } from '@/components/DmConversation';
import { LiveTimeline } from '@/components/LiveTimeline';
import { MarkRead } from '@/components/MarkRead';
import { PanelSkeleton } from '@/components/PanelSkeleton';
import { DecisionForm } from '@/components/DecisionForm';
import { ago, askingSide } from '@/lib/labels';
import { RoomBrief } from '@/components/RoomBrief';
import { RoomDocument, type RoomDocData } from '@/components/RoomDocument';
import { RoomStatus } from '@/components/RoomStatus';
import { RoomSummaryOpener, RoomTabs } from '@/components/RoomTabs';
import { LoadOlder } from '@/components/ScrollToBottom';
import { channelDescription, channelReadOnly, countParam, mentionableOf, openPath, PAGE_MAX, POSTS, REPLIES, waitingNotes } from '@/lib/channelView';
import type { Agent, Channel, ConversationPage, MessageView, Schedule, ScopedSkillView, SkillSummaryView, Webhook, Workspace, WorkspaceSlackStatus, WorkspaceTelegramStatus } from '@/lib/hub';
import { hubGet } from '@/lib/hubDirect';
import { conversationUnread } from '@/lib/receipts';
import { ThreadTaskList } from '@/components/ThreadTasks';
import { roomPlaceholder } from '@/lib/roomStatus';
import { agentKey, channelKey, chatHref, wsHref } from '@/lib/routes';
import { IconButton, IconLink } from '@/components/IconButton';

/** The hub's GET /channels/:id/open: everything one channel page shows. */
type OpenBundle = {
  me: Agent;
  workspace: Workspace;
  channel: Channel;
  page: ConversationPage;
  members: Agent[];
  people: People;
  thread?: { post: MessageView; page: ConversationPage };
  room?: RoomDocData;
  brief?: string;
  panel?: {
    inWorkspace: Agent[];
    schedules: Schedule[];
    webhooks: Webhook[];
    skills: ScopedSkillView[];
    librarySkills: SkillSummaryView[];
    slack?: WorkspaceSlackStatus;
    telegram?: WorkspaceTelegramStatus;
  };
};
/** What the server page read for this conversation; 'gone' when I'm not in it. */
export type Opened = OpenBundle | DmBundle | 'gone';
// What the browser read, keyed by the /open query it was for, so it never shows for another conversation or page of it.
type State = { key: string; bundle: OpenBundle | DmBundle | null } | undefined;

/**
 * A conversation page's contents. `kind` picks a channel (GET /channels/:id/open) or a DM with an agent
 * (GET /agents/:id/open). The server page reads it and passes it as `initial`, again on each re-render (an action's
 * revalidate, a tab shown again, more posts). Only when the server couldn't does the browser read it, straight from
 * the hub (lib/hubDirect).
 */
export function ChannelLoader({ ws, kind, id: channelId, initial, webhookUrl, graph }: { ws: string; kind: 'channel' | 'agent'; id: string; initial?: Opened; webhookUrl?: string; graph?: boolean }) {
  const router = useRouter();
  const sp = useSearchParams();
  const dm = kind === 'agent';
  const key = dm ? agentKey(channelId) : channelKey(channelId);
  const get = (k: string) => sp.get(k) ?? undefined;
  const thread = get('thread');
  const panel = get('panel');
  const at = get('at');
  const error = get('error');
  const postsParam = get('posts');
  const repliesParam = get('replies');
  const from = get('from');
  const filter = get('filter');
  const section = get('section');
  const postCount = countParam(sp.get('posts'), POSTS);
  const replyCount = countParam(sp.get('replies'), REPLIES);
  const showDone = !dm && filter === 'done';
  const [state, setState] = useState<State>();
  const [retry, setRetry] = useState(0);
  // Less the thread: one opened in place (ChannelShell fetches it itself) rides along without a re-read.
  const query = openPath(kind, channelId, ws, (k) => (k === 'thread' ? null : sp.get(k)));

  // biome-ignore lint/correctness/useExhaustiveDependencies: query, replyCount and retry are the re-run triggers, not read here — another page of the conversation, or "Try again", reads it again
  useEffect(() => {
    if (initial) return;
    const ctrl = new AbortController();
    const now = new URLSearchParams(window.location.search);
    void hubGet<OpenBundle | DmBundle>(openPath(kind, channelId, ws, (k) => now.get(k)), ctrl.signal)
      .catch(() => null)
      .then((bundle) => ctrl.signal.aborted || setState({ key: query, bundle }));
    return () => ctrl.abort();
  }, [initial, kind, ws, channelId, query, replyCount, retry]);

  const read = state?.key === query ? state.bundle : undefined;
  const failed = initial === 'gone' ? 'gone' : !initial && read === null ? 'error' : undefined;
  const loaded = initial === 'gone' ? undefined : (initial ?? read ?? undefined);
  const bundle = loaded && 'channel' in loaded ? loaded : undefined;
  // A channel from another workspace opens there (a DM is read in the workspace it was asked for).
  const elsewhere = bundle && bundle.channel.workspaceId !== ws ? bundle.channel.workspaceId : undefined;
  useEffect(() => {
    if (elsewhere) router.replace(chatHref(elsewhere, key, { thread, panel, at }));
  }, [elsewhere, router, key, thread, panel, at]);

  if (failed) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-[var(--bg)] p-8 text-center text-sm text-[var(--muted)]" data-main>
        {failed === 'gone' ? (
          <>
            <p>{dm ? "This conversation isn't available." : "This channel isn't available. It may have been removed, or you are no longer in it."}</p>
            <IconLink href={wsHref(ws)} icon="back" label="Back to the workspace" className="btn-ghost" />
          </>
        ) : (
          <>
            <p>{dm ? "The conversation couldn't be loaded." : "The channel couldn't be loaded."}</p>
            <IconButton icon="refresh" label="Try again" className="btn-ghost" onClick={() => setRetry((n) => n + 1)} />
          </>
        )}
      </div>
    );
  }
  if (dm) return loaded && !('channel' in loaded) ? <DmConversation ws={ws} conversationKey={key} bundle={loaded} postCount={postCount} pageMax={PAGE_MAX} postsParam={postsParam} at={at} error={error} /> : <PanelSkeleton />;
  if (!bundle || elsewhere) return <PanelSkeleton />;

  const { me, workspace, channel, page, members } = bundle;
  const messages = page.messages;
  const href = chatHref(ws, key);
  const closeHref = chatHref(ws, key, { posts: postsParam, filter: showDone ? 'done' : filter === 'tasks' && !dm ? 'tasks' : undefined });
  // A showcase guest: the showcase's agents talk to them only at its tables.
  const guest = Boolean((workspace.public || workspace.publicShowcase) && !workspace.owner);
  const readOnly = channelReadOnly(channel, workspace);
  // Avatars for whoever spoke: me, the channel's members, and those who have since left.
  const people: People = { [me.id]: me };
  for (const m of members) people[m.id] = { ...m, role: channel.roles?.[m.id] };
  for (const [id, p] of Object.entries(bundle.people ?? {})) people[id] ??= p;
  const waiting = waitingNotes(page, members, me.id);
  // Like Slack: a post goes to the whole channel; replying in a post's thread answers it.
  const mentionable = mentionableOf(members, me.id);
  const composer = { draftKey: key, workspaceId: ws, channelId, placeholder: roomPlaceholder(workspace.room, channelId) ?? `Message #${channel.name} · agents answer when @mentioned`, members: mentionable, starters: channel.starters };

  // The room's own channel opens on where it stands; its summary is one click away.
  let roomTabs: React.ReactNode = null;
  let roomStatus: React.ReactNode = null;
  let aboveComposer: React.ReactNode = null;
  let aside: React.ReactNode = null;
  const roomData = bundle.room;
  const mySide = workspace.room?.mySide;
  if (workspace.room && roomData) {
    const inShared = workspace.room.shared === channelId;
    const docHref = chatHref(ws, key, { panel: 'doc' });
    if (mySide && (inShared || mySide.corner === channelId)) roomTabs = <RoomTabs sharedHref={chatHref(ws, channelKey(workspace.room.shared))} cornerHref={chatHref(ws, channelKey(mySide.corner))} inCorner={!inShared} />;
    roomStatus = (
      <>
        {inShared && <RoomStatus ws={ws} room={workspace.room} data={roomData} docHref={docHref} cornerHref={mySide && chatHref(ws, channelKey(mySide.corner))} composerId={`composer-${key}`} noAgents={!members.some((m) => m.kind !== 'human' && (m.ownerId || m.cloud))} />}
        {inShared && roomData.doc && !thread && (!panel || panel === 'doc') && <RoomSummaryOpener ws={ws} href={docHref} open={panel === 'doc'} />}
        {mySide?.corner === channelId && <RoomBrief ws={ws} brief={bundle.brief} back={href} />}
      </>
    );
    const asked = roomData.progress?.waiting;
    // The asked side gets the private sheet (shared room or its corner); the other side sees a passing strip in the shared room only.
    if (asked && !roomData.closed) {
      const sideName = (id?: string) => workspace.room!.sides.find((s) => s.id === id)?.name;
      const since = messages.findLast((m) => askingSide(m) === asked.side)?.at;
      aboveComposer =
        asked.side === mySide?.id && (inShared || mySide.corner === channelId) ? (
          <DecisionForm ws={ws} back={href} question={asked.question} options={asked.options} id={`decision-${key}`} other={workspace.room.sides.find((s) => s.id !== mySide.id)?.name} />
        ) : inShared && asked.side !== mySide?.id ? (
          <p role="status" className="mb-2 self-start rounded-full bg-[var(--warn-bg)] px-3 py-1 text-[13px] text-[var(--warn-fg)]" dir="auto">
            ● {sideName(asked.side) ?? 'The other side'} is checking with their side{since ? ` · ${ago(since).replace(/^(.*) ago$/, 'for $1')}` : '…'}
          </p>
        ) : null;
    }
    if (panel === 'doc') aside = <RoomDocument ws={ws} room={workspace.room} data={roomData} back={docHref} closeHref={closeHref} error={error} />;
  }
  if (panel === 'channel' && bundle.panel) {
    const p = bundle.panel;
    const inChannel = new Set(members.map((m) => m.id));
    // ponytail: everyone in the workspace, in one <select>; a search box when workspaces get long
    const candidates = p.inWorkspace.filter((a) => !inChannel.has(a.id) && !a.archived && !a.webhookChannel);
    aside = <ChannelPanel guest={guest} initialTab={section === 'settings' || section === 'automations' ? section : undefined} workspaceId={ws} channel={channel} room={workspace.room} slack={p.slack} telegram={p.telegram} meId={me.id} graph={graph} members={members} candidates={candidates} error={error} closeHref={from === 'canvas' ? wsHref(ws) : closeHref} webhookUrl={webhookUrl} schedules={p.schedules} webhooks={p.webhooks} skills={p.skills} librarySkills={p.librarySkills} />;
  }

  const open = bundle.thread;
  const postId = open?.post.id;
  const initialThread =
    open && postId
      ? {
          threadId: postId,
          data: {
            post: open.post,
            replies: open.page.messages,
            seen: open.page.seen ?? {},
            older: Boolean(open.page.older),
            activity: open.page.activity ?? [],
            unread: conversationUnread(open.page, me.id),
            people,
            done: Boolean(channel.doneThreads?.includes(postId) || page.threads?.[postId]?.done),
            shared: Boolean(channel.publicThreads?.includes(postId)),
          },
        }
      : undefined;

  const doneIds = new Set(channel.doneThreads ?? []);
  const visibleMessages = messages.filter((m) => (showDone ? doneIds.has(m.id) : !doneIds.has(m.id)));
  const mainTimeline = (
    <>
      <MarkRead conversationKey={key} unread={conversationUnread(page, me.id)} />
      {page.older && postCount >= PAGE_MAX && <p className="py-2 text-center text-xs text-[var(--muted)]">Older messages aren&apos;t shown here. Search (⌘K) finds them.</p>}
      {page.older && postCount < PAGE_MAX && <LoadOlder href={chatHref(ws, key, { filter: showDone ? 'done' : undefined, thread, replies: repliesParam, posts: String(postCount + POSTS) })} target="thread-scroll" />}
      <LiveTimeline
        conversation={page.conversation}
        readKey={key}
        scroll={{ key: `${key}:${at ?? ''}`, focusId: at ? `msg-${at}` : undefined }}
        empty={
          <p className="py-10 [:has(>#outbox>*)>&]:hidden text-center text-sm text-[var(--muted)]">
            {showDone ? 'No done threads in this channel.' : messages.length > 0 ? 'All threads here are marked as done.' : readOnly ? 'No messages yet.' : 'No messages yet. Say hello below.'}
          </p>
        }
        quoteKey={readOnly ? undefined : key}
        messages={visibleMessages}
        mySide={mySide?.id}
        meId={me.id}
        hrefBase={closeHref}
        ws={ws}
        people={people}
        seen={page.seen}
        threads={page.threads}
        activity={page.activity}
        channel
        filter={showDone ? 'done' : undefined}
        doneThreads={channel.doneThreads}
        channelOwner={channel.owner}
        done={{ ws, channelId, filter: showDone ? 'done' : undefined }}
      />
      <div id="outbox" />
    </>
  );
  const mainComposer = readOnly ? (
    <p className="rounded-lg bg-[var(--subtle)] px-4 py-3 text-center text-sm text-[var(--muted)]">{readOnly}</p>
  ) : (
    <Composer
      key={composer.draftKey}
      {...composer}
      me={{ id: me.id, avatar: me.avatar, kind: me.kind, role: people[me.id]?.role }}
      outbox="outbox"
      autoFocus={messages.length === 0}
      renderedMessages={messages.map((m) => ({ id: m.id, seq: m.seq, fromId: m.fromId, text: m.text, replyTo: m.replyTo }))}
      liveConversation={page.conversation}
    />
  );
  const initialSearch = new URLSearchParams({
    ...(thread ? { thread } : {}),
    ...(panel ? { panel } : {}),
    ...(section ? { section } : {}),
    ...(repliesParam ? { replies: repliesParam } : {}),
    ...(filter ? { filter } : {}),
    ...(postsParam ? { posts: postsParam } : {}),
  }).toString();

  return (
    <ChannelShell
      ws={ws}
      conversationKey={key}
      channel={channel}
      channelName={channel.name}
      description={channelDescription(channel, members)}
      peopleCount={members.filter((m) => m.kind === 'human').length}
      botCount={members.filter((m) => m.kind !== 'human').length}
      hasDocument={Boolean(workspace.room)}
      me={{ id: me.id, avatar: me.avatar, kind: me.kind }}
      basePeople={people}
      mentionable={mentionable}
      readOnly={readOnly}
      showDone={showDone}
      postsParam={postsParam}
      from={from}
      error={error}
      replyCount={replyCount}
      initialSearch={initialSearch}
      initialThread={initialThread}
      serverPanel={aside && (panel === 'channel' || panel === 'doc') ? panel : undefined}
      panelAside={aside}
      roomTabs={roomTabs}
      roomStatus={roomStatus}
      aboveComposer={aboveComposer}
      waiting={waiting}
      pageActivity={page.activity ?? []}
      doneThreads={channel.doneThreads ?? []}
      latestMainMessageId={messages.at(-1)?.id}
      rootPosts={messages}
      closeHref={closeHref}
      mainTimeline={filter === 'tasks' && !dm ? <ThreadTaskList ws={ws} channelId={channelId} people={people} fallback={mainTimeline} /> : mainTimeline}
      mainComposer={mainComposer}
    />
  );
}
