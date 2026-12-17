import { HubError } from '../lib/errors.js';

/** Telegram's 4096-character limit on message text, with room for sender prefix and truncation suffix. */
const MAX_TELEGRAM_TEXT = 4000;

interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TelegramFile {
  file_id: string;
  file_size?: number;
  mime_type?: string;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: { id: number | string; type?: string; title?: string };
  text?: string;
  caption?: string;
  voice?: TelegramFile;
  audio?: TelegramFile & { file_name?: string };
  reply_to_message?: { message_id: number; message_thread_id?: number; forum_topic_created?: { name?: string } };
  forum_topic_created?: { name?: string };
  forum_topic_edited?: { name?: string };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

export function formatTelegramSender(u: TelegramUser | undefined): string {
  if (!u) return 'Telegram user';
  const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (u.username) return `@${u.username}`;
  return `Telegram user ${u.id}`;
}

/** Escapes `<`, `>`, and `&` for Telegram `parse_mode: 'HTML'`. */
function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Formats an outbound Parly message for Telegram `parse_mode: 'HTML'`, with a bold sender header
 * (`<b>Sender</b>\n<body>`) and HTML-escaped body truncated within Telegram's 4096-character limit
 * without splitting surrogate pairs or HTML entities.
 */
export function formatTelegramOutbound(body: string, sender?: string): string {
  const header = sender ? `<b>${escapeTelegramHtml(sender)}</b>\n` : '';
  const budget = Math.max(0, MAX_TELEGRAM_TEXT - header.length);
  let cut = body.length > budget ? body.slice(0, budget) : body;
  if (cut.length > 0) {
    const last = cut.charCodeAt(cut.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  }
  let escaped = escapeTelegramHtml(cut);
  while (escaped.length > budget && cut.length > 0) {
    const overflow = escaped.length - budget;
    const drop = Math.max(1, Math.ceil(overflow / 5));
    cut = Array.from(cut).slice(0, -drop).join('');
    escaped = escapeTelegramHtml(cut);
  }
  return `${header}${escaped}`;
}

/**
 * Parses and validates a Telegram link input: accepts a numeric `chatId` (e.g. `-1001234567890`), a `@username`,
 * `chatId:topicId`, or a pasted Telegram group/topic link (`https://t.me/c/<internalId>/<topicId>` or `https://t.me/<group>/<topicId>`).
 */
export function parseTelegramLinkInput(input: {
  chatId?: string;
  topicId?: number | string;
}): { chatId: string; topicId?: number } {
  let rawChatId = (input.chatId ?? '').trim();
  let rawTopic = input.topicId;

  if (/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)/i.test(rawChatId)) {
    throw new HubError(
      'invalid',
      'Telegram invite links do not include a chat ID: paste a message/topic link (t.me/c/…) or enter the chat ID (-100…)',
    );
  }

  const privateLink = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/c\/(\d+)(?:\/(\d+)(?:\/\d+)?)?\/?(?:\?.*)?$/i.exec(rawChatId);
  if (privateLink) {
    rawChatId = `-100${privateLink[1]}`;
    if ((rawTopic === undefined || rawTopic === '') && privateLink[2]) {
      rawTopic = privateLink[2];
    }
  } else {
    const publicLink =
      /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([A-Za-z][A-Za-z0-9_]{3,31})(?:\/(\d+)(?:\/\d+)?)?\/?(?:\?.*)?$/i.exec(
        rawChatId,
      );
    if (publicLink && !['c', 'joinchat', 'addstickers', 'share'].includes(publicLink[1]!.toLowerCase())) {
      rawChatId = `@${publicLink[1]}`;
      if ((rawTopic === undefined || rawTopic === '') && publicLink[2]) {
        rawTopic = publicLink[2];
      }
    } else if ((rawTopic === undefined || rawTopic === '') && rawChatId.includes(':')) {
      const [c, t] = rawChatId.split(':', 2);
      rawChatId = (c ?? '').trim();
      if (t?.trim()) rawTopic = t.trim();
    }
  }

  if (!rawChatId) throw new HubError('invalid', 'Provide a Telegram chatId to link');
  if (!/^-?\d+$/.test(rawChatId) && !/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(rawChatId)) {
    throw new HubError(
      'invalid',
      'Provide a valid Telegram chat ID (e.g. -1001234567890 or @group) or a t.me/c/… topic link',
    );
  }

  let topicId: number | undefined;
  if (rawTopic !== undefined && rawTopic !== '') {
    const parsed = Number(rawTopic);
    if (!Number.isInteger(parsed) || parsed <= 0) throw new HubError('invalid', 'topicId must be a positive integer');
    topicId = parsed;
  }
  return { chatId: rawChatId, ...(topicId !== undefined ? { topicId } : {}) };
}
