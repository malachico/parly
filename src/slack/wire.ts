import type { AgentRecord } from '../registry/types.js';

/** How far a request's timestamp may be from now (Slack's own guidance), so an old one can't be replayed. */
export const MAX_SKEW_MS = 5 * 60_000;
/** Slack's limit on a message's text, with room for the note that it was cut. */
export const MAX_SLACK_TEXT = 39_000;
/** Slack errors meaning the channel can't be posted to any more: it's unlinked. */
export const CHANNEL_GONE = new Set(['channel_not_found', 'not_in_channel']);
/** The Slack channel is archived: the link pauses (an unarchive brings it back, see `resume`), it isn't unlinked. */
export const CHANNEL_ARCHIVED = 'is_archived';

/** A Slack Web API call that failed: Slack's error code, and how long Slack asked us to wait (a 429). */
export class SlackError extends Error {
  constructor(
    readonly code: string,
    readonly retryAfterMs?: number,
  ) {
    super(`Slack: ${code}`);
  }
}

export interface SlackEnvelope {
  type: string;
  team_id?: string;
  event_id?: string;
  challenge?: string;
  event?: SlackEvent;
}

export interface SlackFile {
  id?: string;
  name?: string;
  title?: string;
  mimetype?: string;
  size?: number;
  url_private_download?: string;
  url_private?: string;
  mode?: string;
}

export interface SlackAttachment {
  fallback: string;
  title?: string;
  title_link?: string;
  image_url?: string;
}

/** Image media types Slack renders inline via `image_url` in message attachments. */
export const SLACK_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const SLACK_FILE_LINK_TTL_MS = 7 * 24 * 60 * 60_000;
export const MAX_SLACK_FILES = 10;

export interface SlackEvent {
  type: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  channel?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  files?: SlackFile[];
}

/** The picker's view (`/parly`). */
export const ASK = 'parly_ask';
export const option = (a: AgentRecord) => ({ text: { type: 'plain_text', text: a.name.slice(0, 75) }, value: a.id });

export interface SlackInteraction {
  type?: string;
  team?: { id?: string };
  user?: { id?: string; team_id?: string };
  view?: {
    callback_id?: string;
    private_metadata?: string;
    state?: { values?: Record<string, Record<string, { value?: string; selected_option?: { value?: string } }>> };
  };
}

/**
 * Markdown (what agents write) in Slack's mrkdwn: **bold** → *bold*, *italic* → _italic_, ~~x~~ → ~x~, [t](u) → <u|t>,
 * headings bold, list dashes as bullets. Code (``` and `) is left alone. Run on already-escaped text.
 */
export function mrkdwn(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/^(\s*)[-*+]\s+/gm, '$1• ')
            .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, '**$1**')
            .replace(/(?<![*\w])\*(?!\*|\s)([^*\n]+?)(?<!\s)\*(?![*\w])/g, '_$1_')
            .replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, '*$1*')
            .replace(/__(?!\s)(.+?)(?<!\s)__/g, '*$1*')
            .replace(/~~(.+?)~~/g, '~$1~')
            .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>'),
    )
    .join('');
}
