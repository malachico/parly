'use client';

import { useEffect, useId, useMemo, useRef, useState, useTransition } from 'react';
import { applyTeamDraft, fetchTeamDraft, type TeamAssignment, type TeamProgress } from '@/lib/actions';
import type { CanvasAgent, CanvasBox, SlackChannelOption } from '@/lib/hub';
import {
  TEAM_DRAFT_CHIPS,
  autoAssignRoles,
  fallbackTeamDraft,
  filterAgents,
  unassignedRoles,
  type TeamDraft,
} from '@/lib/teamDraft';
import Link from 'next/link';

type Step = 'describe' | 'team' | 'skills' | 'processes';
const STEPS: { key: Step; label: string }[] = [
  { key: 'describe', label: 'Describe' },
  { key: 'team', label: 'Team' },
  { key: 'skills', label: 'Skills' },
  { key: 'processes', label: 'Processes' },
];

function toAssignments(map: Record<string, string | undefined>): Record<string, TeamAssignment> {
  const out: Record<string, TeamAssignment> = {};
  for (const [key, id] of Object.entries(map)) {
    if (id) out[key] = { agentId: id };
  }
  return out;
}

function assignmentAgentId(a: TeamAssignment | undefined): string | undefined {
  if (a && 'agentId' in a) return a.agentId;
  return undefined;
}

function recommendedIndexes(items: { recommended: boolean }[]): number[] {
  return items
    .map((x, i) => (x.recommended ? i : -1))
    .filter((i) => i >= 0)
    .slice(0, 5);
}

/**
 * New team wizard: Describe → Team → Skills → Processes, then Create.
 * Every remaining role needs an agent (remove a role instead of leaving it empty).
 */
export function TeamWizard({
  ws,
  agents,
  canvas,
  slackChannels,
  onCreated,
  onCancel,
  compact,
}: {
  ws: string;
  agents: CanvasAgent[];
  canvas?: CanvasBox;
  slackChannels?: SlackChannelOption[];
  onCreated: (channelId: string) => void;
  onCancel: () => void;
  /** Cards layout: fill the card, no absolute dialog chrome. */
  compact?: boolean;
}) {
  const [step, setStep] = useState<Step>('describe');
  const [description, setDescription] = useState('');
  /** The description the current draft was made from; Continue only re-drafts when it changes. */
  const [draftFor, setDraftFor] = useState<string | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [assignments, setAssignments] = useState<Record<string, TeamAssignment>>({});
  const [selectedSkills, setSelectedSkills] = useState<number[]>([]);
  const [selectedProcesses, setSelectedProcesses] = useState<number[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [resume, setResume] = useState<TeamProgress | null>(null);
  const [pending, startTransition] = useTransition();
  const draftGen = useRef(0);

  const bots = useMemo(
    () => agents.filter((a) => a.kind !== 'human' && !a.webhookChannel && !a.scheduler),
    [agents],
  );

  const missing = draft ? unassignedRoles(draft.roles, assignments) : [];
  const teamReady = Boolean(draft && !loadingDraft && missing.length === 0 && draft.name.trim());
  const canCreate = teamReady && !pending;

  const applyDraft = (d: TeamDraft) => {
    setDraft(d);
    setAssignments(toAssignments(autoAssignRoles(d.roles, bots)));
    setSelectedSkills(recommendedIndexes(d.skills));
    setSelectedProcesses(recommendedIndexes(d.processes));
  };

  const goTeam = () => {
    const text = description.trim();
    if (!text) return;
    setError(null);
    setStep('team');
    if (text === draftFor && (draft || loadingDraft)) return;
    setDraftNotice(null);
    setResume(null);
    setDraft(null);
    setAssignments({});
    setDraftFor(text);
    setLoadingDraft(true);
    const gen = ++draftGen.current;
    void fetchTeamDraft(ws, text)
      .then(({ draft: d, notice }) => {
        if (gen !== draftGen.current) return;
        applyDraft(d);
        if (notice) setDraftNotice(notice);
        setLoadingDraft(false);
      })
      .catch(() => {
        if (gen !== draftGen.current) return;
        applyDraft(fallbackTeamDraft(text));
        setLoadingDraft(false);
      });
  };

  const applyBasicTemplate = () => {
    draftGen.current += 1;
    applyDraft(fallbackTeamDraft(description));
    setLoadingDraft(false);
  };

  const resetAll = () => {
    draftGen.current += 1;
    setLoadingDraft(false);
    setDraft(null);
    setDraftFor(null);
    setAssignments({});
    setDescription('');
    setStep('describe');
    setResume(null);
    setError(null);
    setDraftNotice(null);
  };

  const handleCancel = () => {
    if (compact) {
      resetAll();
      return;
    }
    onCancel();
  };

  const setRoleAgent = (roleKey: string, agentId: string) => {
    setAssignments((a) => ({ ...a, [roleKey]: { agentId } }));
  };

  const removeRole = (roleKey: string) => {
    setDraft((d) => (d ? { ...d, roles: d.roles.filter((r) => r.key !== roleKey) } : d));
    setAssignments((a) => {
      const { [roleKey]: _, ...rest } = a;
      return rest;
    });
  };

  const create = () => {
    if (!draft || !canCreate) return;
    setError(null);
    startTransition(async () => {
      const checkedDraft: TeamDraft = {
        ...draft,
        skills: draft.skills.filter((_, i) => selectedSkills.includes(i)),
        processes: draft.processes.filter((_, i) => selectedProcesses.includes(i)),
      };
      // ponytail: resume is {channelId?, doneSteps, created}; skill keys are filtered-list indexes.
      const res = await applyTeamDraft(ws, {
        draft: checkedDraft,
        assignments,
        canvas,
        resume: resume ?? undefined,
      });
      if (!res.ok) {
        setError(res.error);
        setResume({ channelId: res.channelId, doneSteps: res.doneSteps, created: res.created });
        return;
      }
      setResume(null);
      onCreated(res.channelId);
    });
  };

  const shell = compact
    ? 'flex flex-col gap-3'
    : 'flex max-h-[min(70vh,560px)] w-full flex-col gap-3 overflow-y-auto';
  const stepIndex = STEPS.findIndex((s) => s.key === step);
  // Later steps open once the draft is in; a half-made Create run pins skills/processes, not navigation.
  const reachable = (s: Step) => s === 'describe' || s === step || (Boolean(draft) && !loadingDraft && (s === 'team' || teamReady));

  const breadcrumb = (
    <nav aria-label="Team setup steps">
      <ol className="m-0 flex list-none flex-wrap items-center gap-1 p-0 text-xs">
        {STEPS.map((s, i) => {
          const current = s.key === step;
          const enabled = !current && reachable(s.key) && !pending;
          return (
            <li key={s.key} className="flex items-center gap-1">
              {i > 0 && (
                <span aria-hidden="true" className="text-[var(--muted)]">
                  →
                </span>
              )}
              <button
                type="button"
                disabled={!enabled}
                aria-current={current ? 'step' : undefined}
                onClick={() => setStep(s.key)}
                className={`min-h-8 rounded-full px-2 ${
                  current
                    ? 'bg-[var(--accent)] font-semibold text-white'
                    : enabled
                      ? 'text-[var(--accent-ink)] underline'
                      : 'text-[var(--muted)]'
                }`}
              >
                {i + 1}. {s.label}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );

  const footer = (next: { label: string; onClick: () => void; disabled: boolean }) => (
    <div className="sticky bottom-0 flex justify-end gap-2 bg-[var(--surface)] pt-2">
      {(!compact || step !== 'describe') && (
        <button type="button" onClick={handleCancel} className="h-11 rounded-[10px] border border-[var(--border-strong)] px-3.5 text-sm">
          Cancel
        </button>
      )}
      {stepIndex > 0 && (
        <button
          type="button"
          disabled={pending}
          onClick={() => setStep(STEPS[stepIndex - 1]!.key)}
          className="h-11 rounded-[10px] border border-[var(--border-strong)] px-3.5 text-sm disabled:opacity-50"
        >
          Back
        </button>
      )}
      <button
        type="button"
        disabled={next.disabled}
        onClick={next.onClick}
        className="h-11 rounded-[10px] bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-50"
      >
        {next.label}
      </button>
    </div>
  );

  if (step === 'describe') {
    return (
      <div className={shell} role="dialog" aria-label="Describe the team">
        <h2 className="m-0 text-base font-bold text-[var(--fg)]">New team</h2>
        {breadcrumb}
        <label className="flex flex-col gap-1.5 text-[13px] text-[var(--fg-soft)]">
          What should this team do?
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value.slice(0, 2000))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                goTeam();
              }
            }}
            rows={3}
            autoFocus
            placeholder="e.g. Ship features for my web app"
            className="min-h-[88px] resize-y rounded-[10px] border border-[var(--accent)] bg-[var(--surface)] px-3 py-2 text-[15px] text-[var(--fg)] outline-none"
          />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {TEAM_DRAFT_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => setDescription(chip)}
              className="min-h-11 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-left text-xs text-[var(--fg)] hover:border-[var(--accent)]"
            >
              {chip}
            </button>
          ))}
        </div>
        {footer({ label: 'Continue', onClick: goTeam, disabled: !description.trim() })}
      </div>
    );
  }

  const header = (
    <div className="flex flex-col gap-1.5">
      <h2 className="m-0 text-base font-bold text-[var(--fg)]">New team</h2>
      {breadcrumb}
    </div>
  );

  if (step === 'team' && (loadingDraft || !draft)) {
    return (
      <div className={shell} role="dialog" aria-label="Drafting your team" aria-busy="true">
        {header}
        <div role="status" className="flex items-center gap-2 text-sm text-[var(--fg-soft)]">
          <span
            aria-hidden="true"
            className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-[var(--border-strong)] border-t-[var(--accent)]"
          />
          Drafting your team…
        </div>
        <ul aria-hidden="true" className="m-0 flex list-none flex-col gap-2 p-0">
          {[0, 1, 2].map((i) => (
            <li key={i} className="flex animate-pulse items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-3">
              <div className="flex flex-1 flex-col gap-1.5">
                <div className="h-3 w-1/3 rounded bg-[var(--border)]" />
                <div className="h-2.5 w-2/3 rounded bg-[var(--border)]" />
              </div>
              <div className="h-9 w-28 rounded-[10px] bg-[var(--border)]" />
            </li>
          ))}
        </ul>
        <p className="m-0 text-xs text-[var(--muted)]">
          This can take a few seconds.
          <button type="button" className="ml-2 underline" onClick={applyBasicTemplate}>
            Use basic template instead
          </button>
        </p>
        {footer({ label: 'Next', onClick: () => {}, disabled: true })}
      </div>
    );
  }

  if (!draft) return null;

  if (step === 'team') {
    return (
      <div className={shell} role="dialog" aria-label="Pick the team">
        {header}
        <div>
          <label className="sr-only" htmlFor="team-name">
            Team name
          </label>
          <input
            id="team-name"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value.slice(0, 40) })}
            placeholder="Team name"
            className="w-full border-0 bg-transparent text-lg font-bold text-[var(--fg)] outline-none"
          />
          {draftNotice && <p className="m-0 text-xs text-[var(--bad-fg)]">{draftNotice}</p>}
          {!draftNotice && draft.source === 'fallback' && (
            <p className="m-0 text-xs text-[var(--muted)]">Basic template — edit anything below.</p>
          )}
        </div>

        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {draft.roles.map((role) => {
            const agentId = assignmentAgentId(assignments[role.key]);
            const agent = agentId ? bots.find((a) => a.id === agentId) : undefined;
            return (
              <li key={role.key} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="m-0 text-sm font-semibold text-[var(--fg)]">
                      {role.title}
                      {role.isLead ? <span className="ml-1 text-xs font-normal text-[var(--accent-ink)]">· lead</span> : null}
                    </p>
                    <p className="m-0 text-xs text-[var(--muted)]">{role.fit}</p>
                  </div>
                  {!role.isLead && (
                    <button
                      type="button"
                      aria-label={`Remove ${role.title}`}
                      title="Remove role"
                      onClick={() => removeRole(role.key)}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-base text-[var(--muted)] hover:bg-[var(--border)] hover:text-[var(--fg)]"
                    >
                      ×
                    </button>
                  )}
                </div>
                <AgentPicker
                  label={`Agent for ${role.title}`}
                  agents={bots}
                  value={agent}
                  onPick={(id) => setRoleAgent(role.key, id)}
                  addHref={connectHref(ws)}
                />
                {agent && agent.presence.state !== 'listening' && (
                  <p className="mt-1 m-0 text-xs text-[var(--muted)]">May show Connecting… after create if it isn’t listening yet.</p>
                )}
              </li>
            );
          })}
        </ul>

        <div className="rounded-xl border border-[var(--border)] px-3 py-2">
          <button
            type="button"
            aria-expanded={detailsOpen}
            className="flex min-h-11 w-full items-center justify-between text-left text-sm"
            onClick={() => setDetailsOpen((o) => !o)}
          >
            <span>Details</span>
            <span className="text-[var(--muted)]">{detailsOpen ? 'Hide' : 'Show'}</span>
          </button>
          {detailsOpen && (
            <div className="flex flex-col gap-2 pb-1">
              <label className="flex flex-col gap-1 text-xs text-[var(--fg-soft)]">
                Description
                <textarea
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value.slice(0, 200) })}
                  rows={2}
                  className="rounded-[10px] border border-[var(--border)] px-2 py-1.5 text-sm text-[var(--fg)]"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-[var(--fg-soft)]">
                Context (agents see this on every message)
                <textarea
                  value={draft.context}
                  onChange={(e) => setDraft({ ...draft, context: e.target.value.slice(0, 1000) })}
                  rows={3}
                  className="rounded-[10px] border border-[var(--border)] px-2 py-1.5 text-sm text-[var(--fg)]"
                />
              </label>
            </div>
          )}
        </div>

        {missing.length > 0 && (
          <p className="m-0 text-xs text-[var(--bad-fg)]">
            Pick an agent for {missing.map((r) => r.title).join(', ')} — or remove the role.
          </p>
        )}
        {!draft.name.trim() && <p className="m-0 text-xs text-[var(--bad-fg)]">Give the team a name.</p>}
        {footer({ label: 'Next', onClick: () => setStep('skills'), disabled: !teamReady })}
      </div>
    );
  }

  const isSkills = step === 'skills';
  const items = isSkills ? draft.skills : draft.processes;
  const selected = isSkills ? selectedSkills : selectedProcesses;
  const setSelected = isSkills ? setSelectedSkills : setSelectedProcesses;
  const noun = isSkills ? 'skill' : 'process';

  return (
    <div className={shell} role="dialog" aria-label={isSkills ? 'Pick skills' : 'Pick processes'}>
      {header}
      <p className="m-0 text-sm text-[var(--fg-soft)]">
        {isSkills
          ? 'Skills teach the team how to do specific work.'
          : 'Processes are step-by-step playbooks the team follows.'}{' '}
        {items.length > 0 && `${selected.length} of ${items.length} selected.`}
      </p>
      {items.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--muted)]">
          No {noun === 'process' ? 'processes' : 'skills'} suggested for this team. You can add them later.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {items.map((it, i) => (
            <li key={`${noun}-${i}`} className="rounded-xl border border-[var(--border)] px-3">
              <label className={`flex min-h-11 items-start gap-2 py-2 text-sm${resume ? ' opacity-60' : ''}`}>
                <input
                  type="checkbox"
                  checked={selected.includes(i)}
                  disabled={Boolean(resume)}
                  onChange={(e) => setSelected((cur) => (e.target.checked ? [...cur, i] : cur.filter((x) => x !== i)))}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium">{it.name}</span>
                  <span className="block text-xs text-[var(--muted)]">{it.description}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      {!isSkills && slackChannels && slackChannels.length > 0 && (
        <p className="m-0 text-xs text-[var(--muted)]">
          {/* ponytail: Slack stays off the main path; link from team settings after create. */}
          <Link href={`/w/${encodeURIComponent(ws)}`} className="underline">
            Link a Slack channel
          </Link>{' '}
          after create (optional).
        </p>
      )}
      {!isSkills && error && (
        <p className="m-0 text-xs text-[var(--bad-fg)]">
          {error}
          {resume ? ' — tap Retry to continue from where it stopped.' : ''}
        </p>
      )}

      {isSkills
        ? footer({ label: 'Next', onClick: () => setStep('processes'), disabled: false })
        : footer({ label: pending ? 'Creating…' : resume ? 'Retry' : 'Create team', onClick: create, disabled: !canCreate })}
    </div>
  );
}

/**
 * Type-to-filter agent combobox. The list opens inline (no portal, so scrolling dialogs don't clip it)
 * and ends with a sticky "Add cloud agent" link. Keys: ↑/↓ move, Enter picks, Escape closes.
 */
function AgentPicker({
  label,
  agents,
  value,
  onPick,
  addHref,
}: {
  label: string;
  agents: CanvasAgent[];
  value: CanvasAgent | undefined;
  onPick: (agentId: string) => void;
  addHref: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const addRef = useRef<HTMLAnchorElement>(null);
  const matches = filterAgents(agents, query);
  // The last index is the "Add cloud agent" footer.
  const count = matches.length + 1;
  const optionId = (i: number) => `${id}-opt-${i}`;

  // Keep the keyboard-highlighted option (agent or footer) visible in the scrolling list.
  useEffect(() => {
    if (open) document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, id]);

  const openList = () => {
    setQuery('');
    setActive(Math.max(0, value ? agents.findIndex((a) => a.id === value.id) : 0));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const pick = (agentId: string) => {
    onPick(agentId);
    close();
  };

  return (
    <div className="mt-2">
      <label className="sr-only" htmlFor={`${id}-input`}>
        {label}
      </label>
      <input
        id={`${id}-input`}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open ? optionId(active) : undefined}
        autoComplete="off"
        value={open ? query : (value?.name ?? '')}
        placeholder={value ? value.name : 'Search agents…'}
        onFocus={openList}
        onClick={() => !open && openList()}
        onBlur={close}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) openList();
            else setActive((i) => (i + 1) % count);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) openList();
            else setActive((i) => (i - 1 + count) % count);
          } else if (e.key === 'Enter') {
            if (!open) return;
            e.preventDefault();
            const m = matches[active];
            if (m) pick(m.id);
            else addRef.current?.click();
          } else if (e.key === 'Escape' && open) {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
        className={`min-h-11 w-full rounded-[10px] border bg-[var(--surface)] px-3 text-sm text-[var(--fg)] outline-none focus:border-[var(--accent)] ${
          value ? 'border-[var(--border-strong)]' : 'border-[var(--bad-fg)]'
        }`}
      />
      {open && (
        // Mouse down here must not blur the input before the click lands.
        <div
          onMouseDown={(e) => e.preventDefault()}
          className="mt-1 flex max-h-56 flex-col overflow-y-auto rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] shadow-[0_8px_20px_rgba(23,22,28,0.12)]"
        >
          <ul id={listId} role="listbox" aria-label={label} className="m-0 list-none p-1">
            {matches.length === 0 && <li className="px-2 py-2 text-xs text-[var(--muted)]">No agents match “{query}”.</li>}
            {matches.map((a, i) => (
              <li
                key={a.id}
                id={optionId(i)}
                role="option"
                aria-selected={value?.id === a.id}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(a.id)}
                className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm ${
                  i === active ? 'bg-[var(--border)]' : ''
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${a.presence.state === 'listening' ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'}`}
                />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                {value?.id === a.id && <span className="text-xs text-[var(--accent-ink)]">✓</span>}
                <span className="sr-only">{a.presence.state === 'listening' ? ' (online)' : ' (offline)'}</span>
              </li>
            ))}
          </ul>
          <div className="sticky bottom-0 mt-auto border-t border-[var(--border)] bg-[var(--surface)] p-1">
            <Link
              ref={addRef}
              id={optionId(matches.length)}
              href={addHref}
              tabIndex={-1}
              onMouseEnter={() => setActive(matches.length)}
              className={`flex min-h-10 items-center rounded-lg px-2 text-sm font-medium text-[var(--accent-ink)] ${
                active === matches.length ? 'bg-[var(--border)]' : ''
              }`}
            >
              + Add cloud agent
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function connectHref(ws: string): string {
  // ponytail: local helper; routes.ts has no connectHref
  return `/w/${encodeURIComponent(ws)}/connect`;
}
