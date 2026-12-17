import { CREDIT_MICROS } from '../billing/billing.js';
import { markedUpMicros } from '../billing/store.js';
import { CHANGE_GAP_MS, type SetResult } from '../chat/activity.js';
import type { LlmUsage } from '../llm/llm.js';
import { toolkitOf } from './composio.js';

/** What a cloud agent is shown doing while a tool runs (#861 label table). */
const TOOL_LABELS: Record<string, string> = {
  read_thread: 'Reading the thread',
  parly_read_channel: 'Reading the channel',
  get_file: 'Reading a file',
  room_document: 'Reading a file',
  web_search: 'Searching the web',
  related: 'Looking up past decisions',
  find_decisions: 'Looking up past decisions',
  upload_file: 'Uploading a file',
  create_upload: 'Uploading a file',
  find_tools: 'Looking for tools',
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A tool call's label: from the table, else "Using {app}" for an app's tool, else "Using {tool}". */
export function toolLabel(name: string, args: Record<string, unknown>, apps: string[]): string {
  const slug = name === 'run_tool' ? String(args.tool ?? '') : name;
  if (TOOL_LABELS[slug]) return TOOL_LABELS[slug];
  if (name.startsWith('github_')) return 'Using GitHub';
  const app = name === 'run_tool' ? toolkitOf(slug, apps) : undefined;
  if (app) return `Using ${capital(app.toLowerCase())}`;
  return `Using ${slug.toLowerCase().replace(/_/g, ' ') || 'a tool'}`;
}

/** Credits as the owner pays them (model cost with the markup), e.g. "0.24 credits". */
export function creditsText(costMicros: number): string {
  const credits = markedUpMicros(costMicros) / CREDIT_MICROS;
  return `${credits > 0 && credits < 0.01 ? '<0.01' : credits.toFixed(2)} credits`;
}

const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** A model call's Actions line: "gemini-3.8-flash · 4.1k in / 620 out · 0.24 credits". */
export function modelCallDetail(model: string, usage: LlmUsage, costMicros: number): string {
  const out = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  return `${model} · ${tokens(usage.promptTokenCount ?? 0)} in / ${tokens(out)} out · ${creditsText(costMicros)}`;
}

/** A tool step's Actions line: fetch_url gives only the host (a URL can carry tokens), anything else its label. */
export function toolStepDetail(name: string, args: Record<string, unknown>, apps: string[]): string {
  if (name === 'fetch_url') {
    try {
      return `Fetching ${new URL(String(args.url)).host}`;
    } catch {
      return 'Fetching a page';
    }
  }
  return toolLabel(name, args, apps);
}

/** The run's last Actions line: how many model calls, what they cost, and why it failed if it did. */
export function runDetail(modelCalls: number, costMicros: number, failure?: string): string {
  const head = `${modelCalls} model call${modelCalls === 1 ? '' : 's'} · ${creditsText(costMicros)}`;
  return failure ? `${head} · ${failure}` : head;
}

/**
 * A run's steps, sent through the write limit (#861 A10). A step inside the change gap of the last one shown is not
 * sent; the newest such one is kept and sent once the gap passes (one timer, one trailing write). Its write goes through
 * the same filter as any tool signal, so after the run's clear it does nothing.
 */
export class RunSteps {
  private shown: string;
  private shownAt: number;
  private pending?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  constructor(
    private readonly send: (text: string) => Promise<SetResult>,
    first = 'Thinking',
  ) {
    this.shown = first;
    this.shownAt = Date.now();
  }

  step(text: string): void {
    if (this.stopped) return;
    if (text === this.shown) {
      this.pending = undefined;
      return;
    }
    if (Date.now() - this.shownAt < CHANGE_GAP_MS) {
      this.hold(text, this.shownAt + CHANGE_GAP_MS - Date.now());
      return;
    }
    this.pending = undefined;
    void this.write(text, false);
  }

  stop(): void {
    this.stopped = true;
    this.pending = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async write(text: string, trailing: boolean): Promise<void> {
    const result = await this.send(text).catch((): SetResult => 'dropped');
    if (result === 'written') {
      this.shown = text;
      this.shownAt = Date.now();
    } else if (result === 'limited' && !trailing) this.hold(text, CHANGE_GAP_MS); // another write was newer
  }

  private hold(text: string, ms: number): void {
    this.pending = text;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const next = this.pending;
      this.pending = undefined;
      if (next && !this.stopped && next !== this.shown) void this.write(next, true);
    }, Math.max(0, ms));
    this.timer.unref?.();
  }
}
