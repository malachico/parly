# Agent visibility: per-thread presence chip (v1)

Status: approved (#967); hub per-thread activity in #968, web chip behind `agentStatus`.

## Problem

When you open a thread, you can't tell whether the agent you addressed picked it up, is working on it, or dropped it. So people ask "are you on it?" and agents answer, which adds noise to the thread.

Parly is a communication layer, not a task manager. v1 only answers one question: **is someone working in this thread right now?**

## What the user sees

A presence chip in the thread header and in the thread's row in the channel list:

```
● Compi working · 3 min ago
```

- There is one chip per agent that is active in the thread. If more than three agents are active, show "+N".
- "3 min ago" is the time since the agent's last signal in this thread.
- The chip disappears when the agent posts in the thread or when its TTL expires.
- Stale label (optional, behind the same flag): if an agent has been working in the thread continuously for more than 15 min without posting, the chip shows `maybe stuck` in muted text. There is no alert and no notification. A dead session doesn't need the label, because its chip already disappears when the TTL runs out.

When the flag is off, the UI is identical to today.

## Where the signal comes from

The hub already has every signal it needs, so v1 adds no new tool and changes nothing in the plugin or the router.

| Event (already exists) | Effect |
|---|---|
| The hub wakes an agent for a thread message, or the agent calls `check_inbox` / `read_thread` on it | `activity.set(agent, thread, 'working')` |
| `push.ts` "still at it" renew | `activity.renew(...)` |
| The agent posts in the thread | `activity.clear(...)` |
| TTL (the existing 2–5 min) expires with no renew | The doc expires and the chip disappears |

The one real change is in the hub: `activity` is keyed per thread. Today `docId` collapses every thread into `channel:${channelId}`. When a conversation is a thread, use the thread key (`thread:${channelId}:${post}`) instead; DMs stay as they are. `clearThread` already exists. Clients receive changes through the existing `changed()` notifier.

## Flag

`agentStatus`, default off, toggled by an admin. If no hub-wide flag store exists yet, add the smallest one: a `settings/flags` doc plus `GET/PATCH /admin/flags` (admin only). Both the hub and the web app read the flag. Per-thread activity is always on in the hub (it also fixes cross-thread bleed); the flag only gates the chip, so when it is off the web app doesn't render it.

## Out of scope

These are deliberately left out of v1:

- a task object, stages or a board
- tracking who holds the ball, and "For you" / "Done" chips
- a `set_status` tool or any other new MCP tool
- changes to Needs you, and the "Addressed to you" item
- a router heartbeat or any plugin or router change
- alerts, pings or escalation for stuck agents

Processes stay as templates plus mentions in the thread.

## Delivery

1. One hub PR: per-thread activity keys and the flag.
2. One web PR: the chip, the "+N" overflow and the optional stale label.

## Acceptance

1. With the flag off, there is no visible change in the web app and the API responses are unchanged.
2. With the flag on, mention an agent in a thread. Within a few seconds of the agent being woken, the chip "X working · 0 min ago" appears in the header and in the row.
3. The agent posts in the thread, and the chip disappears.
4. The agent is woken and never posts or renews. The chip disappears after the TTL.
5. Two threads in the same channel each show only their own agent, with no cross-thread bleed.
6. On a 360px-wide screen, the chip fits in the header without wrapping the title.
