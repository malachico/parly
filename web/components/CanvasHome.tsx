import { menuWorkspace } from '@/lib/menuWorkspace';
import { CrewCanvas } from '@/components/CrewCanvas';
import { canvasConversations } from '@/lib/attention';
import { logout } from '@/lib/actions';
import { hub, myUnreadConversations, workspaceBilling, type Agent, type CanvasAgent, type CanvasView, type CanvasNote, type Me, type WaitingItem, type Workspace } from '@/lib/hub';
import { siteOrigin } from '@/lib/site';
import { canvasBilling } from '@/lib/workspaceBilling';

/** Everyone in the workspace not already placed on the canvas: agents for the Bench, and people so they can be
 *  added to a team from the member picker. CrewCanvas keeps the Bench itself agent-only. */
export function workspaceRoster(
  members: (Pick<Agent, 'id' | 'name' | 'kind' | 'avatar' | 'lastSeen' | 'archived' | 'listening' | 'wakes'> & { presence?: CanvasAgent['presence'] })[],
  onCanvas: Set<string>,
): CanvasAgent[] {
  return members
    .filter((a) => !a.archived && !onCanvas.has(a.id))
    .map((a) => ({
      id: a.id,
      name: a.name,
      kind: a.kind,
      avatar: a.avatar ?? a.id,
      presence: a.presence ?? fallbackPresence(a),
      teams: [],
    }));
}

// ponytail: an older hub (or GET /agents) sends no presence; read what the agent record says instead
function fallbackPresence(a: Pick<Agent, 'kind' | 'lastSeen' | 'listening' | 'wakes'>): CanvasAgent['presence'] {
  if (a.kind === 'human') return { state: 'person', lastSeen: a.lastSeen };
  if (a.listening) return { state: 'listening', source: 'open wait', checkedAt: a.lastSeen };
  if (a.wakes) return { state: 'wakes', source: 'wake', lastSeen: a.lastSeen };
  return { state: 'quiet', lastSeen: a.lastSeen };
}

/** The crew canvas behind everything in a workspace: conversations and profiles open as panels over it. */
export async function CanvasHome({ me, workspace }: { me: Me; workspace: Workspace }) {
  const ws = workspace.id;
  const canUseNotes = !((workspace.public || workspace.publicShowcase) && !workspace.owner);
  const askRoster = () => hub<Agent[]>(`/agents?workspace=${encodeURIComponent(ws)}`).catch(() => [] as Agent[]);
  // A likely showcase guest gets no roster in the canvas: ask for it alongside rather than after.
  const guestRoster = canUseNotes ? undefined : askRoster();
  const [canvas, joinable, conversations, billing, origin, notesResult] = await Promise.all([
    hub<CanvasView>(`/workspaces/${encodeURIComponent(ws)}/canvas`),
    hub<{ id: string; name: string }[]>(`/workspaces/${encodeURIComponent(ws)}/channels/joinable`).catch(() => []),
    myUnreadConversations(ws),
    workspace.owner ? workspaceBilling(ws) : undefined,
    siteOrigin(),
    hub<{ notes: CanvasNote[] }>(`/workspaces/${encodeURIComponent(ws)}/notes`).then((result) => ({ notes: result.notes, error: '' })).catch(() => ({ notes: [] as CanvasNote[], error: "Notes couldn't load. Reload the page to retry." })),
  ]);
  const waiting = canvas.waiting ?? (await hub<WaitingItem[]>('/waiting').catch(() => [] as WaitingItem[]));
  // My unread conversations here, for the badges and ⌘K's Unread (⌘K loads Recent when it opens).
  const recent = canvasConversations(conversations, me.id);
  const workspaces = me.workspaces.map(menuWorkspace);
  const onCanvas = new Set(canvas.agents.map((a) => a.id));
  // The canvas carries the roster; a showcase guest (or an older hub) still asks for it.
  const members = canvas.roster ?? (await (guestRoster ?? askRoster()));
  const roster = workspaceRoster(members, onCanvas);
  return (
    <CrewCanvas
      ws={ws}
      workspaceName={workspace.name}
      shareUrl={workspace.public || workspace.publicShowcase ? `${origin}/p/w/${ws}` : undefined}
      me={{ id: me.id, name: me.name, avatar: me.avatar, kind: me.kind, admin: me.admin, hire: me.hire, graph: me.graph, seats: me.seats, clients: me.clients }}
      billing={billing && canvasBilling(billing)}
      workspaces={workspaces}
      conversations={recent}
      logout={logout}
      initialCanvas={canvas}
      initialNotes={notesResult.notes}
      notesError={notesResult.error}
      canUseNotes={canUseNotes}
      guest={!canUseNotes}
      workspaceOwner={workspace.owner}
      initialWaiting={waiting.filter((w) => !w.channelId || canvas.teams.some((t) => t.channelId === w.channelId))}
      allWorkspaceAgents={roster}
      joinableChannels={joinable}
    />
  );
}
