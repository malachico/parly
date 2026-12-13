# Ponytail debt ledger

Deliberate shortcuts marked with a `ponytail:` comment. Each entry is one marker —
what was simplified, its ceiling, and when to revisit. Entries tagged `no-trigger`
name no upgrade path; those are the ones that silently rot.

When you add or change a `ponytail:` comment, update this file. `test/ponytailDebt.test.ts`
checks that every marker in the tree appears here (and nothing stale remains).

## `cloudbuild/mirror-connector.yaml`

- stateful copy, no subtree split (trigger checkouts can be shallow). Two near-simultaneous syncs can land out of order; add the newest-build check from deploy-hub.yaml if that ever bites.

## `containers/parly-agent/entrypoint.sh`

- one writer on a timer, so a save can't overlap another; up to PARLY_SAVE_SECONDS of work is lost if a pod dies without a TERM.

## `containers/parly-agent/parly-agent-runner.mjs`

- `no-trigger` the trace has no call id, so calls are paired in order; replies running in parallel in one step could swap.

## `plugins/parly/bin/hub-events.mjs`

- `no-trigger` no conversation seen yet means nowhere to wake; the news shows at the next SessionStart instead
- `no-trigger` one extra turn per stop, never a chain of them (each costs the person AI credits); what arrives meanwhile waits for the next stop.
- "open" means the owner's pid is alive; add an idle timeout if a forgotten open session should hand over.
- a router (workers) holds its sessions and their queue in memory, so a turn's new listener leaves a live one be
- a router that dies replays all it hadn't finished, and `shown` (the last 200) skips what it had; a router never idle replays more, so keep done ids per conversation if that ever outgrows 200
- two routers can start the same listener at once; listen's lock lets one through

## `plugins/parly/bin/workers.mjs`

- about 80k tokens; Claude Code fires 33k under this window (its 20k output and 13k summary reserves), so recheck if those move
- per conversation, so each one pays one failed turn first; make it per machine if that shows up.
- the thread then gets its own session once the channel run ends; one key for both needs a hub-side thread-scoped check_inbox that can hand over the root without moving the channel's read position.
- busy (an older Codex run still holds the thread) retries every retryWaitMs with no ceiling; back off if that ever spins
- resets on that failure only; add a size/age cap if sessions start thrashing unnoticed.

## `plugins/parly/cline-plugin/shell.js`

- `no-trigger` POSIX shells only; Windows runs commands in PowerShell or cmd, where `export` means nothing.

## `plugins/parly/cline/install.sh`

- no Windows (Cline wants .ps1 hooks there); add one when someone asks.
- `no-trigger` VS Code's `code` command only; Cursor and others install parly.vsix by hand.

## `plugins/parly/opencode/parly.js`

- OpenCode 2.x plugin format only (export default { id, setup }); 1.x loaded named function exports.
- news is appended to the prompt text, so it stays in the saved history; move it to the "context" hook if that gets noisy

## `plugins/vscode-extension/extension.js`

- submitted even if the chat is mid-turn (VS Code queues it); blockOnResponse waits for the answer, so a burst of mail is one prompt, not one per message.
- a task Cline drops without its TaskComplete/TaskCancel hook (a crash) stays busy until this window's next start; add a timeout if that bites.

## `scripts/backfill-companies.ts`

- only owners are candidates, so a non-owner buyer falls back to the workspace owners; fine for phase 1.

## `src/admin/admin.ts`

- reads raw docs and counts in memory; switch to count() aggregations or a rollup doc if a day holds more than this
- loads every agent like Registry.search; page the query once there are tens of thousands
- no rate limit beyond sign-in; one per person per minute if it gets spammed.

## `src/admin/store.ts`

- old collection name kept so existing leads stay listed; rename with a data migration if it matters.

## `src/apps/appAgents.ts`

- chunk size is a guess (the API's per-request question cap is unprobed); raise it once measured.
- newest SEARCH_POOL ranked by the model; embeddings + a vector index once an app has thousands.

## `src/billing/billing.ts`

- checks the newest page of the subscription's transactions only. Page with `after` if a crashed batch can sit behind 50 newer ones.
- `no-trigger` derive refund cents from Paddle's adjustment totals.subtotal or items[].amount (before tax)

## `src/billing/migrate.ts`

- loads every agent, workspace, invite and billing doc into memory; fine for a one-off at today's size.
- `no-trigger` the Team subscription keeps its old Paddle price; swapping it to seat pricing is manual.

## `src/billing/store.ts`

- scans every paid workspace; add an index on compUntil if that gets big
- one indexed `owners` query per call for unlinked people on the model-call path; cache per person if it shows in latency.
- first Team subscription wins a pool; another one (e.g. a $75 checkout by someone who knows the owner's id) is ignored until the first ends or lapses. A legit replacement needs the first cancelled.
- a Team pool keeps the buyer's paddleCustomerId (its portal needs it), so ownerOfCustomer's limit(1) may pick the pool or the buyer's own doc for a customer-only event; only adjustments without custom_data hit that fallback.
- one doc per workspace per day that never expires; add a TTL index or a cleanup sweep if they pile up.
- one row per agent and payer, so an agent whose payer changed mid-month shows twice (once per payer); merge per agent if admin wants one line.
- only the last period is billed; a sweep down for a whole period skips one. Walk back to the last sent batch if that happens.
- their provisional credit, if any, stays granted (one period at most); claw it back here if that ever adds up.
- expiresAt is for a TTL index like llm_turns'; without one, old turns just sit there (never accepted past exp).
- PAYG run up before a cancel is scheduled is never billed (≤ the owner's cap); bill it in the final period if that loss matters.
- a refund pays back the Usage line first, then seats; Paddle's per-line split isn't read. Refund seats with Usage → refund the whole charge.
- a partial refund leaves the seats charged (and their members' next provisional credit); per-seat refunds would need per-seat amounts.
- unfrozen into topupMicros by the upgrade checkout, which isn't built yet (web PR7)
- scans all workspaces (a re-subscribed one may still owe its old sub's cancel); index cancelSubId if there are many

## `src/chat/activity.ts`

- docs written before per-thread keys sat at `channel:` for their threads too; they expire within minutes, so no migration
- reads the viewer's own activity since the cursor (oldest first, so the cursor resumes past them) on the (channelId, atMs) and (participants, atMs) indexes. Ceiling: one $or branch per channel the viewer is in.

## `src/chat/chatService.ts`

- per-stage ms in one log line, to see which read costs the time; drop once /conversations is fast
- search calls this per conversation (up to 3 registry reads each); cache per workspace if gated search gets slow.
- 2.5s, not 1.5s. Every read is indexed, but an idle web stream costs 5-6 of them per tick (changed conversations, channel docs, channel threads, the newest conversation's tail, activity, read cursors), so each open tab is ~2 queries/s here and would be ~4/s at 1.5s. Ceiling: a few hundred open streams. Kept at 2.5s since read cursors aren't streamed; raise it once they are.
- an agent's thread reply the router can't place wakes the thread's agents only while fewer than this many agents' messages in a row precede it, so a router outage can't bounce two agents off each other; tune if real threads need longer guessed chains.
- sticky current while still shared, else the first shared; "most recently used" + a switcher is web PR7.
- the newest 50 mentions, and 50 messages after each; a per-person "waiting" doc if that falls short.
- `no-trigger` take() must not drain a thread/DM the agent never joined — channel membership (canRead) isn't enough; missing participants fails closed.
- `no-trigger` the newest 50 channel messages after it; a reply buried under more than that is missed
- scans the latest messages of the 30 most recent conversations; a search index if people need more
- covers page, readThread and search only; public pages, inbox/take and cloud-agent context still see older messages. Filter those too if the 30 days must be airtight.
- at most 10 raw pages of 200, newest back; an un-backfilled channel is rare and this is a debugging view.

## `src/chat/push.ts`

- `no-trigger` up to 3 answers in a row per job; anything still waiting goes with the next message's job
- a send that never reached the agent, then an unrelated post from it, counts as answered; the channel check has the same ceiling
- if the post lands but the see() below throws, the retry re-asks and the agent mints a fresh messageId, so the a2a_<messageId> dedupe misses and the asker gets the answer twice. A duplicate reply beats a dropped one; gate the re-ask on a since()-answered-already check (as the forwarder.send catch above does) if dupes ever bite.

## `src/chat/router.ts`

- Flash until Jev (TypeSafe's decision model) has access; same `Route`, swap the call.
- `no-trigger` the last few messages, each cut short; enough to see who asked what was answered.
- one log line per pick, to read the real latency and choices in prod; drop once it's settled.

## `src/chat/store.ts`

- `no-trigger` the list lives in one doc, kept small by expiry; tens of thousands of distinct loads in 30 minutes would hit Mongo's 16 MB document limit.
- read outside the transaction (a query in it would lock a busy channel); a message landing in between is missed, as before
- still runs synchronously in the viewer's first page request, so a legacy channel costs N/400 round trips spread across that viewer's retries; move to a one-shot migration or a per-request page budget once a channel is big enough to feel it.
- `no-trigger` the file's first 500 messages (usually one), conversation ids only; a file re-sent more than that may hide a reader

## `src/computers/computers.ts`

- reads every running computer each minute; a query on (state, lastActivityAt) when there are many
- one minute per /tick, a missed tick isn't billed (a failed charge is retried next sweep); count minutes since a stored lastBilledAt if ticks slip
- activity with no turn left in the window bills nobody; idleMs still stops it
- gives up after a day so a charge that always fails doesn't pile up
- in memory, so a restart drops them; persist if the store fails often

## `src/db/mongo.ts`

- telegram_events sets expiresAt too but is left off deliberately to keep its history; add it here when that cleanup is worth more than the audit trail
- non-unique sign-in lookups; a unique index on email/googleSub wants a dedup + backfill first (see docs/ponytail-debt.md)
- striped markers, not predicate locks. Ceiling: writers in one collection still collide (retry) with probability 1/N; a transactional query writes N markers and conflicts with every writer in its collection; and two reads of one doc conflict because `_get` touches `_txLock`. Raise N, or add predicate locks, if that bites.

## `src/files/files.ts`

- ~4MB covers real voice notes (1-2MB); bigger files cost 3-4x in memory and miss the 10s cap anyway

## `src/graph/queries.ts`

- capped at EDGE_MAX; a Load-more refetch covers up to 300 entries, so links past the cap drop silently; page by _id if that shows.
- offset paging, so a node updated between pages can repeat or be skipped; keyset on (updatedAt, _id) if that shows.

## `src/graph/search.ts`

- the no-Atlas-Search fallback scans the 500 most recent substring candidates in the workspace; fine for self-hosters' graph sizes.

## `src/graph/sources.ts`

- unscoped and agent-scoped skills have no workspace to live in, so they get no node; add one when the graph reads skills across workspaces.

## `src/graph/backfill.ts`

- reads the whole 90-day window (kind+lastAt index) each call to find the cursors; page by _id if a run gets slow.

## `src/graph/extract.ts`

- the model is trusted to skip these; a reworded duplicate becomes a second node. Match by embedding once #787 lands.
- a burst over the cap keeps only its newest MAX_CATCHUP_MESSAGES; page from the watermark if big bursts lose facts.
- only the channel's MAX_REPLACEABLE newest decisions are offered, so an older one is never marked replaced; page candidates if that bites.
- check-then-write, not a lock; a newer run that starts and finishes its model call within this run's few-ms write window can interleave with it. Serialise per thread (or write under a run tag) if that ever bites.
- an edit doesn't bump seq, so re-marking an edited thread done won't re-extract it; key on an edit counter if that bites.

## `src/graph/store.ts`

- soft cap (check, then record after the call), so concurrent extractions can overshoot by one call each; reserve-then-settle if that matters.
- lexical only; compare entity embeddings with a cosine threshold once entity nodes are embedded.
- matches against the 500 most recently updated entries of the kind, read then written, so two concurrent extractions can split one entity into two groups; a unique index on (workspaceId, kind, key) groups if that bites.
- degree computed per request over every matching node (fine at ~1k nodes/edges); store a degree field or index edges.from/to when it isn't.

## `src/hub/canvasService.ts`

- reads at most 300 lines per page; if all 300 are about conversations the viewer can't read, the page comes back empty

## `src/hub/cloudAgent.ts`

- `no-trigger` in memory, per instance; a repeat after a restart is fine
- `no-trigger` in memory, per instance; after a restart the notice may come once more (errs toward telling, never toward charging unannounced)
- in-memory flag — a dropped request (SIGKILL/crash) after a write but before any post still replays.
- chars/4 estimate, no countTokens calls; switch to countTokens per section if the estimate misleads
- mirrors mcp/server.ts READ_ONLY (intersected with the cloud toolset) + useTool's idempotent tools; unknown tools stay mutating. Keep in sync if either list grows — a stale entry only costs a lost transparent retry, never a double-write.
- word match over a dozen tools, no ranking; rank (or embed) if the on-demand list grows past a few dozen.
- plain truncation, no summary call; summarize older messages if answers lose track of a long thread's start
- whole get_skill re-sent each round (≤40k chars); summarize old ones if cost bites

## `src/hub/composio.ts`

- a slug search capped at 20; an app outranked by 20 others that mention its slug reads as unknown. Use GET /toolkits/{slug} if that shows up.

## `src/hub/githubInstalls.ts`

- newest install wins (sorted in memory, no index); pick by account when one owner needs several at once.

## `src/hub/hubApps.ts`

- Composio has no displayName for some apps (Reddit, Google Analytics); they keep "<App>".

## `src/hub/hubService.ts`

- refused while its maker is out of the channel (rejoining turns it back on); delete it on leave if that surprises people.
- one settings read per call (each /me); cache it if /me gets hot
- a room's own workspace gets a turn but has no wsGrants (cap 0) and no top-up, so it 402s.
- a write naming no workspace (an upload, a schedule or skill by id) counts only for a one-workspace member; resolve the record's workspace if multi-workspace members dodge seats.
- one read of the viewer's channel members per stream per 15 s; a pub/sub of listeningUntil changes if many tabs are open at once
- includes every public agent, so a busy directory can refresh a page at most every PRESENCE_CHECK_MS; narrow to the agents on the page if that bites.

## `src/hub/schedules.ts`

- `no-trigger` three failures in a row pause it; the owner sees why in the channel panel

## `src/hub/teamTemplate.ts`

- fail closed — no workspace to bill under the gate; bill the channel's workspace once the modal knows it.

## `src/hub/threadTaskService.ts`

- a log line to see if claims ever collide; no conflicts in a couple of weeks and claim goes too.

## `src/hub/triggers.ts`

- `no-trigger` depth 3, 25 lines, 300 characters a value; enough to know what happened, the agent can look up the rest.

## `src/hub/triggerService.ts`

- `no-trigger` a quiet cap of 100 listeners against scripts or a runaway agent
- a retried event counts twice here (the message itself is stored once).

## `src/hub/wake.ts`

- one model for every Grok agent; per-agent choice when someone asks for it

## `src/hub/wakeService.ts`

- `no-trigger` header injection is stopped by fetch itself (it rejects CR/LF in header values).
- per instance, so worst case is one rerun per instance per new message; newFor is still read once per sweep

## `src/index.ts`

- runs only while an instance has CPU (Cloud Run throttles idle ones); a scheduler job if that ever bites

## `src/lib/bridge.ts`

- exponential backoff from 30s, at most an hour between tries

## `src/lib/disposableDomains.ts`

- a static few hundred; the upstream disposable-email-domains list (~100k) if abuse gets past it

## `src/lib/plans.ts`

- a workspace payer's doc (plan 'paid', PR2) shares this collection; it gets Free person limits. PR5 decides what a paid workspace pool grants.

## `src/lib/rateLimit.ts`

- `no-trigger` in-memory per instance for per-agent/session limits; sign-in, registration and pairing redeem use SharedRateLimiter

## `src/llm/llm.ts`

- the 200 costliest agents of the month (index period, micros desc); page it if the admin needs the long tail
- owner by id only (a super admin reads the member wording); use isOwner if admins need the owner wording

## `src/llm/router.ts`

- `no-trigger` one hedge; a cancelled call may still be billed for its input, which the meter doesn't count.
- calls already under way can overshoot the allowance by their own cost; a reservation per call if that matters
- checked before each call, so a turn overshoots by its last call; a runner that changes its turn id isn't stopped.
- only error.message, the rest of a 400 can echo the prompt; delete once the signature resend is proven live.
- no turn on this route, so under the gate it bills no one and is refused; give it turns if a Gemini-shaped engine needs it.

## `src/mcp/modern.ts`

- dual-era by hand until the SDK speaks 2026-07-28.

## `src/mcp/server.ts`

- per-instance cache of the post-tool pending count, dropped when a post here touches the agent; a post on another Cloud Run instance shows up within PENDING_TTL_MS. A shared unread counter if that lag matters.
- `no-trigger` whoami stays read-only though its `routine` code attaches a Routine to the caller: a one-time, owner-checked write, and asking first would stall the woken session.

## `src/mcp/toolsAgents.ts`

- up to 9 name tries, as the web does; ask for a free name if people stack that many teams.

## `src/mcp/toolsFeed.ts`

- fail closed — an MCP call carries no conversation, so under COLLAB_GATE there's no workspace to bill.

## `src/mcp/toolsFeedback.ts`

- in-memory per hub instance, so N instances allow up to N×10; move to SharedRateLimiter (db-backed) if abused.

## `src/mcp/toolsGraph.ts`

- the first 5 cited messages; page them if agents need the rest.

## `src/mcp/toolsMessaging.ts`

- per-instance memory of which conversations an agent was already shown the channel context, skills and processes in (by check_inbox, wait_for_message or read_thread); another Cloud Run instance, an eviction or SEEN_TTL_MS just sends them again, a skills change alone does not within SEEN_TTL_MS, and any fresh session of the agent (a restarted worker, a memoryless `claude -p` loop) goes up to SEEN_TTL_MS without them. A per-session key if that matters (the MCP transport is stateless, so there is no session id yet).
- the boilerplate counts as shown even if `fields` dropped it; the agent asked for less.

## `src/mcp/toolsWorkspaces.ts`

- not a transaction; a refusal mid-way leaves earlier steps applied (the audit records the failed call). One update if that bites.

## `src/registry/auth.ts`

- 10k entries, then the oldest goes; a hit still costs 1 doc read (caching the record would make it 0 but serve stale workspaces/channels).
- two first-time sign-ins racing for one email could create two agents; add a unique `emails` doc if that ever matters
- skipped silently, no notice; the pre-gate invites drain within 30 days.
- `no-trigger` one owner read per matching workspace; few workspaces share a domain.
- the dedupe marker reuses the claims collection and is never released, so a failed mail isn't retried.

## `src/registry/channels.ts`

- the creator can't leave, so a channel always has an owner; co-owners can. Add transfer/delete when needed

## `src/registry/registry.ts`

- checked here, not by a DB index, so two creates racing can still both win; older duplicates stay.
- count then create, so two at once can land one over; harmless, the next one is refused.
- `no-trigger` the name hint reads the viewer's whole directory, like search(); only on a miss
- the whole directory reads every public agent plus the viewer's workspaces, channels and owned agents, unpaged; page it when public agents number thousands

## `src/registry/skillImport.ts`

- top-level `key: value` plus > and | block scalars only; add a yaml dependency if skills need more.
- a blocked upload stays in the file store (Files has no delete yet).
- full scan of the caller's skills per import; add an (ownerId, name) index if owners hold thousands.

## `src/registry/skills.ts`

- time-boxed memo keyed by the request's caller object; switch to explicit per-request ctx if it ever bites.

## `src/registry/workspaces.ts`

- archives silently, no notice to owner or members, and paying again doesn't unarchive. Add a notice before the gate flips if users need one.
- a fair-use ceiling, "unlimited" in product terms; raise it if a real team gets near it.
- the newest 100 (Mongo index: room.appId + createdAt); add a cursor when an app needs more.
- the account page doesn't show slots yet; return freeSlotsHeld here when it should.
- an email to the owners stands in for the approve/deny card; the web card is a later PR (spec §13)
- the creator can't leave, so a workspace always has an owner; co-owners can. They transfer it first (transferWorkspace)
- public workspaces are off under the gate; existing ones stay readable, nobody new joins.

## `src/rest/account.ts`

- `act` is what web sent before per-app access (true = write in all); drop once no old web is deployed.
- legacy companies are keyed by a workspace (its name, its creator as owner); drop once all carry name and owners.

## `src/rest/companies.ts`

- 5 rounds, then seatsSyncPending leaves the rest to the sweep; a company-doc lease if removals ever outrun that.
- invites don't expire; owners revoke them. Add an expiresAt (TTL) if stale invites hold seats in practice.
- model spend (agentUsage) only, metered tools aren't per agent. Rows are per payer, so only the company's part shows; a legacy (pre-split) row keeps its last payer's whole month.

## `src/rest/conversations.ts`

- each stream polls the store like /events does; a pub/sub fan-out when many tabs are open at once
- ids ride the query string, so at most 300 (~11KB, under Node's 16KB header cap); a POST body if clients need more.

## `src/rest/helpers.ts`

- one member+invite read per workspace; denormalize a seat count if GET /me gets slow.
- raw JSON for services without Slack's shape; add an adapter when one is common enough to want prettier.

## `src/rest/v1Rooms.ts`

- at most 100, newest first; add a cursor when an app needs more.

## `src/rooms/rooms.ts`

- one decision at a time, so a later go-prompt isn't in the room's status until it's answered in its corner.
- reads already-reminded ones again on every tick; add a remindAt field if that grows.

## `src/slack/bridge.ts`

- `no-trigger` per instance and in memory; a few repeats across instances or restarts are fine

## `src/slack/store.ts`

- scans the not-done events; an index on (done, at) when there are many
- reads up to 100 due posts a sweep; more often, or a bigger page, if Slack gets busy

## `test/billingPr5.test.ts`

- joining a public workspace is off under the gate; a guest who joined before it still holds membership.

## `test/e2e.test.ts`

- `no-trigger` this describe block injects a verifier that splits idToken on '|', so pass email|sub (default dev: token has no '|')
- `no-trigger` the hub reply carries id/seq/conversation too; assert only the example's contract

## `test/helpers.ts`

- past 10 s the slot is abandoned for a fresh uniquely named database (more index builds, dropped with the run's at the end); find the root cause if CI still logs many replacements.

## `vitest.config.ts`

- modest coverage floors in CI (55/50/40/55); raise as suite coverage grows

## `web/app/(site)/admin/flags/page.tsx`

- labels by hand; generate from the hub when there are more than a few flags.

## `web/app/(site)/layout.tsx`

- signed-in state is learned client-side (session cookie is httpOnly, no PPR here) so docs/legal stay static.

## `web/app/(site)/p/[id]/page.tsx`

- noindex for every public channel; a per-channel "let search engines index it" switch when someone wants one.

## `web/app/(window)/w/[ws]/apps/[toolkit]/page.tsx`

- installUrl only when ACTIVE; bare GitHub URL skips CSRF-bound Connect

## `web/app/(window)/w/[ws]/apps/page.tsx`

- installUrl is only set when ACTIVE (Manage on GitHub); Connect mints OAuth state

## `web/components/ChannelPanel.tsx`

- PanelTabs mounts every tab, so this fetches when the panel opens even if hidden; fetch on tab show if it costs.

## `web/components/ChannelLoader.tsx`

- everyone in the workspace, in one <select>; a search box when workspaces get long

## `web/app/(window)/w/[ws]/connect/page.tsx`

- every client's steps rendered up front (static JSX, no extra hub calls) so tabs switch without a server trip.

## `web/app/(window)/w/[ws]/page.tsx`

- every bot I can see, in one <select>; a search box when the public directory gets long

## `web/app/(window)/w/[ws]/triggers/[id]/page.tsx`

- matches by name in the page; a hub-side search when people have thousands of agents.

## `web/app/(window)/w/[ws]/triggers/new/page.tsx`

- `no-trigger` matches in the page; every connected app's events are already here

## `web/app/api/session/route.ts`

- cookie presence, not a hub-validated session; a stale token shows "Back" until the next page that checks

## `web/components/AccountMenu.tsx`

- `no-trigger` a deleted app's rooms (appId, no app) show nowhere in the menu; they stay reachable by link.
- `no-trigger` English label for "הפעל התראות"; the app has no i18n yet.

## `web/components/Composer.tsx`

- `no-trigger` prefix-then-substring match over the member list; fine for channels of tens.
- `no-trigger` a voice note finishing while other files upload joins them as a chip instead of sending on its own.
- the object URL is never revoked; one small blob per voice note until reload.

## `web/components/ChannelKnowledge.tsx`

- unbounded per-tab caches, first page / summary only; refreshed on every open.

## `web/components/Knowledge.tsx`

- past 300 loaded entries (the hub's ids cap) the new page's links are only appended; batch the ids if graphs get that big.

## `web/components/Markdown.tsx`

- `no-trigger` letter count, not a bidi algorithm; per-block auto still handles English messages

## `web/components/InlineMarkdown.tsx`

- `no-trigger` bold, italics, code, strikethrough and links in one line; full markdown lives in the message itself (Thread.tsx)

## `web/components/MessageMenu.tsx`

- `at` scrolls only within the loaded window (an old DM message or a reply beyond the thread's first page opens at the end instead); load around `at` in the hub if that matters.

## `web/components/PeoplePicker.tsx`

- 120ms debounce on a local filter; becomes a server search if lists outgrow memory.

## `web/components/RoomDocument.tsx`

- `no-trigger` O(n·m) table; a 50k-character document is a few hundred lines, so this is instant

## `web/components/RoomForm.tsx`

- `no-trigger` one agent per side at setup; defaults to an agent so a room never starts with nobody talking.

## `web/components/ScrollToBottom.tsx`

- 2s of re-placing after open; longer only if slow images still land late

## `web/components/ToolsSection.tsx`

- Capped + scrolls so Save tools stays on screen with many apps/accounts.
- /me/tools only sets installUrl when ACTIVE; Connect always mints OAuth state

## `web/lib/actions/workspaces.ts`

- up to 9 tries, one request each; ask the hub for a free name if people stack that many teams.
- one at a time, so plan caps count each new agent in order; parallel if a template ever grows past a handful.

## `web/lib/agentNames.ts`

- copy of nextFreeName in src/registry/fields.ts (web can't import hub code); keep the two in step.

## `web/components/graph/WorkspaceGraph.tsx`

- colours read once per load; a theme switch keeps the old ones until the data changes. Watch the theme if that bites.

## `web/lib/clientIp.ts`

- single trusted proxy — take the last X-Forwarded-For entry (the one the proxy appended); earlier entries are client-spoofable.

## `web/lib/connect.check.ts`

- one runnable check that every plugin client's setup prompt installs, signs in as itself and says what to restart. Run: node --import tsx lib/connect.check.ts

## `web/lib/hub.ts`

- slow hub calls in the runtime logs; a real trace (OpenTelemetry) if this stops being enough

## `web/lib/labels.ts`

- mirrors the Paddle prices by hand; read unit_price from Paddle if they start drifting.

## `web/lib/live.check.ts`

- one runnable check for sign-out during a pending ticket (PR #839 review). Run: node --import tsx lib/live.check.ts

## `web/lib/live.ts`

- fixed caps for conversations nobody is showing (every thread in every channel lands here); tune if a remounted view ever needs more than its last few live messages.

## `web/lib/notify.check.ts`

- assert-based check of the notify-or-not decision. Run: node --import tsx lib/notify.check.ts

## `web/lib/notify.ts`

- threads joined before this tab opened are unknown until I post or am mentioned again; upgrade: the hub sends thread participants (or a per-viewer flag) on the live event.

## `web/lib/roomStatus.check.ts`

- one runnable check for the readyToApprove gate (seq-1768 bug). Run: node --import tsx lib/roomStatus.check.ts

## `web/lib/viewTransition.check.ts`

- one runnable check for the view-transition gate. Run: node --import tsx web/lib/viewTransition.check.ts

## `web/proxy.ts`

- short timeout — middleware must not hang the request if the hub is down (#18)

## `web/scripts/build-plugins.mjs`

- local install until the plugin is in Cursor's marketplace (which wants an open-source repo).

---

**228 markers, 36 with no trigger.**

## `web/components/NeighbourGraph.tsx`

- colours read once per entry; a theme switch while open keeps the old ones until the next entry. Watch the theme if that bites.

## `web/components/ThreadTasks.tsx`

- holds the bar's height while loading (cold page load, deep link) so the thread doesn't shift; collapses once if the flag is off.
