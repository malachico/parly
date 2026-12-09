'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Avatar, type AvatarOf } from '@/components/Avatar';

export type Person = AvatarOf & { name: string; hint?: string };

type Props = {
  label: string;
  /** Form field name: one hidden input per picked id. */
  name?: string;
  options: Person[];
  /** Which people to offer; humans are `kind === 'human'`. */
  kind?: 'agents' | 'humans' | 'both';
  multiple?: boolean;
  required?: boolean;
  placeholder?: string;
  defaultValue?: string | string[];
  /** Adds a "none" choice with value "" (single mode). */
  emptyOption?: string;
  /** List always shown under the search box instead of a popup (e.g. inside a modal). */
  inline?: boolean;
  hideLabel?: boolean;
  autoFocus?: boolean;
  emptyText?: string;
  onChange?: (ids: string[]) => void;
};

export const isHuman = (p: { kind?: string }) => p.kind === 'human';

/** Filter by kind, then by a case-insensitive substring of name or hint. */
export function filterPeople(options: Person[], kind: Props['kind'], q: string) {
  const s = q.trim().toLowerCase();
  return options.filter(
    (p) => (kind === 'agents' ? !isHuman(p) : kind === 'humans' ? isHuman(p) : true) && (!s || `${p.name} ${p.hint ?? ''}`.toLowerCase().includes(s)),
  );
}

/** The one person/agent picker: autocomplete with a short debounce, single or multiple, agents/humans/both. */
export function PeoplePicker({
  label,
  name,
  options,
  kind = 'both',
  multiple = false,
  required,
  placeholder,
  defaultValue,
  emptyOption,
  inline = false,
  hideLabel = false,
  autoFocus,
  emptyText = 'No match.',
  onChange,
}: Props) {
  const listId = useId();
  const all = useMemo(() => [...(emptyOption ? [{ id: '', name: emptyOption }] : []), ...filterPeople(options, kind, '')], [options, kind, emptyOption]);
  const [ids, setIds] = useState<string[]>(() => (defaultValue === undefined ? (emptyOption ? [''] : []) : [defaultValue].flat()));
  const [open, setOpen] = useState(inline);
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  // A dropdown inside a scrolling card (the new-team modal) would open past the fold; bring it into view.
  useEffect(() => {
    if (open && !inline) listRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, inline]);

  // ponytail: 120ms debounce on a local filter; becomes a server search if lists outgrow memory.
  useEffect(() => {
    const t = setTimeout(() => setQ(query), 120);
    return () => clearTimeout(t);
  }, [query]);

  const matches = useMemo(() => {
    const hits = filterPeople(all, 'both', q);
    return multiple ? hits.filter((p) => !ids.includes(p.id)) : hits;
  }, [all, q, multiple, ids]);
  const picked = ids.map((id) => all.find((p) => p.id === id)).filter((p): p is Person => Boolean(p));
  const single = multiple ? undefined : picked[0];

  const set = (next: string[]) => {
    setIds(next);
    onChange?.(next);
  };
  const pick = (id: string) => {
    set(multiple ? [...ids, id] : [id]);
    setQuery('');
    setQ('');
    // Single: the list goes back to everything, so keep the keyboard cursor on the pick rather than row 0.
    setActive(multiple ? 0 : Math.max(0, all.findIndex((p) => p.id === id)));
    if (!multiple && !inline) setOpen(false);
  };

  const list = (
    <ul
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label={label}
      aria-multiselectable={multiple || undefined}
      className={
        inline
          ? 'flex max-h-72 flex-col overflow-y-auto'
          : 'absolute top-full left-0 z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] py-1 shadow-lg'
      }
    >
      {matches.length === 0 ? (
        <li className="px-3 py-2 text-sm text-[var(--muted)]">{emptyText}</li>
      ) : (
        matches.map((p, i) => (
          <li
            key={p.id || '__none__'}
            id={`${listId}-opt-${i}`}
            role="option"
            aria-selected={ids.includes(p.id)}
            onMouseDown={(e) => {
              e.preventDefault();
              pick(p.id);
            }}
            onMouseEnter={() => setActive(i)}
            // The pick must show on the row itself: an inline list stays open and its box keeps the (empty) query.
            className={`flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm ${
              ids.includes(p.id) ? 'bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]' : i === active ? 'bg-[var(--subtle)]' : ''
            }`}
          >
            {p.id && <Avatar who={p} className="size-6 shrink-0" />}
            <span className="truncate font-medium">{p.name}</span>
            {p.hint && <span className="truncate text-xs text-[var(--muted)]">{p.hint}</span>}
            {ids.includes(p.id) && (
              <span aria-hidden className="ml-auto text-[var(--accent)]">
                ✓
              </span>
            )}
          </li>
        ))
      )}
    </ul>
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <label htmlFor={`${listId}-input`} className={hideLabel ? 'sr-only' : 'block text-sm font-medium'}>
        {label}
      </label>
      {name && (ids.length ? ids : multiple ? [] : ['']).map((id) => <input key={id || '__none__'} type="hidden" name={name} value={id} />)}
      {multiple && picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((p) => (
            <span key={p.id} className="flex items-center gap-1 rounded-full bg-[var(--subtle)] py-0.5 pr-1 pl-1 text-[13px]">
              <Avatar who={p} className="size-5" />
              {p.name}
              <button type="button" aria-label={`Remove ${p.name}`} onClick={() => set(ids.filter((x) => x !== p.id))} className="px-1 text-[var(--muted)] hover:text-[var(--fg)]">
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        <input
          id={`${listId}-input`}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && matches[active] ? `${listId}-opt-${active}` : undefined}
          value={open || multiple ? query : (single?.name ?? '')}
          placeholder={single?.name ?? placeholder ?? 'Search…'}
          // The visible box carries `required`: empty until something (or the none choice) is picked.
          required={required && picked.length === 0}
          disabled={all.length === 0}
          autoComplete="off"
          autoFocus={autoFocus}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onBlur={() => {
            if (!inline) setOpen(false);
            setQuery('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setOpen(true);
              if (matches.length > 0) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
            } else if (open && e.key === 'Enter') {
              // A fresh query may not be filtered yet: take the first live match.
              const hit = q === query ? matches[active] : filterPeople(all, 'both', query).find((p) => !multiple || !ids.includes(p.id));
              if (hit) {
                e.preventDefault();
                pick(hit.id);
              }
            } else if (e.key === 'Backspace' && multiple && !query && ids.length) {
              set(ids.slice(0, -1));
            } else if (open && !inline && e.key === 'Escape') {
              e.preventDefault();
              setOpen(false);
              setQuery('');
            }
          }}
          className={`input w-full ${inline ? '' : 'pr-8'}`}
        />
        {!inline && (
          <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-[var(--muted)]">
            ▾
          </span>
        )}
        {open && !inline && list}
      </div>
      {inline && list}
    </div>
  );
}
