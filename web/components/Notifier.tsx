'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { subscribeLive } from '@/lib/live';
import { isOpen, routeOf, shouldNotify, track } from '@/lib/notify';
import { chatHref } from '@/lib/routes';

/**
 * Browser notifications while the tab is open but not focused: a new DM, a mention of me, a reply in a thread I'm
 * in (lib/notify). Clicking one focuses the tab and opens that conversation. Permission is asked only from the
 * account menu (NotifySwitch), never here. The stream carries every workspace's events, so channel and thread
 * messages outside this workspace's channels are skipped.
 */
export function Notifier({ meId, ws, channels }: { meId: string; ws: string; channels: string[] }) {
  const router = useRouter();
  const key = channels.join(',');
  useEffect(() => {
    if (typeof Notification === 'undefined') return;
    const mine = new Set(key.split(','));
    const joined = new Set<string>();
    return subscribeLive((e) => {
      if (e.type !== 'message') return;
      const m = e.message;
      if (m.channelId && !mine.has(m.channelId)) return;
      track(joined, m, meId);
      const route = routeOf(m.conversation, meId);
      const open = isOpen(route, location.pathname, location.search);
      if (!shouldNotify({ m, me: meId, open, focused: document.hasFocus(), permission: Notification.permission, joined })) return;
      let n: Notification;
      try {
        n = new Notification(m.from, { body: m.text, tag: m.conversation });
      } catch {
        return; // Android Chrome: "Illegal constructor", only a service worker may show one (stage 2, Web Push).
      }
      n.onclick = () => {
        window.focus();
        router.push(chatHref(ws, route.key, { thread: route.thread }));
        n.close();
      };
    });
  }, [meId, ws, key, router]);
  return null;
}
