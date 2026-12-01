'use client';

import { useMemo, useRef, useState, useTransition } from 'react';
import { applyTeamDraft, fetchTeamDraft, type TeamAssignment, type TeamProgress } from '@/lib/actions';
import type { CanvasAgent, CanvasBox, SlackChannelOption } from '@/lib/hub';
import {
  TEAM_DRAFT_CHIPS,
  autoAssignRoles,
  fallbackTeamDraft,
  type TeamDraft,
} from '@/lib/teamDraft';
import Link from 'next/link';

type Step = 'describe' | 'review';

function toAssignments(map: Record<string, string | undefined>): Record<string, TeamAssignment> {
  const out: Record<string, TeamAssignment> = {};
  for (const [key, id] of Object.entries(map)) {
    out[key] = id ? { agentId: id } : null;
  }
  return out;
}

function assignmentAgentId(a: TeamAssignment | undefined): string | undefined {
  if (a && 'agentId' in a) return a.agentId;
  return undefined;
}

/**
 * Two-screen New team wizard (UX v2.1): Describe → Review & create.
 * Create needs a lead; skills/processes stay collapsed; Slack is a secondary link.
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
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [assignments, setAssignments] = useState<Record<string, TeamAssignment>>({});
  const [selectedSkills, setSelectedSkills] = useState<number[]>([]);
  const [selectedProcesses, setSelectedProcesses] = useState<number[]>([]);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [addForRole, setAddForRole] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [resume, setResume] = useState<TeamProgress | null>(null);
  const [pending, startTransition] = useTransition();
  const draftGen = useRef(0);
  const touchedRoles = useRef(new Set<string>());

  const bots = useMemo(
    () => agents.filter((a) => a.kind !== 'human' && !a.webhookChannel && !a.scheduler),
    [agents],
  );
  const siblingHosts = useMemo(
    () => bots.filter((a) => a.hostsSiblings && a.presence.state === 'listening'),
    [bots],
  );

  const leadKey = draft?.roles.find((r) => r.isLead)?.key;
  const leadAssigned = leadKey ? Boolean(assignments[leadKey]) : false;
  const canCreate = Boolean(draft && leadAssigned && !pending && !loadingDraft);

  const goReview = () => {
    const text = description.trim();
    if (!text || loadingDraft) return;
    setError(null);
    setDraftNotice(null);
    setResume(null);
    touchedRoles.current = new Set();
    setStep('review');
    setLoadingDraft(true);
    const gen = ++draftGen.current;
    const skeleton = fallbackTeamDraft(text);
    setDraft(skeleton);
    setAssignments(toAssignments(autoAssignRoles(skeleton.roles, bots)));
    setSelectedSkills([]);
    setSelectedProcesses([]);
    void fetchTeamDraft(ws, text)
      .then(({ draft: d, notice }) => {
        if (gen !== draftGen.current) return;
        setDraft((prev) => {
          // Keep a name the user edited while Gemini was filling.
          if (prev && prev.name !== skeleton.name) return { ...d, name: prev.name };
          return d;
        });
        const suggested = toAssignments(autoAssignRoles(d.roles, bots));
        setAssignments((prev) => {
          const next = { ...suggested };
          for (const key of touchedRoles.current) {
            if (key in prev) next[key] = prev[key]!;
          }
          return next;
        });
        setSelectedSkills(
          d.skills
            .map((s, i) => (s.recommended ? i : -1))
            .filter((i) => i >= 0)
            .slice(0, 5),
        );
        setSelectedProcesses(
          d.processes
            .map((p, i) => (p.recommended ? i : -1))
            .filter((i) => i >= 0)
            .slice(0, 5),
        );
        if (notice) setDraftNotice(notice);
        setLoadingDraft(false);
      })
      .catch(() => {
        if (gen !== draftGen.current) return;
        setLoadingDraft(false);
      });
  };

  const resetToDescribe = () => {
    draftGen.current += 1;
    setLoadingDraft(false);
    setStep('describe');
    setResume(null);
    setError(null);
    setDraftNotice(null);
  };

  const handleCancel = () => {
    if (compact) {
      if (step === 'review') resetToDescribe();
      return;
    }
    onCancel();
  };

  const setRoleAssignment = (roleKey: string, value: TeamAssignment) => {
    touchedRoles.current.add(roleKey);
    setAssignments((a) => ({ ...a, [roleKey]: value }));
  };

  const cancelDraftFill = () => {
    draftGen.current += 1;
    setLoadingDraft(false);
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

  if (step === 'describe') {
    return (
      <div className={shell} role="dialog" aria-label="Describe the team">
        <h2 className="m-0 text-base font-bold text-[var(--fg)]">New team</h2>
        <label className="flex flex-col gap-1.5 text-[13px] text-[var(--fg-soft)]">
          What should this team do?
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value.slice(0, 2000))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                goReview();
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
        <div className="flex justify-end gap-2 pt-1">
          {!compact && (
            <button type="button" onClick={handleCancel} className="h-11 rounded-[10px] border border-[var(--border-strong)] px-3.5 text-sm">
              Cancel
            </button>
          )}
          <button
            type="button"
            disabled={!description.trim()}
            onClick={goReview}
            className="h-11 rounded-[10px] bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-50"
          >
            Continue
          </button>
        </div>
      </div>
    );
  }

  const skillCount = selectedSkills.length;
  const processCount = selectedProcesses.length;
  const skillTotal = (draft?.skills.length ?? 0) + (draft?.processes.length ?? 0);

  return (
    <div className={shell} role="dialog" aria-label="Review and create team">
      <div className="flex items-start gap-2">
        <button type="button" onClick={resetToDescribe} className="mt-0.5 text-sm text-[var(--muted)] underline">
          Back
        </button>
        <div className="min-w-0 flex-1">
          <label className="sr-only" htmlFor="team-name">
            Team name
          </label>
          <input
            id="team-name"
            value={draft?.name ?? ''}
            onChange={(e) => setDraft((d) => (d ? { ...d, name: e.target.value.slice(0, 40) } : d))}
            className="w-full border-0 bg-transparent text-lg font-bold text-[var(--fg)] outline-none"
          />
          {loadingDraft && (
            <p className="m-0 text-xs text-[var(--muted)]">
              Filling in suggestions…
              <button type="button" className="ml-2 underline" onClick={cancelDraftFill}>
                Use basic template
              </button>
            </p>
          )}
          {!loadingDraft && draftNotice && <p className="m-0 text-xs text-[var(--bad-fg)]">{draftNotice}</p>}
          {!loadingDraft && !draftNotice && draft?.source === 'fallback' && (
            <p className="m-0 text-xs text-[var(--muted)]">Basic template — edit anything below.</p>
          )}
        </div>
      </div>

      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {(draft?.roles ?? []).map((role) => {
          const assignment = assignments[role.key];
          const agentId = assignmentAgentId(assignment);
          const addingFrom = assignment && 'addFrom' in assignment ? assignment.addFrom : undefined;
          const host = addingFrom ? bots.find((a) => a.id === addingFrom) : undefined;
          const agent = agentId ? bots.find((a) => a.id === agentId) : undefined;
          return (
            <li key={role.key} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-sm font-semibold text-[var(--fg)]">
                    {role.title}
                    {role.isLead ? <span className="ml-1 text-xs font-normal text-[var(--accent-ink)]">· lead</span> : null}
                  </p>
                  <p className="m-0 text-xs text-[var(--muted)]">{role.fit}</p>
                </div>
                <select
                  aria-label={`Who fills ${role.title}`}
                  value={agentId ?? ''}
                  onChange={(e) => setRoleAssignment(role.key, e.target.value ? { agentId: e.target.value } : null)}
                  className="min-h-11 max-w-[160px] rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-sm"
                >
                  <option value="">{role.isLead ? 'Pick a lead…' : 'Assign later'}</option>
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              {addingFrom && (
                <p className="mt-1 m-0 text-xs text-[var(--muted)]">
                  Will add an agent on {host?.name ?? 'this client'} (same computer and subscription). Connecting… after create — seconds if it&apos;s running, up to 24h if the computer is off.
                </p>
              )}
              {!assignment && (
                <div className="mt-2">
                  {addForRole === role.key ? (
                    <div className="flex flex-col gap-1 text-xs">
                      {siblingHosts.map((h) => (
                        <button
                          key={h.id}
                          type="button"
                          className="min-h-11 self-start text-left text-[var(--accent-ink)] underline"
                          onClick={() => {
                            setRoleAssignment(role.key, { addFrom: h.id });
                            setAddForRole(null);
                          }}
                        >
                          Add agent on {h.name}
                        </button>
                      ))}
                      <Link href={connectHref(ws)} className="min-h-11 content-center text-[var(--accent-ink)] underline">
                        Add a cloud agent
                      </Link>
                      <Link href={connectHref(ws)} className="min-h-11 content-center text-[var(--accent-ink)] underline">
                        Connect an agent on this computer
                      </Link>
                      <button type="button" className="self-start text-[var(--muted)] underline" onClick={() => setAddForRole(null)}>
                        Close
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="min-h-11 text-xs font-medium text-[var(--accent-ink)]" onClick={() => setAddForRole(role.key)}>
                      + Add agent
                    </button>
                  )}
                </div>
              )}
              {agent && agent.presence.state !== 'listening' && (
                <p className="mt-1 m-0 text-xs text-[var(--muted)]">May show Connecting… after create if it isn’t listening yet.</p>
              )}
            </li>
          );
        })}
      </ul>

      {skillTotal > 0 && (
        <div className="rounded-xl border border-[var(--border)] px-3 py-2">
          <button type="button" className="flex min-h-11 w-full items-center justify-between text-left text-sm" onClick={() => setSkillsOpen((o) => !o)}>
            <span>
              {skillCount} skill{skillCount === 1 ? '' : 's'} · {processCount} process{processCount === 1 ? '' : 'es'} · Edit
            </span>
            <span className="text-[var(--muted)]">{skillsOpen ? 'Hide' : 'Show'}</span>
          </button>
          {skillsOpen && (
            <ul className="mt-1 flex list-none flex-col gap-1 p-0">
              {(draft?.skills ?? []).map((s, i) => (
                <li key={`s-${i}`}>
                  <label className={`flex min-h-11 items-start gap-2 text-sm${resume ? ' opacity-60' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selectedSkills.includes(i)}
                      disabled={Boolean(resume)}
                      onChange={(e) =>
                        setSelectedSkills((cur) => (e.target.checked ? [...cur, i] : cur.filter((x) => x !== i)))
                      }
                      className="mt-1"
                    />
                    <span>
                      <span className="font-medium">{s.name}</span>
                      <span className="block text-xs text-[var(--muted)]">{s.description}</span>
                    </span>
                  </label>
                </li>
              ))}
              {(draft?.processes ?? []).map((p, i) => (
                <li key={`p-${i}`}>
                  <label className={`flex min-h-11 items-start gap-2 text-sm${resume ? ' opacity-60' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selectedProcesses.includes(i)}
                      disabled={Boolean(resume)}
                      onChange={(e) =>
                        setSelectedProcesses((cur) => (e.target.checked ? [...cur, i] : cur.filter((x) => x !== i)))
                      }
                      className="mt-1"
                    />
                    <span>
                      <span className="font-medium">{p.name}</span>
                      <span className="block text-xs text-[var(--muted)]">{p.description}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="rounded-xl border border-[var(--border)] px-3 py-2">
        <button type="button" className="flex min-h-11 w-full items-center justify-between text-left text-sm" onClick={() => setDetailsOpen((o) => !o)}>
          <span>Details</span>
          <span className="text-[var(--muted)]">{detailsOpen ? 'Hide' : 'Show'}</span>
        </button>
        {detailsOpen && draft && (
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

      {slackChannels && slackChannels.length > 0 && (
        <p className="m-0 text-xs text-[var(--muted)]">
          {/* ponytail: Slack stays off the main path; link from team settings after create. */}
          <Link href={`/w/${encodeURIComponent(ws)}`} className="underline">
            Link a Slack channel
          </Link>{' '}
          after create (optional).
        </p>
      )}

      {!leadAssigned && <p className="m-0 text-xs text-[var(--bad-fg)]">Connect or add a lead agent</p>}
      {error && (
        <p className="m-0 text-xs text-[var(--bad-fg)]">
          {error}
          {resume ? ' — tap Retry to continue from where it stopped.' : ''}
        </p>
      )}

      <div className="sticky bottom-0 flex justify-end gap-2 bg-[var(--surface)] pt-2">
        <button type="button" onClick={handleCancel} className="h-11 rounded-[10px] border border-[var(--border-strong)] px-3.5 text-sm">
          Cancel
        </button>
        <button
          type="button"
          disabled={!canCreate}
          onClick={create}
          className="h-11 rounded-[10px] bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-50"
        >
          {pending ? 'Creating…' : resume ? 'Retry' : 'Create team'}
        </button>
      </div>
    </div>
  );
}

function connectHref(ws: string): string {
  // ponytail: local helper; routes.ts has no connectHref
  return `/w/${encodeURIComponent(ws)}/connect`;
}
