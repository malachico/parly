// ponytail: assert-based check of the notify-or-not decision. Run: node --import tsx lib/notify.check.ts
import assert from 'node:assert';
import { isOpen, routeOf, shouldNotify, track } from './notify';

const me = 'me';
const base = { me, open: false, focused: false, permission: 'granted', joined: new Set<string>() };
const msg = (conversation: string, extra: Record<string, unknown> = {}) => ({ id: 'p1', conversation, fromId: 'a', channelId: 'c1', ...extra });

// Notifies: a DM, a mention, a thread I'm in.
assert.equal(shouldNotify({ ...base, m: msg('dm:b_me') }), true);
assert.equal(shouldNotify({ ...base, m: msg('channel:c1', { mentions: [me] }) }), true);
assert.equal(shouldNotify({ ...base, m: msg('thread:c1:p1'), joined: new Set(['thread:c1:p1']) }), true);
// Doesn't: a plain channel message, a thread I'm not in, my own message, the open conversation.
assert.equal(shouldNotify({ ...base, m: msg('channel:c1') }), false);
assert.equal(shouldNotify({ ...base, m: msg('thread:c1:p1') }), false);
assert.equal(shouldNotify({ ...base, m: msg('dm:b_me', { fromId: me }) }), false);
assert.equal(shouldNotify({ ...base, m: msg('dm:a_me'), open: true }), false);
// Nor when the tab is focused or permission isn't granted.
assert.equal(shouldNotify({ ...base, m: msg('dm:b_me'), focused: true }), false);
assert.equal(shouldNotify({ ...base, m: msg('dm:b_me'), permission: 'default' }), false);

// track: my channel post joins its thread; my reply or a mention joins that thread; others' messages don't.
const joined = new Set<string>();
track(joined, msg('channel:c1', { id: 'p2', fromId: me }), me);
track(joined, msg('thread:c1:p3', { fromId: me }), me);
track(joined, msg('thread:c1:p4', { mentions: [me] }), me);
track(joined, msg('thread:c1:p5'), me);
track(joined, msg('dm:b_me', { fromId: me }), me);
assert.deepEqual([...joined], ['thread:c1:p2', 'thread:c1:p3', 'thread:c1:p4']);
// routeOf: a DM opens the other agent, a thread opens its channel with the thread, a channel stays itself.
assert.deepEqual(routeOf('dm:a_me', me), { key: 'agent:a' });
assert.deepEqual(routeOf('dm:me_b', me), { key: 'agent:b' });
assert.deepEqual(routeOf('thread:c1:p1', me), { key: 'channel:c1', thread: 'p1' });
assert.deepEqual(routeOf('channel:c1', me), { key: 'channel:c1' });
// isOpen: matches the path's key, and for a thread also ?thread=.
assert.equal(isOpen(routeOf('dm:a_me', me), '/w/w1/c/agent%3Aa', ''), true);
assert.equal(isOpen(routeOf('thread:c1:p1', me), '/w/w1/c/channel%3Ac1', '?thread=p1'), true);
assert.equal(isOpen(routeOf('thread:c1:p1', me), '/w/w1/c/channel%3Ac1', ''), false);
assert.equal(isOpen(routeOf('channel:c1', me), '/w/w1/c/channel%3Ac2', ''), false);
console.log('notify ok');
