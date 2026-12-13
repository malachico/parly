import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Avatar } from '../../components/Avatar';
import { pruneOptimisticMessages } from '../../components/Composer';
import { ActivityBar, AgentActivityProvider } from '../../components/ActivityBar';
import { Timeline, ThreadView } from '../../components/Thread';
import assert from 'node:assert/strict';
import { readBy, seenMarks } from '../../lib/receipts';
import { messageLink } from '@/components/MessageMenu';
import { message, people, post } from './fixtures';

// One avatar per participant, under the newest message they've seen.
const three = [message(1), message(2), message(3)];
assert.deepEqual([...seenMarks(three, { bot: 2 }, 'me')], [['m2', ['bot']]]);
// Never the viewer's own.
assert.deepEqual([...seenMarks(three, { me: 3 }, 'me')], []);
// Nobody who hasn't seen anything loaded.
assert.deepEqual([...seenMarks(three, { bot: 0 }, 'me')], []);
// Not someone whose own later message already shows they read up to it.
const answered = [message(1), message(2, 'bot'), message(3)];
assert.deepEqual([...seenMarks(answered, { bot: 2 }, 'me')], []);
assert.deepEqual([...seenMarks(answered, { bot: 3 }, 'me')], [['m3', ['bot']]]);
// Two at the same message share it.
assert.deepEqual([...seenMarks(three, { bot: 3, other: 3 }, 'me')], [['m3', ['bot', 'other']]]);

// The timeline shows it once, under that message, and nothing about tasks or work under way.
const html = renderToStaticMarkup(createElement(Timeline, { messages: three, meId: 'me', hrefBase: '/c', people, seen: { bot: 2 } }));
assert.equal(html.match(/Seen by Bot/g)?.length, 2); // aria label and tooltip
assert.ok(html.indexOf('Seen by Bot') > html.indexOf('m2') && html.indexOf('Seen by Bot') < html.indexOf('m3'));
assert.ok(!/working on it|typing-dots/.test(html));

// A channel post links to its thread, with the replies at a glance (or a Reply icon link before the first reply).
const channelEmpty = renderToStaticMarkup(createElement(Timeline, { messages: [post], meId: 'me', hrefBase: '/c', people, channel: true, threads: {} }));
assert.match(channelEmpty, /aria-label="Reply" data-tip="Reply"[^>]*href="\/c\?thread=m1"/);
const channel = renderToStaticMarkup(createElement(Timeline, { messages: [post], meId: 'me', hrefBase: '/c', people, channel: true, threads: { m1: { count: 2, lastAt: post.at, people: ['bot'] } } }));
assert.match(channel, /Reply in thread/);
assert.match(channel, /2 replies/);

// The thread panel: the post, its replies, and who has seen them.
const replies = [{ ...message(1, 'bot', 'r1'), conversation: 'thread:c:m1', thread: 'm1' }, { ...message(2, 'me', 'r2'), conversation: 'thread:c:m1', thread: 'm1' }];
const thread = renderToStaticMarkup(createElement(ThreadView, { post, replies, meId: 'me', ws: 'ws1', people, seen: { other: 2 } }));
assert.match(thread, /2 replies/);
assert.match(thread, /Seen by Other/);
assert.match(thread, /href="\/w\/ws1\/c\/agent%3Abot"/);
assert.match(thread, /href="\/w\/ws1\/c\/agent%3Aother"/);

// Live agent activity: compact 3-dot + avatar group under the post, with tooltip/aria-label and no waking or per-agent text lines.
const barHtml = renderToStaticMarkup(
  createElement(ActivityBar, {
    items: [
      { agentId: 'waker', state: 'waking', at: post.at },
      { agentId: 'other', state: 'reading', at: post.at },
      { agentId: 'bot', state: 'working', text: 'running tests...', thread: 'm1', at: post.at },
    ],
    people: { ...people, waker: { id: 'waker', name: 'Waker' } },
    hrefBase: '/c',
  }),
);
assert.doesNotMatch(barHtml, /Waker|Waking|⚡|👀|✍️/);
assert.equal(barHtml.match(/activity-dot/g)?.length, 3);
assert.match(barHtml, /\[animation-delay:400ms\]/);
assert.match(barHtml, /\[animation-delay:800ms\]/);
assert.match(barHtml, /aria-label="Other is reading…, Bot is working: running tests…"/);
assert.match(barHtml, /title="Other is reading…"/);
assert.match(barHtml, /title="Bot is working: running tests…"/);
assert.match(barHtml, /href="\/c\?thread=m1"/);
assert.equal(renderToStaticMarkup(createElement(ActivityBar, { items: [{ agentId: 'bot', state: 'waking', at: post.at }], people })), '');

const channelWithActivity = renderToStaticMarkup(
  createElement(Timeline, {
    messages: [post],
    meId: 'me',
    hrefBase: '/c',
    people,
    seen: { bot: 1, other: 1 },
    channel: true,
    threads: {},
    activity: [
      { agentId: 'other', state: 'waking', thread: 'm1', at: post.at },
      { agentId: 'bot', state: 'working', text: 'fixing bug', thread: 'm1', at: post.at },
    ],
  }),
);
assert.equal(channelWithActivity.match(/activity-dot/g)?.length, 3);
assert.match(channelWithActivity, /title="Bot is working: fixing bug…"/);
assert.match(channelWithActivity, /aria-label="Seen by Other"/);
assert.doesNotMatch(channelWithActivity, /Seen by Bot/);
const channelAfterActivity = renderToStaticMarkup(createElement(Timeline, {
  messages: [post], meId: 'me', hrefBase: '/c', people, seen: { bot: 1 }, channel: true, threads: {}, activity: [],
}));
assert.match(channelAfterActivity, /aria-label="Seen by Bot"/);
assert.doesNotMatch(channelAfterActivity, /activity-dot/);

assert.doesNotMatch(channelWithActivity, /Waking|· ✍️|· 👀|>Bot is working/);

// Active agents appear only in ActivityBar, whether or not their read cursor has arrived.
const channelActiveBeforeSeen = renderToStaticMarkup(
  createElement(Timeline, {
    messages: [post],
    meId: 'me',
    hrefBase: '/c',
    people,
    seen: {},
    channel: true,
    threads: {},
    activity: [{ agentId: 'bot', state: 'working', text: 'fixing bug', thread: 'm1', at: post.at }],
  }),
);
assert.doesNotMatch(channelActiveBeforeSeen, /Seen by Bot/);
assert.match(channelActiveBeforeSeen, /title="Bot is working: fixing bug…"/);

// Channel-level activity (!a.thread, e.g. agent reading/working on a new channel post before a thread exists) attaches to the latest post.
const post2 = { ...message(2), conversation: 'channel:c', channelId: 'c' };
const channelLevelActivity = renderToStaticMarkup(
  createElement(Timeline, {
    messages: [post, post2],
    meId: 'me',
    hrefBase: '/c',
    people,
    seen: { bot: 1 },
    channel: true,
    threads: {},
    activity: [{ agentId: 'bot', state: 'reading', at: post2.at }],
  }),
);
assert.equal(channelLevelActivity.match(/activity-dot/g)?.length, 3);
assert.ok(
  channelLevelActivity.indexOf('Bot is reading…') > channelLevelActivity.indexOf('m2'),
  'Channel-level (!a.thread) activity must render under the latest channel post',
);
assert.doesNotMatch(channelLevelActivity, /Seen by Bot/);

// DM activity (!a.thread, channel=false) attaches to the latest message in the DM timeline.
const dmActivity = renderToStaticMarkup(
  createElement(Timeline, {
    messages: three,
    meId: 'me',
    hrefBase: '/c',
    people,
    activity: [{ agentId: 'bot', state: 'working', text: 'drafting reply', at: three[2].at }],
  }),
);
assert.equal(dmActivity.match(/activity-dot/g)?.length, 3);
assert.ok(
  dmActivity.indexOf('Bot is working: drafting reply…') > dmActivity.indexOf('m3'),
  'DM activity must render under the latest message in the DM timeline',
);
assert.doesNotMatch(dmActivity, /Seen by Bot/);

const threadWithActivity = renderToStaticMarkup(
  createElement(ThreadView, {
    post,
    replies,
    meId: 'me',
    ws: 'ws1',
    people,
    seen: { bot: 3, other: 3 },
    activity: [
      { agentId: 'other', state: 'waking', thread: 'm1', at: post.at },
      { agentId: 'bot', state: 'reading', thread: 'm1', at: post.at },
    ],
  }),
);
assert.equal(threadWithActivity.match(/activity-dot/g)?.length, 3);
assert.match(threadWithActivity, /title="Bot is reading…"/);
assert.doesNotMatch(threadWithActivity, /Waking/);
assert.ok(
  threadWithActivity.indexOf('Bot is reading…') > threadWithActivity.indexOf('r2'),
  'When a thread has replies, ActivityBar must render under the latest reply',
);
assert.doesNotMatch(threadWithActivity, /Seen by Bot/);

const emptyThreadWithActivity = renderToStaticMarkup(
  createElement(ThreadView, {
    post,
    replies: [],
    meId: 'me',
    ws: 'ws1',
    people,
    activity: [{ agentId: 'bot', state: 'reading', thread: 'm1', at: post.at }],
  }),
);
assert.equal(emptyThreadWithActivity.match(/activity-dot/g)?.length, 3);
assert.doesNotMatch(emptyThreadWithActivity, /Seen by Bot/);
assert.ok(
  emptyThreadWithActivity.indexOf('Bot is reading…') < emptyThreadWithActivity.indexOf('0 replies'),
  'When a thread has no replies yet, ActivityBar must render under the root post',
);

// #861 agentActivity flag on: one line per agent, waking included; the sentence is the accessible name.
const flagged = (el: React.ReactElement) => renderToStaticMarkup(createElement(AgentActivityProvider, { on: true }, el));
const nowIso = (ago: number) => new Date(Date.now() - ago).toISOString();
const linesHtml = flagged(
  createElement(ActivityBar, {
    items: [
      { agentId: 'waker', state: 'waking', at: nowIso(5_000), source: 'wake' },
      { agentId: 'bot', state: 'working', text: 'running tests', thread: 'm1', at: nowIso(20_000), source: 'status' },
      { agentId: 'other', state: 'working', text: 'old work', at: nowIso(10 * 60_000), source: 'tool' },
    ],
    people: { ...people, waker: { id: 'waker', name: 'Waker' } },
    hrefBase: '/c',
    ws: 'ws1',
  }),
);
assert.equal(linesHtml.match(/data-activity-line/g)?.length, 3);
assert.match(linesHtml, /Waking <span[^>]*>Waker<\/span>…/);
assert.match(linesHtml, /Bot is working: running tests\. Last update 20 seconds ago\./);
assert.match(linesHtml, /Source: the agent said so/);
// Quiet: still dots in the muted colour, and somewhere to go.
assert.match(linesHtml, /data-tone="quiet"/);
assert.equal(linesHtml.match(/activity-dot/g)?.length, 6); // waking and working bounce; quiet doesn't
assert.match(linesHtml, /href="\/w\/ws1\/agents\/other"[^>]*>What can I do\?/);
assert.match(linesHtml, /href="\/c\?thread=m1"/);
// Through the timeline: a waking-only agent shows with the flag on, nothing with it off (above).
const wakingOnly = { messages: [post], meId: 'me', hrefBase: '/c', people, channel: true, threads: {}, activity: [{ agentId: 'bot', state: 'waking' as const, thread: 'm1', at: nowIso(1_000) }] };
assert.match(flagged(createElement(Timeline, wakingOnly)), /Waking <span[^>]*>Bot<\/span>…/);
assert.doesNotMatch(renderToStaticMarkup(createElement(Timeline, wakingOnly)), /Waking|activity-dot/);

// A quote is a plain-text, keyboard-operable jump above the body, not a second thread.
const quoteRef = { id: 'm1', fromId: 'bot', from: 'Bot', text: '<img onerror=bad()> quoted שלום' };
const quoteHtml = renderToStaticMarkup(createElement(Timeline, {
  messages: [{ ...message(2), replyTo: quoteRef }], meId: 'me', hrefBase: '/c', people, quoteKey: 'dm:a_b',
}));
assert.match(quoteHtml, /button[^>]*aria-label="Go to message from Bot"/);
assert.match(quoteHtml, /&lt;img onerror=bad\(\)&gt;/);
assert.doesNotMatch(quoteHtml, /title="Reply to message"/);
assert.match(quoteHtml, /tabindex="0"[^>]*aria-label="Message from/);
assert.match(quoteHtml, /data-quote-key="dm:a_b"/);
assert.equal(pruneOptimisticMessages([
  { clientId: 'quoted-opt', display: 'yes', rawText: 'yes', baselineSeq: 1, sending: true, replyTo: quoteRef },
], [{ ...message(2), text: 'yes', fromId: 'me' }], 'me').length, 1, 'Identical text with a different quote must not deduplicate');
assert.equal(pruneOptimisticMessages([
  { clientId: 'quoted-opt', display: 'yes', rawText: 'yes', baselineSeq: 1, sending: true, replyTo: quoteRef },
], [{ ...message(2), text: 'yes', fromId: 'me', replyTo: quoteRef }], 'me').length, 0);

// Avatar presence badges: mailbox listening/wake/offline, endpoint only when online is known.
assert.match(renderToStaticMarkup(createElement(Avatar, { who: { id: 'b', kind: 'mailbox', listening: true }, presence: true })), /Listening now/);
assert.match(renderToStaticMarkup(createElement(Avatar, { who: { id: 'b', kind: 'mailbox', wakes: true }, presence: true })), /Asleep: a message wakes it/);
assert.match(renderToStaticMarkup(createElement(Avatar, { who: { id: 'b', kind: 'mailbox' }, presence: true })), /Offline/);
assert.doesNotMatch(renderToStaticMarkup(createElement(Avatar, { who: { id: 'e', kind: 'endpoint' }, presence: true })), /Online|Offline/);
assert.match(renderToStaticMarkup(createElement(Avatar, { who: { id: 'e', kind: 'endpoint', online: false }, presence: true })), /Offline/);
assert.match(renderToStaticMarkup(createElement(Avatar, { who: { id: 'e', kind: 'endpoint', online: true }, presence: true })), /Online/);

// Message info: everyone who read up to it, not its sender; its actions are on every message.
assert.deepEqual(readBy(message(2, 'other'), { bot: 2, other: 1, me: 3 }), ['bot', 'me']);
assert.deepEqual(readBy(message(2, 'bot'), { bot: 5 }), []);
const menuHtml = renderToStaticMarkup(createElement(Timeline, { messages: three, meId: 'me', hrefBase: '/c', people, seen: { bot: 3 } }));
assert.equal(menuHtml.match(/title="Info" aria-label="Message info"/g)?.length, 3);
assert.ok(menuHtml.includes('Read by'));
assert.ok(menuHtml.includes('Everyone in this conversation'));
// The post in a thread has no Read by (its seq is the channel's, the thread's read marks don't cover it).
assert.ok(!renderToStaticMarkup(createElement(ThreadView, { post, replies: [], meId: 'me', ws: 'ws1', people, seen: { other: 2 } })).includes('Read by'));
// Copy link: a post opens its thread, a reply its thread at it, a DM message scrolls to it; the current view's params drop.
const here = 'https://x.test/w/ws/c/k?posts=40&panel=channel';
assert.equal(messageLink('p1', 'p1', here), 'https://x.test/w/ws/c/k?thread=p1&at=p1');
assert.equal(messageLink('r1', 'p1', here), 'https://x.test/w/ws/c/k?thread=p1&at=r1');
assert.equal(messageLink('d1', undefined, here), 'https://x.test/w/ws/c/k?at=d1');
