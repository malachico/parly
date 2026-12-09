'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { appsHref, wsHref } from '@/lib/routes';
import { Avatar, type AvatarOf } from '@/components/Avatar';
import { PeoplePicker } from '@/components/PeoplePicker';
import {
  addMyAgentHere,
  channelTemplatesEnabled,
  connectedToolkits,
  createCanvasTeam,
  createChannelFromTemplate,
  editTeamTemplate,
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

/**
 * Screen 5 (NewTeam.dc.html): draw a frame and set up the team in up to three steps — its name, then blank, a
 * template or "Describe your team" (the hub's model drafts one), then who fills each role (a new cloud agent by default).
 * Behind the hub's `channelTemplates` flag: off, it's just the name (a blank channel).
 */
export function NewTeamDialog({
  ws,
  box,
  scale = 1,
  agents,
  onResizeBox,
  onCreated,
  onCancel,
  inline,
}: {
  ws: string;
  box: CanvasBox;
  scale?: number;
  /** A plain block in a card (the phone's cards), not a draggable, resizable frame on the canvas. */
  inline?: boolean;
  /** The workspace's agents (not people): who can fill a template role. */
  agents: (AvatarOf & { name: string })[];
  onResizeBox?: (box: CanvasBox) => void;
  onCreated: (channelId: string, box: CanvasBox) => void;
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
  /** The hub's channelTemplates flag; null until it answers (treated as off). */
  const [templatesOn, setTemplatesOn] = useState<boolean | null>(null);
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Made, but some roles, skills or processes didn't take: say which, then open the team. */
  const [partial, setPartial] = useState<{ channelId: string; failed: TemplateFailure[] } | null>(null);
  const [pending, startTransition] = useTransition();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    void channelTemplatesEnabled().then((on) => live && setTemplatesOn(on));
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: partial is a re-run trigger, so the failure list's heading takes focus too
  useEffect(() => {
    if (step !== 'name') heading.current?.focus();
  }, [step, partial]);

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
      const res = await createChannelFromTemplate(ws, edited ?? template.id, name.trim(), picks, box);
      if (!res.ok) return setError(`Couldn't create the team. Nothing was saved. Try again. (${res.error})`);
      if (res.failed.length) return setPartial({ channelId: res.channelId, failed: res.failed });
      onCreated(res.channelId, box);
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
  const fresh = template ? newAgentCount(template, picks) : 0;
  const title = partial ? 'Team created' : step === 'name' ? 'Name the team' : step === 'template' ? 'Start from' : 'Who fills each role?';

  let body: React.ReactNode;
  if (partial) {
    body = (
      <>
        <p className="m-0 text-sm text-[var(--fg-soft)]">#{slug} is ready, but some of it didn&rsquo;t take:</p>
        <ul className="m-0 flex flex-col gap-1 pl-4 text-sm">
          {partial.failed.map((f) => (
            <li key={f.key}>
              <b>{roleName(f.key)}</b>: {f.code === 'no_credits' ? 'no credits for a new cloud agent. Add one from the bench instead.' : f.reason}
            </li>
          ))}
        </ul>
      </>
    );
  } else if (step === 'name') {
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
        <ul className="m-0 flex max-h-[52vh] list-none flex-col gap-2.5 overflow-y-auto p-0">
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
                  <label className="flex flex-col gap-1 text-sm">
                    <span>
                      <b>{r.name}</b> <span className="text-xs text-[var(--fg-soft)]">{r.blurb}</span>
                    </span>
                    <select
                      value={pick}
                      onChange={(e) => setPicks((p) => ({ ...p, [r.key]: e.target.value }))}
                      className="h-9 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-sm"
                    >
                      <option value="new">New cloud agent · {agentName(name.trim(), r.name)}</option>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id} disabled={takenElsewhere.has(a.id)}>
                          {a.name}
                        </option>
                      ))}
                      <option value="">Leave empty</option>
                    </select>
                  </label>
                  {pick !== '' && (
                    <span className="flex flex-wrap items-center gap-1.5 text-xs">
                      {r.tools.length > 0 && <span className="text-[var(--muted)]">Recommended tools:</span>}
                      {r.tools.map((s) =>
                        connected?.has(s) ? (
                          <span key={s} className="rounded-full bg-[var(--surface)] px-2 py-0.5">
                            ✓ {TOOL_LABELS[s] ?? s}
                          </span>
                        ) : (
                          <a key={s} href={appsHref(ws, s)} target="_blank" rel="noopener" className="rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-0.5 underline-offset-2 hover:underline">
                            Connect {TOOL_LABELS[s] ?? s}
                          </a>
                        ),
                      )}
                      <a href={appsHref(ws)} target="_blank" rel="noopener" className="px-1 py-0.5 text-[var(--accent)] underline-offset-2 hover:underline">
                        + Connect more tools
                      </a>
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
  // ponytail: the dialog lives in the zoomed canvas, so on a phone it shrinks with it; a full-screen sheet if that bites.
  return (
    <section
      aria-label="New team"
      onPointerDown={(e) => {
        if (inline || e.button !== 0) return;
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const startBox = box;
        const onMove = (ev: PointerEvent) => {
          onResizeBox?.({
            ...startBox,
            x: Math.round(startBox.x + (ev.clientX - startX) / scale),
            y: Math.round(startBox.y + (ev.clientY - startY) / scale),
          });
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      }}
      className={inline ? undefined : 'cursor-grab active:cursor-grabbing'}
      style={inline ? undefined : {
        position: 'absolute',
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        borderRadius: 36,
        background: 'rgba(211,235,228,0.55)',
        border: '3px dashed var(--accent)',
        boxSizing: 'border-box',
        zIndex: 25,
      }}
    >
      <div
        role="dialog"
        aria-labelledby="new-team-title"
        onPointerDown={(e) => e.stopPropagation()}
        className={
          inline
            ? 'flex flex-col gap-3'
            : `canvas-pop absolute top-7 left-7 flex cursor-default flex-col gap-3 rounded-[20px] bg-[var(--surface)] p-4 shadow-[0_18px_40px_rgba(23,22,28,0.14)] ${
                step === 'name' ? 'w-[min(400px,calc(100%-56px))]' : 'w-[min(560px,calc(100%-56px))]'
              }`
        }
      >
        <form onSubmit={submit} className="flex flex-col gap-3">
          {!partial && templatesOn && (
            <ol aria-label="Steps" className="m-0 flex list-none gap-1.5 p-0 text-xs text-[var(--muted)]">
              {STEPS.map((s, i) => (
                <li key={s.id} aria-current={s.id === step ? 'step' : undefined} className={s.id === step ? 'font-semibold text-[var(--fg)]' : ''}>
                  {i > 0 && <span aria-hidden="true">· </span>}
                  {s.label}
                </li>
              ))}
            </ol>
          )}
          <h2 id="new-team-title" ref={heading} tabIndex={-1} className={`m-0 text-base font-bold outline-none ${step === 'name' && !partial ? 'sr-only' : ''}`}>
            {title}
          </h2>
          {body}
          {error && (
            <p role="alert" className="m-0 text-xs text-[var(--bad-fg)]">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            {partial ? (
              <button type="button" onClick={() => onCreated(partial.channelId, box)} className={primary}>
                Open team
              </button>
            ) : (
              <>
                <button type="button" onClick={step === 'name' ? onCancel : () => go(back)} disabled={pending} className={secondary}>
                  {step === 'name' ? 'Cancel' : 'Back'}
                </button>
                <button type="submit" disabled={pending || !name.trim() || templatesOn === null} className={primary}>
                  {nextLabel}
                </button>
              </>
            )}
          </div>
        </form>
      </div>
      {!inline && (
        <>
      <div className="absolute bottom-6 left-8 text-[13px] text-[var(--accent-ink)]">
        Next: drag agents in from the bench →
      </div>
      <button
        type="button"
        aria-label="Resize new team frame"
        onPointerDown={(e) => {
          e.stopPropagation();
          const startX = e.clientX;
          const startY = e.clientY;
          const startW = box.w;
          const startH = box.h;
          const onMove = (ev: PointerEvent) => {
            onResizeBox?.({
              ...box,
              w: Math.max(380, Math.round(startW + (ev.clientX - startX) / scale)),
              h: Math.max(320, Math.round(startH + (ev.clientY - startY) / scale)),
            });
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        }}
        style={{
          position: 'absolute',
          right: -9,
          bottom: -9,
          width: 18,
          height: 18,
          borderRadius: 6,
          background: 'var(--surface)',
          border: '3px solid var(--accent)',
          cursor: 'nwse-resize',
        }}
      />
        </>
      )}
    </section>
  );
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
