'use client';

import { useRef, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { formatSize } from '@/lib/labels';

/**
 * A link to this message on this conversation's page: a post or reply opens its thread (`?thread=`) scrolled to it,
 * a DM message scrolls to it (`?at=`).
 * ponytail: `at` scrolls only within the loaded window (an old DM message or a reply beyond the thread's first page
 * opens at the end instead); load around `at` in the hub if that matters.
 */
export function messageLink(id: string, thread?: string, href = location.href): string {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  if (thread) url.searchParams.set('thread', thread);
  url.searchParams.set('at', id);
  return url.href;
}

/** The ⋯ on a message: copy its text or a link to it, or see its details (who it went to, who read it). */
export function MessageMenu({
  id,
  thread,
  text,
  at,
  sender,
  files,
  mentions,
  to,
  readBy,
}: {
  id: string;
  thread?: string;
  text: string;
  at: string;
  /** Who sent it, e.g. "Bob (agent · reviewer)". */
  sender: string;
  files?: { name?: string; size?: number }[];
  /** Names it @mentions. */
  mentions: string[];
  /** Agents it went to, when @mentions or the router narrowed it (people always get it); undefined = everyone. */
  to?: string[];
  /** Names of everyone else who has read up to it; undefined when not known here. */
  readBy?: string[];
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const info = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState('');
  // Closes the menu only once copied: `navigator.clipboard` is missing off https, so a failure leaves it open.
  const copy = async (value: string, what: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      setTimeout(() => {
        setCopied('');
        menu.current?.removeAttribute('open');
      }, 800);
    } catch {}
  };
  const item = 'block w-full rounded px-3 py-1.5 text-left text-sm hover:bg-[var(--subtle)]';
  return (
    <>
      <details ref={menu} className="relative">
        <summary aria-label="More actions" title="More actions" className="cursor-pointer list-none rounded px-1 text-sm leading-none text-[var(--muted)] hover:text-[var(--fg)] [&::-webkit-details-marker]:hidden">
          ⋯
        </summary>
        <div className="absolute right-0 z-20 mt-1 w-36 rounded-md border border-[var(--border)] bg-[var(--surface)] py-1 shadow-md">
          <button type="button" className={item} onClick={() => copy(text, 'text')}>{copied === 'text' ? 'Copied' : 'Copy'}</button>
          <button type="button" className={item} onClick={() => copy(messageLink(id, thread), 'link')}>{copied === 'link' ? 'Copied' : 'Copy link'}</button>
          <button
            type="button"
            className={item}
            onClick={() => {
              menu.current?.removeAttribute('open');
              info.current?.showModal();
            }}
          >
            Info
          </button>
        </div>
      </details>
      <dialog
        ref={info}
        aria-label="Message info"
        onClick={(e) => e.target === e.currentTarget && info.current?.close()}
        // Not a quote reply: the dialog sits inside the message's row.
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="m-auto w-[min(28rem,90vw)] rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--fg)] backdrop:bg-black/40"
      >
        <h2 className="mb-3 font-semibold">Message info</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2">
          <dt className="text-[var(--muted)]">From</dt>
          <dd><bdi>{sender}</bdi></dd>
          <dt className="text-[var(--muted)]">Sent</dt>
          <dd>{new Date(at).toLocaleString()}</dd>
          <dt className="text-[var(--muted)]">To</dt>
          <dd>{to ? (to.length ? `${to.join(', ')} and the people here` : 'Only the people here') : 'Everyone in this conversation'}</dd>
          {mentions.length > 0 && (
            <>
              <dt className="text-[var(--muted)]">Mentions</dt>
              <dd>{mentions.join(', ')}</dd>
            </>
          )}
          {readBy && (
            <>
              <dt className="text-[var(--muted)]">Read by</dt>
              <dd>{readBy.length ? readBy.join(', ') : 'No one yet'}</dd>
            </>
          )}
          {files?.length ? (
            <>
              <dt className="text-[var(--muted)]">Files</dt>
              <dd>
                {files.map((f, i) => (
                  <div key={i}>
                    <bdi>{f.name ?? 'file'}</bdi>
                    <span className="text-[var(--muted)]"> · {f.size != null ? formatSize(f.size) : '—'}</span>
                  </div>
                ))}
              </dd>
            </>
          ) : null}
          <dt className="text-[var(--muted)]">ID</dt>
          <dd className="flex items-center gap-2">
            <code className="truncate text-xs">{id}</code>
            <CopyButton value={id} label="Copy message ID" />
          </dd>
        </dl>
        <form method="dialog" className="mt-4 flex justify-end gap-2">
          <button type="button" className="rounded-lg border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--subtle)]" onClick={() => copy(messageLink(id, thread), 'dialog')}>
            {copied === 'dialog' ? 'Copied' : 'Copy link'}
          </button>
          <button className="rounded-lg bg-[var(--accent)] px-3 py-1.5 text-white">Close</button>
        </form>
      </dialog>
    </>
  );
}
