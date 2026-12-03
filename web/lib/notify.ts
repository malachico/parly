import type { MessageView } from './hub-types';

type Msg = Pick<MessageView, 'id' | 'conversation' | 'fromId' | 'mentions' | 'channelId'>;

/**
 * Whether a live message should raise a browser notification: only when the tab is open but not focused, never for
 * my own message or the conversation on screen, and only for a DM, a mention of me, or a thread I'm in.
 */
export function shouldNotify({ m, me, open, focused, permission, joined }: { m: Msg; me: string; open: boolean; focused: boolean; permission: string; joined: Set<string> }): boolean {
  if (permission !== 'granted' || focused || open || m.fromId === me) return false;
  return m.conversation.startsWith('dm:') || Boolean(m.mentions?.includes(me)) || joined.has(m.conversation);
}

/**
 * Remembers the threads I'm in: one I posted or was mentioned in, and the thread under my own channel post.
 * ponytail: threads joined before this tab opened are unknown until I post or am mentioned again; upgrade: the hub
 * sends thread participants (or a per-viewer flag) on the live event.
 */
export function track(joined: Set<string>, m: Msg, me: string) {
  if (!m.conversation.startsWith('thread:') && !m.conversation.startsWith('channel:')) return;
  if (m.fromId !== me && !m.mentions?.includes(me)) return;
  joined.add(m.conversation.startsWith('thread:') ? m.conversation : `thread:${m.channelId}:${m.id}`);
}

/** Where a message's conversation opens in the web app: `dm:A_B` → the other agent, `thread:C:P` → channel C with P open. */
export function routeOf(conversation: string, me: string): { key: string; thread?: string } {
  const [kind, a, b] = conversation.split(':');
  if (kind === 'dm') {
    const [x, y] = a.split('_');
    return { key: `agent:${x === me ? y : x}` };
  }
  if (kind === 'thread') return { key: `channel:${a}`, thread: b };
  return { key: conversation };
}

/** Whether that conversation is the one on screen, given the path's `/c/<key>` and its `?thread=`. */
export function isOpen(route: { key: string; thread?: string }, pathname: string, search: string): boolean {
  const at = pathname.split('/c/')[1];
  if (!at || decodeURIComponent(at.split('/')[0]) !== route.key) return false;
  return !route.thread || new URLSearchParams(search).get('thread') === route.thread;
}
