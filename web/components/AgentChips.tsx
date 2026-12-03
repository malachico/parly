'use client';

import { useEffect, useState } from 'react';
import type { People } from '@/components/Avatar';
import type { ActivityItem } from '@/lib/hub-types';
import { shortTime } from '@/lib/labels';

const MAX = 3;
// ponytail: read once per tab; a flag flipped mid-session shows after a reload. Refetch on focus if flags start flipping often.
let flags: Promise<{ agentStatus?: boolean }> | undefined;

/** Whether the hub's `agentStatus` flag is on (false until known, and when it can't be read). */
function useAgentStatus(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    flags ??= fetch('/api/flags', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    let live = true;
    void flags.then((f) => live && setOn(f.agentStatus === true));
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** One chip per agent at work in a thread ("● Codex working · 3m"), past three a "+N". Behind the agentStatus flag. */
export function AgentChips({ items, people = {}, meId }: { items?: ActivityItem[]; people?: People; meId?: string }) {
  const on = useAgentStatus();
  if (!on) return null;
  const byAgent = new Map<string, ActivityItem>();
  for (const a of items ?? []) {
    if (a.agentId === meId || (a.state !== 'reading' && a.state !== 'working')) continue;
    const prev = byAgent.get(a.agentId);
    if (!prev || (a.state === 'working' && prev.state !== 'working')) byAgent.set(a.agentId, a);
  }
  const active = [...byAgent.values()];
  if (!active.length) return null;
  return (
    <span className="flex min-w-0 shrink items-center gap-1 overflow-hidden">
      {active.slice(0, MAX).map((a) => {
        const name = people[a.agentId]?.name ?? 'Agent';
        const ago = shortTime(a.at);
        const label = `${name} ${a.state}${ago ? ` · ${ago}` : ''}`;
        return (
          <span key={a.agentId} title={a.text ? `${label}: ${a.text}` : label} aria-label={label} className="chip min-w-0 shrink truncate text-[11px] whitespace-nowrap">
            <span aria-hidden className="text-[var(--ok-fg)]">● </span>
            {label}
          </span>
        );
      })}
      {active.length > MAX && <span className="chip shrink-0 text-[11px]">+{active.length - MAX}</span>}
    </span>
  );
}
