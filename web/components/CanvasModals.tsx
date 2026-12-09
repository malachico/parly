'use client';

import { useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { wsHref } from '@/lib/routes';
import { Avatar, type AvatarOf } from '@/components/Avatar';
import { PeoplePicker } from '@/components/PeoplePicker';
import {
  addMyAgentHere,
  appLoginUrl,
  channelTemplatesEnabled,
  connectedToolkits,
  createCanvasTeam,
  createChannelFromTemplate,
  editTeamTemplate,
  findApps,
  generateTeamTemplate,
  type TemplateFailure,
} from '@/lib/actions';
import { CHANNEL_TEMPLATES, TOOL_LABELS, agentName, newAgentCount, type ChannelTemplate } from '@/lib/channelTemplates';
import type { CanvasAgent, CanvasBox, CanvasTeam, CanvasView } from '@/lib/hub';
import { hexRgb, TINTS } from '@/lib/canvasLayout';
import { PendingButton } from '@/components/PendingButton';
import { Dialog } from '@/components/Modal';
import { plural } from '@/lib/plural';
import { IconButton } from '@/components/IconButton';

export type PendingAction =
  | {
      kind: 'add';
      agentId: string;
      fromTeamId?: string;
      toTeamId: string;
    }
  | {
      kind: 'remove';
      agentId: string;
      fromTeamId: string;
    };

/** Right-side Bench of workspace agents (NewTeam.dc.html), ready to be dragged into a team. */
export function BenchDrawer({
  ws,
  agents,
  elsewhere = [],
  onStartDrag,
  onClose,
}: {
  ws: string;
  agents: CanvasAgent[];
  elsewhere?: NonNullable<CanvasView['elsewhere']>;
  onStartDrag: (agentId: string, e: React.PointerEvent) => void;
  onClose: () => void;
}) {
  return (
    <aside
      aria-label="Bench"
      onPointerDown={(e) => e.stopPropagation()}
      className="canvas-pop absolute top-[84px] right-4 z-30 flex max-h-[calc(100vh-110px)] w-[min(300px,calc(100vw-32px))] flex-col gap-2.5 overflow-y-auto rounded-[20px] bg-[var(--bg)]/95 p-3 shadow-[0_14px_32px_rgba(23,22,28,0.1)]"
    >
      <div className="flex items-center">
        <span className="text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">Bench · your agents</span>
        <IconButton
          icon="close"
          label="Close the bench"
          iconSize={14}
          tipSide="bottom"
          tipAlign="end"
          onClick={onClose}
          className="ml-auto inline-flex size-8 items-center justify-center rounded-[9px] bg-[var(--subtle)] hover:bg-[var(--border)]"
        />
      </div>
      {agents.length === 0 ? (
        <p className="m-0 rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-3 text-xs text-[var(--muted)]">
          {elsewhere.length ? 'No agents in this workspace yet. Add yours below, then drag them into a team.' : 'No agents connected yet. Connect an agent and drag it into a team.'}
        </p>
      ) : (
        agents.map((a) => {
          const teamCount = a.teams.length;
          return (
            <div
              key={a.id}
              role="button"
              tabIndex={0}
              aria-label={`Drag ${a.name} onto a team`}
              onPointerDown={(e) => onStartDrag(a.id, e)}
              className={`flex cursor-grab items-center gap-2.5 rounded-2xl bg-[var(--surface)] p-2.5 active:cursor-grabbing ${
                teamCount === 0 && !a.otherTeams
                  ? 'border-2 border-dashed border-[#a5a0e6]'
                  : 'border border-[var(--border)]'
              }`}
            >
              <Avatar who={a} className="size-10 shrink-0" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-semibold">{a.name}</span>
                <span className="text-xs text-[var(--muted)]">
                  {teamCount === 0 ? (a.otherTeams ? 'in a team you’re not in' : 'no team yet') : `in ${plural(teamCount, 'team', 'teams')}`}
                </span>
              </div>
            </div>
          );
        })
      )}
      {elsewhere.length > 0 && (
        <>
          <span className="mt-1 text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">Yours, not in this workspace</span>
          {elsewhere.map((a) => (
            <div key={a.id} className="flex items-center gap-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
              <Avatar who={a} className="size-10 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{a.name}</span>
              <form action={addMyAgentHere.bind(null, ws, a.id)}>
                <PendingButton className="btn min-h-8 shrink-0 px-2.5 text-xs">Add here</PendingButton>
              </form>
            </div>
          ))}
        </>
      )}
      <span className="text-xs text-[var(--muted)]">
        A team is a channel with its agents. Its frame and place on the canvas are yours to arrange.
      </span>
    </aside>
  );
}

/** A team's "Add member": pick one of the workspace's people or agents by name, or make a new agent for this team. */
export function AddToTeam({ ws, team, agents, onPick, onClose }: { ws: string; team: CanvasTeam; agents: (AvatarOf & { name: string })[]; onPick: (agentId: string) => void; onClose: () => void }) {
  const outside = agents.filter((a) => !team.members.includes(a.id));
  return (
    <aside
      aria-label={`Add member to ${team.name}`}
      onPointerDown={(e) => e.stopPropagation()}
      className="canvas-pop absolute top-[84px] right-4 z-30 flex max-h-[calc(100dvh-110px)] w-[min(320px,calc(100vw-32px))] flex-col gap-2.5 rounded-[20px] bg-[var(--bg)]/95 p-3 shadow-[0_14px_32px_rgba(23,22,28,0.1)]"
    >
      <div className="flex items-center">
        <span className="truncate text-[11px] font-semibold tracking-wider text-[var(--muted)] uppercase">Add to {team.name}</span>
        <IconButton icon="close" label="Close" iconSize={14} tipSide="bottom" tipAlign="end" onClick={onClose} className="ml-auto inline-flex size-8 items-center justify-center rounded-[9px] bg-[var(--subtle)] hover:bg-[var(--border)]" />
      </div>
      {outside.length > 0 ? (
        <PeoplePicker inline label="Find a member" hideLabel kind="both" options={outside} placeholder="Find a member…" autoFocus emptyText="No member by that name." onChange={(ids) => ids[0] && onPick(ids[0])} />
      ) : (
        <p className="m-0 px-1 text-xs text-[var(--muted)]">Everyone is in {team.name} already.</p>
      )}
      <Link href={`${wsHref(ws)}/connect?${new URLSearchParams({ team: team.channelId })}`} scroll={false} className="btn-primary justify-center">
        Add an agent
      </Link>
    </aside>
  );
}

type Step = 'name' | 'template' | 'team';
const STEPS: { id: Step; label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'template', label: 'Start from' },
  { id: 'team', label: 'Team' },
];
const card = (on: boolean) =>
  `flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm ${on ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-strong)]'}`;
const primary = 'h-10 rounded-[10px] bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-50';
const secondary = 'h-10 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-sm';

/** "N roles · N skills · N processes": how much a template sets up. */
const teamSize = (t: ChannelTemplate) =>
  [plural(t.roles.length, 'role', 'roles'), plural(t.skills.length, 'skill', 'skills'), plural(t.processes.length, 'process', 'processes')].join(' · ');

/** One line for the toast after a team is made: which roles, skills or processes didn't take, and why. */
function missedLine(failed: TemplateFailure[], roleName: (key: string) => string): string {
  const what = failed.map((f) => {
    const [kind, name] = f.key.startsWith('skill:') ? ['skill', f.key.slice(6)] : f.key.startsWith('process:') ? ['process', f.key.slice(8)] : f.key.startsWith('tools:') ? ['', `${roleName(f.key.slice(6))}'s tools`] : f.key === 'context' ? ['', 'Team context'] : ['role', roleName(f.key)];
    const why = f.code === 'no_credits' ? (kind === 'role' ? 'no credits: add an agent from the bench' : 'no credits') : f.reason;
    return `${kind && kind !== 'role' ? `The ${name} ${kind}` : name} (${why})`;
  });
  return `Team made, but some of it didn't take: ${what.join('; ')}`;
}

/**
 * Screen 5 (NewTeam.dc.html): draw a frame and set up the team in up to three steps — its name, then blank, a
 * template or "Describe your team" (the hub's model drafts one), then who fills each role (a new cloud agent by default).
 * Behind the hub's `channelTemplates` flag: off, it's just the name (a blank channel).
 */
export function NewTeamDialog({
  ws,
  box,
  agents,
  onCreated,
  onCancel,
  inline,
}: {
  ws: string;
  box: CanvasBox;
  /** A plain block in a card (the phone's cards), not a modal. */
  inline?: boolean;
  /** The workspace's agents (not people): who can fill a template role. */
  agents: (AvatarOf & { name: string })[];
  /** `missed`: what of the template didn't take (a role with no credits, say), one line for a toast; the dialog closes either way. */
  onCreated: (channelId: string, box: CanvasBox, missed?: string) => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState<Step>('name');
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState<string>('blank');
  const [picks, setPicks] = useState<Record<string, string>>({});
  /** The picked template after "Change the team…": the hub's model rewrote it. Cleared when another template is picked. */
  const [edited, setEdited] = useState<ChannelTemplate | null>(null);
  const [change, setChange] = useState('');
  const [changeError, setChangeError] = useState<string | null>(null);
  const [changing, startChange] = useTransition();
  const [connected, setConnected] = useState<Set<string> | null>(null);
  /** The role whose "+ Add tools" picker is open, and the apps added to each role there (with their names). */
  const [toolsFor, setToolsFor] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, string[]>>({});
  const [appNames, setAppNames] = useState<Record<string, string>>({});
  const login = useAppLogin(ws, () => void connectedToolkits().then((slugs) => setConnected(new Set(slugs))));
  /** The hub's channelTemplates flag; null until it answers (treated as off). */
  const [templatesOn, setTemplatesOn] = useState<boolean | null>(null);
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    channelTemplatesEnabled().then((on) => live && setTemplatesOn(on), () => live && setTemplatesOn(false));
    return () => {
      live = false;
    };
  }, []);

  const template = edited ?? CHANNEL_TEMPLATES.find((t) => t.id === templateId);
  const describing = templateId === 'describe';
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'new-team';

  // Each step's heading takes focus, so a screen reader hears where it is (the name input has autoFocus on step 1).
  useEffect(() => {
    if (step !== 'name') heading.current?.focus();
  }, [step]);

  const go = (next: Step) => {
    setError(null);
    setStep(next);
    if (next === 'team' && !connected) void connectedToolkits().then((slugs) => setConnected(new Set(slugs)));
  };

  const createPlain = () => {
    setError(null);
    startTransition(async () => {
      const res = await createCanvasTeam(ws, { name: name.trim(), mode: 'new', canvas: box });
      if (!res.ok) return setError(res.error);
      onCreated(res.channelId, box);
    });
  };

  const createFromTemplate = () => {
    if (!template) return;
    setError(null);
    startTransition(async () => {
      // Each role's agent gets the connected ones among its tools (the ✓ ones); the rest wait to be connected from Apps.
      const tools = Object.fromEntries(template.roles.map((r) => [r.key, toolsOf(r).filter((s) => connected?.has(s))]));
      const res = await createChannelFromTemplate(ws, edited ?? template.id, name.trim(), picks, box, tools);
      if (!res.ok) return setError(`Couldn't create the team. Nothing was saved. Try again. (${res.error})`);
      onCreated(res.channelId, box, res.failed.length ? missedLine(res.failed, roleName) : undefined);
    });
  };

  const applyChange = () => {
    if (!template || !change.trim() || changing) return;
    setChangeError(null);
    startChange(async () => {
      const res = await editTeamTemplate(template, change.trim());
      if (!res.ok) return setChangeError(res.error);
      const keys = new Set(res.template.roles.map((r) => r.key));
      setEdited(res.template);
      setPicks((p) => Object.fromEntries(Object.entries(p).filter(([k]) => keys.has(k))));
      setAdded((a) => Object.fromEntries(Object.entries(a).filter(([k]) => keys.has(k))));
      setChange('');
    });
  };

  /** "Describe your team": the hub's model drafts the whole team, then it's the roles step like any template. */
  const generate = () => {
    if (description.trim().length < 10) return setError('Describe the team in a sentence or two.');
    setError(null);
    startTransition(async () => {
      const res = await generateTeamTemplate(description.trim());
      if (!res.ok) return setError(res.error);
      setEdited(res.template);
      setPicks({});
      setAdded({});
      go('team');
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (step === 'name') return templatesOn ? go('template') : createPlain();
    if (step === 'template') {
      if (describing) return edited ? go('team') : generate();
      return template ? go('team') : createPlain();
    }
    createFromTemplate();
  };

  const roleName = (key: string) => template?.roles.find((r) => r.key === key)?.name ?? key;
  const toolsOf = (r: ChannelTemplate['roles'][number]) => [...new Set([...r.tools, ...(added[r.key] ?? [])])];
  const fresh = template ? newAgentCount(template, picks) : 0;
  const title = step === 'name' ? 'Name the team' : step === 'template' ? 'Start from' : 'Who fills each role?';

  let body: React.ReactNode;
  if (step === 'name') {
    body = (
      <>
        <label className="flex flex-col gap-1.5 text-[13px] text-[var(--fg-soft)]">
          Team name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            name="team"
            autoComplete="off"
            aria-label="Team name"
            placeholder="e.g. Launch, Growth, QA"
            required
            maxLength={60}
            autoFocus={!inline}
            className="rounded-[10px] border border-[var(--accent)] px-3 py-2 text-lg font-semibold text-[var(--fg)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          />
        </label>
        <span className="text-xs text-[var(--muted)]">
          A new channel <b>#{slug}</b> on Parly.
        </span>
      </>
    );
  } else if (step === 'template') {
    const pickTemplate = (id: string) => {
      setTemplateId(id);
      setEdited(null);
      setPicks({});
      setAdded({});
      setError(null);
    };
    body = (
      <>
      <div role="radiogroup" aria-label="Start from" className="grid max-h-[46vh] grid-cols-1 gap-2 overflow-y-auto p-0.5 sm:grid-cols-2">
        <label className={`${card(templateId === 'blank')} items-start`}>
          <input type="radio" name="template" className="mt-1" checked={templateId === 'blank'} onChange={() => pickTemplate('blank')} />
          <span className="flex flex-col gap-0.5">
            <b>Blank</b>
            <span className="text-xs text-[var(--muted)]">Just the channel. Drag agents in from the bench.</span>
          </span>
        </label>
        <label className={`${card(describing)} items-start`}>
          <input type="radio" name="template" className="mt-1" checked={describing} onChange={() => pickTemplate('describe')} />
          <span className="flex flex-col gap-0.5">
            <b>Describe your team</b>
            <span className="text-xs text-[var(--muted)]">Say what the team does. Parly drafts its roles, skills and processes.</span>
          </span>
        </label>
        {CHANNEL_TEMPLATES.map((t) => (
          <label key={t.id} className={`${card(templateId === t.id)} items-start`}>
            <input type="radio" name="template" className="mt-1" checked={templateId === t.id} onChange={() => pickTemplate(t.id)} />
            <span className="flex min-w-0 flex-col gap-1">
              <b>{t.label}</b>
              <span className="line-clamp-2 text-xs text-[var(--fg-soft)]">{t.blurb}</span>
              <span className="text-[11px] text-[var(--muted)]">{teamSize(t)}</span>
              <span className="flex flex-wrap gap-1">
                {t.roles.map((r) => (
                  <span key={r.key} className="rounded-full bg-[var(--subtle)] px-2 py-0.5 text-[11px]">
                    {r.name}
                  </span>
                ))}
              </span>
            </span>
          </label>
        ))}
      </div>
      {describing && (
        <label className="flex flex-col gap-1.5 text-[13px] text-[var(--fg-soft)]">
          What does the team do?
          <textarea
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setEdited(null);
            }}
            rows={4}
            maxLength={2000}
            disabled={pending}
            autoFocus
            placeholder="e.g. We run a small online coffee shop. Handle customer emails, keep the Shopify store stocked, post on Instagram twice a week and send a weekly sales report."
            className="rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--fg)]"
          />
          <span className="text-xs text-[var(--muted)]">
            {pending ? 'Drafting the team… this can take up to a minute.' : 'You can change the draft before you create it.'}
          </span>
        </label>
      )}
      </>
    );
  } else if (template) {
    body = (
      <>
        <p className="m-0 text-xs text-[var(--muted)]">
          {edited?.id === 'custom' ? 'Drafted from your description: ' : ''}
          {teamSize(template)}. The context, skills and processes are set up with the channel.
        </p>
        {login.note}
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {template.roles.map((r, i) => {
            const pick = picks[r.key] ?? 'new';
            const takenElsewhere = new Set(Object.entries(picks).filter(([k, v]) => k !== r.key && v && v !== 'new').map(([, v]) => v));
            const who = pick === 'new' ? { id: `${template.id}:${r.key}`, name: agentName(name.trim(), r.name), kind: 'agent' } : agents.find((a) => a.id === pick);
            return (
              <li
                key={r.key}
                className="flex items-start gap-3 rounded-[22px] p-3"
                style={{ background: `rgb(${hexRgb(TINTS[i % TINTS.length]!).replaceAll(',', ' ')} / var(--tint-alpha))` }}
              >
                <span className="flex w-20 shrink-0 flex-col items-center gap-1">
                  {who ? (
                    <Avatar who={who} presence={false} className="size-12" />
                  ) : (
                    <span aria-hidden="true" className="size-12 rounded-full border-2 border-dashed border-[var(--border-strong)]" />
                  )}
                  <span className="line-clamp-2 w-full text-center text-[11px] leading-tight font-semibold">{who?.name ?? 'Empty'}</span>
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span className="text-sm">
                    <b>{r.name}</b> <span className="text-xs text-[var(--fg-soft)]">{r.blurb}</span>
                  </span>
                  <PeoplePicker
                    label={`Who fills ${r.name}`}
                    hideLabel
                    kind="agents"
                    defaultValue={pick}
                    emptyOption="Leave empty"
                    placeholder="Search your agents…"
                    options={[
                      { id: 'new', name: `New cloud agent · ${agentName(name.trim(), r.name)}`, kind: 'agent' },
                      ...agents.filter((a) => !takenElsewhere.has(a.id)),
                    ]}
                    onChange={(ids) => setPicks((p) => ({ ...p, [r.key]: ids[0] ?? '' }))}
                  />
                  {pick !== '' && (
                    <span className="flex flex-wrap items-center gap-1.5 text-xs">
                      {toolsOf(r).length > 0 && <span className="text-[var(--muted)]">Tools:</span>}
                      {toolsOf(r).map((s) =>
                        connected?.has(s) ? (
                          <span key={s} className="rounded-full bg-[var(--surface)] px-2 py-0.5">
                            ✓ {TOOL_LABELS[s] ?? appNames[s] ?? s}
                          </span>
                        ) : (
                          <button
                            key={s}
                            type="button"
                            onClick={() => login.open(s)}
                            disabled={login.busy === s}
                            className="rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 underline-offset-2 hover:underline disabled:opacity-60"
                          >
                            {login.busy === s ? 'Signing in…' : `Connect ${TOOL_LABELS[s] ?? appNames[s] ?? s}`}
                          </button>
                        ),
                      )}
                      <button type="button" onClick={() => setToolsFor(r.key)} className="px-1 py-0.5 text-[var(--accent)] underline-offset-2 hover:underline">
                        + Add tools
                      </button>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-1">
          <div className="flex gap-2">
            <input
              value={change}
              onChange={(e) => setChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                applyChange();
              }}
              aria-label="Change the team"
              placeholder="Change the team… e.g. add a designer, drop the analyst"
              maxLength={500}
              disabled={changing}
              className="h-9 min-w-0 flex-1 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm"
            />
            <button
              type="button"
              onClick={applyChange}
              disabled={changing || !change.trim()}
              className="h-9 shrink-0 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm font-semibold disabled:opacity-50"
            >
              {changing ? 'Changing…' : 'Apply'}
            </button>
          </div>
          {changeError && (
            <span role="alert" className="text-xs text-[var(--bad-fg)]">
              {changeError}
            </span>
          )}
        </div>
        <p className="m-0 text-xs text-[var(--muted)]">
          {fresh ? `Creates ${plural(fresh, 'new cloud agent', 'new cloud agents')}. They use credits only when they work.` : 'No new agents.'}{' '}
          Connect tools now or later from Apps.
        </p>
        {toolsFor && (
          <ToolPicker
            role={roleName(toolsFor)}
            onClose={() => setToolsFor(null)}
            connected={connected}
            login={login}
            chosen={new Set(template.roles.filter((r) => r.key === toolsFor).flatMap(toolsOf))}
            recommended={new Set(template.roles.find((r) => r.key === toolsFor)?.tools)}
            onToggle={(app, on) => {
              setAppNames((n) => ({ ...n, [app.slug]: app.name }));
              setAdded((a) => ({ ...a, [toolsFor]: on ? [...(a[toolsFor] ?? []), app.slug] : (a[toolsFor] ?? []).filter((s) => s !== app.slug) }));
            }}
          />
        )}
      </>
    );
  }

  const back = step === 'team' ? 'template' : 'name';
  const nextLabel =
    step === 'template' && describing
      ? pending
        ? 'Drafting…'
        : edited
          ? 'Next'
          : 'Draft team'
      : pending
        ? 'Creating…'
        : step === 'name'
          ? templatesOn
            ? 'Next'
            : 'Create team'
          : step === 'template'
            ? template
              ? 'Next'
              : 'Create team'
            : 'Create team';
  const dialog = (
      <div
        role="dialog"
        aria-modal={inline ? undefined : true}
        aria-labelledby="new-team-title"
        // Portal events still bubble to the canvas through React; keep its drag and shortcuts out.
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (inline) return;
          e.stopPropagation();
          if (e.key === 'Escape' && !pending) onCancel();
        }}
        className={
          inline
            ? 'flex flex-col gap-3'
            : 'fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm'
        }
      >
        <div
          className={
            inline
              ? undefined
              : 'canvas-pop max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgba(23,22,28,0.2)] sm:p-6'
          }
        >
        <form onSubmit={submit} className="flex flex-col gap-3">
          {templatesOn && (
            <ol aria-label="Steps" className="m-0 flex list-none gap-1.5 p-0 text-xs text-[var(--muted)]">
              {STEPS.map((s, i) => (
                <li key={s.id} aria-current={s.id === step ? 'step' : undefined} className={s.id === step ? 'font-semibold text-[var(--fg)]' : ''}>
                  {i > 0 && <span aria-hidden="true">· </span>}
                  {s.label}
                </li>
              ))}
            </ol>
          )}
          <h2 id="new-team-title" ref={heading} tabIndex={-1} className={`m-0 text-base font-bold outline-none ${step === 'name' ? 'sr-only' : ''}`}>
            {title}
          </h2>
          {body}
          {error && (
            <p role="alert" className="m-0 text-xs text-[var(--bad-fg)]">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={step === 'name' ? onCancel : () => go(back)} disabled={pending} className={secondary}>
              {step === 'name' ? 'Cancel' : 'Back'}
            </button>
            <button type="submit" disabled={pending || !name.trim()} className={primary}>
              {nextLabel}
            </button>
          </div>
        </form>
        </div>
      </div>
  );
  // A big modal over the page, outside the zoomed canvas: inside it the dialog shrank with the zoom.
  return inline ? <section aria-label="New team">{dialog}</section> : createPortal(dialog, document.body);
}

/** Screen 7 (Empty.dc.html): First-run empty state on the canvas. */
export function EmptyCanvasCard({ ws, me, hasAgents, canJoin, onCreateTeam }: {
  ws: string;
  me: AvatarOf;
  hasAgents: boolean;
  /** Open channels are listed below; point the newcomer at them. */
  canJoin?: boolean;
  onCreateTeam: () => void;
}) {
  const action = 'inline-flex min-h-12 items-center justify-center rounded-xl bg-[var(--accent)] px-5 text-base font-semibold text-white';
  return (
    <section aria-label="Your first team" onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto mx-auto flex w-full max-w-xl flex-col items-center gap-5 rounded-[28px] border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-8 text-center">
      <Avatar who={me} className="size-20 rounded-full" />
      <h1 className="m-0 text-2xl font-bold tracking-tight">{hasAgents ? 'Create your first team' : "This is your crew's home"}</h1>
      <p className="m-0 max-w-md text-base leading-relaxed text-[var(--fg-soft)]">
        {canJoin && 'Your workspace already has channels. Join one below, or start your own. '}
        {hasAgents ? 'Your agents are connected. Create a team, then choose who works together. You can also message agents directly without a team.' : 'Add an agent to get started. Connect one you already use for free, or choose an agent Parly runs for you.'}
      </p>
      {hasAgents ? <button type="button" onClick={onCreateTeam} className={action}>Create your first team</button>
        : <Link href={`${wsHref(ws)}/connect`} scroll={false} className={action}>Add an agent</Link>}
    </section>
  );
}

/** Drag / Leave confirmation modal (Add / Move instead / Cancel + role). */
export function ConfirmTeamMemberDialog({
  pending,
  agentsById,
  teams,
  dropRole,
  onChangeRole,
  onApply,
  onCancel,
}: {
  pending: PendingAction;
  agentsById: Map<string, AvatarOf & { name: string }>;
  teams: CanvasTeam[];
  dropRole: string;
  onChangeRole: (role: string) => void;
  onApply: (moveInstead: boolean) => void;
  onCancel: () => void;
}) {
  const a = agentsById.get(pending.agentId);
  if (!a) return null;
  if (pending.kind === 'remove') {
    const fromTeam = teams.find((t) => t.channelId === pending.fromTeamId);
    if (!fromTeam) return null;
    return (
      // Wrapper stops canvas panning: React events bubble through the DOM tree even from the top layer.
      <div onPointerDown={(e) => e.stopPropagation()}>
        <Dialog open onClose={onCancel} title={`Take ${a.name} out of ${fromTeam.name}?`}>
          <div className="flex items-center gap-3">
            <Avatar who={a} className="size-12 shrink-0" />
            <p className="m-0 text-sm leading-relaxed text-[var(--fg-soft)]">
              It leaves {fromTeam.name} and #{fromTeam.name}. Its other teams stay as they are.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-10.5 cursor-pointer rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onApply(false)}
              className="h-10.5 cursor-pointer rounded-[10px] bg-[var(--accent)] px-4.5 text-sm font-semibold text-white"
            >
              Take out
            </button>
          </div>
        </Dialog>
      </div>
    );
  }
  const toTeam = teams.find((t) => t.channelId === pending.toTeamId);
  const fromTeam = pending.fromTeamId ? teams.find((t) => t.channelId === pending.fromTeamId) : undefined;
  if (!toTeam) return null;
  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.target === e.currentTarget && onCancel()}
      className="absolute inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-[rgba(23,22,28,0.18)] p-4 backdrop-blur sm:items-center"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Confirm"
        className="canvas-pop flex w-[min(440px,calc(100vw-32px))] flex-col gap-3.5 rounded-[20px] bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgba(23,22,28,0.2)]"
      >
        <div className="flex items-center gap-3">
          <Avatar who={a} className="size-12 shrink-0" />
          <span className="text-[17px] font-bold">Add {a.name} to {toTeam.name}?</span>
        </div>
        <p className="m-0 text-sm leading-relaxed text-[var(--fg-soft)]">
          {a.name} joins {toTeam.name} and #{toTeam.name} as a member.
          {fromTeam ? ` ${a.kind === 'human' ? 'They stay' : 'It stays'} in ${fromTeam.name}.` : ''}
          {a.kind === 'human' ? ' They can see new messages from now on.' : ' Joining doesn\u2019t wake it; it hears new messages from now on.'}
        </p>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
          Role in {toTeam.name} (optional)
          <input
            type="text"
            value={dropRole}
            onChange={(e) => onChangeRole(e.target.value)}
            name="role"
            autoComplete="off"
            placeholder="e.g. implementer, reviewer, lead"
            maxLength={40}
            className="rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-sm text-[var(--fg)] outline-none focus:border-[var(--accent)]"
          />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-10.5 cursor-pointer rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm"
          >
            Cancel
          </button>
          {fromTeam && (
            <button
              type="button"
              onClick={() => onApply(true)}
              className="h-10.5 cursor-pointer rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm hover:bg-[var(--subtle)]"
            >
              Move instead
            </button>
          )}
          <button
            type="button"
            onClick={() => onApply(false)}
            className="h-10.5 cursor-pointer rounded-[10px] bg-[var(--accent)] px-4.5 text-sm font-semibold text-white"
          >
            Add to {toTeam.name}
          </button>
        </div>
      </div>
    </div>
  );
}

type AppLogin = { open: (slug: string) => void; busy: string | null; note: ReactNode };

/**
 * Connects an app the way Apps does, without leaving the dialog: its login page in a popup.
 * When the popup closes (or the window regains focus) `onDone` re-reads what's connected.
 */
function useAppLogin(ws: string, onDone: () => void): AppLogin {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ error: string } | { blocked: string } | null>(null);
  const watch = useRef<ReturnType<typeof setInterval> | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const refresh = () => done.current();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      if (watch.current) clearInterval(watch.current);
    };
  }, []);
  async function open(slug: string) {
    setProblem(null);
    setBusy(slug);
    // Open the window now, in the click, so the browser doesn't block it; the login URL comes after.
    const win = window.open('', 'parly-app-login', 'popup,width=560,height=720');
    const res = await appLoginUrl(ws, slug);
    setBusy(null);
    if (!res.ok) {
      win?.close();
      setProblem({ error: res.error });
      return;
    }
    if (!win || win.closed) {
      setProblem({ blocked: res.url });
      return;
    }
    win.location.href = res.url;
    if (watch.current) clearInterval(watch.current);
    watch.current = setInterval(() => {
      if (!win.closed) return;
      if (watch.current) clearInterval(watch.current);
      watch.current = null;
      done.current();
    }, 500);
  }
  const note = problem ? (
    <p role="alert" className="m-0 text-xs text-[var(--bad-fg)]">
      {'error' in problem ? (
        `Couldn't start the login: ${problem.error}`
      ) : (
        <>
          Your browser blocked the login window.{' '}
          <a href={problem.blocked} target="_blank" rel="noopener" className="underline">
            Open the login
          </a>
        </>
      )}
    </p>
  ) : null;
  return { open: (slug) => void open(slug), busy, note };
}

type FoundApp = Awaited<ReturnType<typeof findApps>>[number];

/** "+ Add tools" on a role: search every app and add it to that role's agent (signing in first if it isn't connected), over the new team dialog. */
function ToolPicker({
  role,
  onClose,
  connected,
  login,
  chosen,
  recommended,
  onToggle,
}: {
  role: string;
  onClose: () => void;
  connected: Set<string> | null;
  login: AppLogin;
  chosen: Set<string>;
  recommended: Set<string>;
  onToggle: (app: { slug: string; name: string }, on: boolean) => void;
}) {
  const [q, setQ] = useState('');
  const [apps, setApps] = useState<FoundApp[] | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => void findApps(q).then((found) => live && setApps(found)), q.trim() ? 300 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return createPortal(
    <div
      role="dialog"
      aria-modal
      aria-labelledby="tool-picker-title"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/30 p-4"
    >
      <div className="canvas-pop flex max-h-[80dvh] w-full max-w-lg flex-col gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_24px_60px_rgba(23,22,28,0.2)]">
        <div className="flex items-center justify-between gap-2">
          <h3 id="tool-picker-title" className="m-0 text-base font-bold">
            Tools for {role}
          </h3>
          <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-sm text-[var(--muted)] hover:text-[var(--fg)]">
            Done
          </button>
        </div>
        <input
          autoFocus
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search apps…"
          aria-label="Search apps"
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
        {login.note}
        <ul className="m-0 flex min-h-0 list-none flex-col gap-1 overflow-y-auto p-0">
          {apps === null ? (
            <li className="px-1 py-2 text-sm text-[var(--muted)]">Loading…</li>
          ) : apps.length === 0 ? (
            <li className="px-1 py-2 text-sm text-[var(--muted)]">{q.trim() ? 'No apps match.' : 'No apps to show.'}</li>
          ) : (
            apps.map((a) => (
              <li key={a.slug} className="flex items-center gap-3 rounded-lg px-1 py-1.5">
                {a.logo ? (
                  <img src={a.logo} alt="" width={28} height={28} className="size-7 shrink-0 rounded-md object-contain" loading="lazy" referrerPolicy="no-referrer" />
                ) : (
                  <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-md bg-[var(--border)] text-xs font-bold uppercase">
                    {a.name.slice(0, 1)}
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-semibold">{a.name}</span>
                  {a.description && <span className="truncate text-xs text-[var(--muted)]">{a.description}</span>}
                </span>
                {recommended.has(a.slug) && connected?.has(a.slug) ? (
                  <span className="text-xs text-[var(--muted)]">✓ Added</span>
                ) : chosen.has(a.slug) && connected?.has(a.slug) ? (
                  <button
                    type="button"
                    onClick={() => onToggle(a, false)}
                    aria-label={`Remove ${a.name}`}
                    className="rounded-full bg-[var(--border)] px-3 py-1 text-xs font-semibold"
                  >
                    ✓ Added
                  </button>
                ) : connected?.has(a.slug) ? (
                  <button type="button" onClick={() => onToggle(a, true)} className="rounded-full border border-[var(--border-strong)] px-3 py-1 text-xs font-semibold hover:bg-[var(--border)]">
                    Add
                  </button>
                ) : a.connectable ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (!chosen.has(a.slug)) onToggle(a, true);
                      login.open(a.slug);
                    }}
                    disabled={login.busy === a.slug}
                    title={a.keyed ? `Opens Composio's page, where you paste your ${a.name} key. It's kept there, never in Parly.` : undefined}
                    className="rounded-full border border-[var(--border-strong)] px-3 py-1 text-xs font-semibold hover:bg-[var(--border)] disabled:opacity-60"
                  >
                    {login.busy === a.slug ? 'Signing in…' : a.keyed ? 'Add key' : 'Connect'}
                  </button>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
