import type { AgentRecord } from '../registry/types.js';
import { checkOutboundUrl } from './agentFetch.js';
import { publicFetch, readBodyCapped } from '../lib/publicFetch.js';

/**
 * Native tools for cloud agents: `web_search` and `fetch_url` (read a public page, SSRF-safe).
 * `fetch_url` is for the hub-controlled SHOWCASE_JUDGE_AGENT_IDS (any public site) and for the agents of a room whose
 * app listed `sites` (those only), never owner-editable toolkit/skill flags.
 */

/** web_search: read-only; any showcase crew agent gets it. Backed by a separate grounded Gemini call in the hub. */
export const WEB_SEARCH_TOOL = {
  name: 'web_search',
  description: "Searches the web (Google) and returns a short researched answer with source links, so you can check facts about a pitch instead of guessing. Use it when you don't know a product/company or a claim needs verifying.",
  parametersJsonSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to search for, e.g. "madgic.ai what does it do" or "SMB bookkeeping automation market"' },
    },
    required: ['query'],
  },
} as const;

export const FETCH_URL_TOOL = {
  name: 'fetch_url',
  description: "Fetches the text of a public https page or file as it is now, so you can read it instead of guessing. Returns the address it ended at and the text; a long page is cut, so pass `find` to get only the parts that mention something. https only; private/internal addresses are refused.",
  parametersJsonSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'A public https URL to read' },
      find: { type: 'string', description: 'Only the parts around this text (upper or lower case), searched in the whole page, e.g. an account id. Each part comes with the number of the line it starts on; the lines around a match may belong to another record.' },
    },
    required: ['url'],
  },
} as const;

/** True when `agent` is one of the hub-configured showcase judges allowed to call `fetch_url`. */
export function isShowcaseJudge(agent: Pick<AgentRecord, 'id'>, judgeIds?: string[]): boolean {
  return Boolean(judgeIds?.length && judgeIds.includes(agent.id));
}

/** Under the tool-result cap (PICKED_RESULT_MAX), with room for JSON escaping. */
const SHOWN_MAX = 20_000;
/** Lower than SHOWN_MAX: pretty-printed JSON is full of quotes and line breaks to escape. */
const MATCHES_SHOWN_MAX = 15_000;
const MATCH_CONTEXT = 250;
const FETCH_MAX_MB = 1;
/** A search shows little of what it reads, and large exchanges' sellers.json files pass 1 MB. */
const FIND_MAX_MB = 5;
const FETCH_MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 10_000;
const FETCH_OK_TYPES = [/^text\//i, /^application\/(json|xml|xhtml\+xml)/i];

/** Each match of `find` with the text around it, as whole lines where they fit: a pretty-printed JSON record spans several lines. */
function matchesIn(text: string, find: string): { found: number; matches: { line: number; text: string }[]; more: boolean } {
  const pieces: { from: number; to: number }[] = [];
  let found = 0;
  let shown = 0;
  let more = false;
  // A regex, not toLowerCase(): lower-casing can change the length of the text and shift every index after it.
  for (const match of text.matchAll(new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'))) {
    const end = match.index + match[0].length;
    let from = Math.max(0, match.index - MATCH_CONTEXT);
    let to = Math.min(text.length, end + MATCH_CONTEXT);
    const lineStart = from > 0 ? text.indexOf('\n', from - 1) + 1 : 0;
    if (lineStart > 0 && lineStart <= match.index) from = lineStart;
    const lineEnd = to < text.length ? text.lastIndexOf('\n', to) : -1;
    if (lineEnd >= end) to = lineEnd;
    const last = pieces.at(-1);
    const joined = last && from <= last.to + 1;
    const added = joined ? Math.max(0, to - last.to) : to - from;
    if (shown + added > MATCHES_SHOWN_MAX) {
      more = true;
      break;
    }
    shown += added;
    found++;
    if (joined) last.to = Math.max(last.to, to);
    else pieces.push({ from, to });
  }
  let line = 1;
  let counted = 0;
  const matches = pieces.map(({ from, to }) => {
    for (let at = text.indexOf('\n', counted); at !== -1 && at < from; at = text.indexOf('\n', at + 1)) line++;
    counted = from;
    return { line, text: text.slice(from, to) };
  });
  return { found, matches, more };
}

/** What the agent is shown of a page. It says when something is left out, so a cut never reads as "not in the file". */
function shownOf(text: string, find: string, readMb: number | undefined): Record<string, unknown> {
  const unread = readMb ? { truncated: true, note: `Only the first ${readMb} MB of this file was read: something missing here may still be further down.` } : {};
  if (find) {
    const { found, matches, more } = matchesIn(text, find);
    return { ...unread, found, ...(more ? { more: `Only the first ${found} matches are shown` } : {}), matches };
  }
  if (text.length <= SHOWN_MAX) return { ...unread, text };
  return { ...unread, cut: `Only the first ${SHOWN_MAX} of ${text.length} characters are shown. Use find to search all of them.`, text: text.slice(0, SHOWN_MAX) };
}

/**
 * SSRF-safe GET of a public https page. `checkOutboundUrl` forces https + rejects private literals; `publicFetch`
 * blocks DNS results that resolve inward (incl. rebinding). Redirects are followed manually so each hop is
 * re-validated (an IP-literal redirect would otherwise skip the DNS guard). Body is capped and must be text-ish.
 * With `sites`, every hop must be on one of those hosts exactly: a subdomain is another site.
 */
export async function fetchUrl(raw: string, fetchImpl: typeof fetch = publicFetch, { find = '', sites }: { find?: string; sites?: string[] } = {}): Promise<Record<string, unknown>> {
  const allowed = (address: string, what: string): URL => {
    const checked = checkOutboundUrl(address, false, what);
    if (sites && !sites.includes(checked.host)) throw new Error(`${what}: ${checked.host} is not one of the sites you may open here (${sites.join(', ')})`);
    return checked;
  };
  let url: URL;
  let asked: string;
  try {
    url = allowed(String(raw ?? ''), 'fetch_url');
    asked = url.toString();
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  try {
    let res: Response | undefined;
    for (let hop = 0; hop <= FETCH_MAX_REDIRECTS; hop++) {
      res = await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { 'user-agent': 'parly', accept: 'text/*, application/json' } });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (hop === FETCH_MAX_REDIRECTS) return { ok: false, error: 'too many redirects' };
        url = allowed(new URL(res.headers.get('location')!, url).toString(), 'fetch_url (redirect)');
        continue;
      }
      break;
    }
    if (!res) return { ok: false, error: 'no response' };
    // Not named `url`: compact() drops that field before the agent sees the result.
    const address = url.toString();
    const ended = { address, ...(address === asked ? {} : { redirected: `${asked} redirects to ${address}` }) };
    if (!res.ok) return { ok: false, error: `the page returned HTTP ${res.status}`, ...ended };
    const type = res.headers.get('content-type') ?? '';
    if (!FETCH_OK_TYPES.some((re) => re.test(type))) return { ok: false, error: `unsupported content type: ${type || 'unknown'} (text/html, text/*, or JSON only)` };
    // Stream the body and cut at the cap so a huge page can't blow up memory.
    if (!res.body) return { ok: false, error: 'empty body' };
    const wanted = find.trim();
    const maxMb = wanted ? FIND_MAX_MB : FETCH_MAX_MB;
    const { bytes, truncated } = await readBodyCapped(res, maxMb * 1_000_000);
    const text = Buffer.from(bytes).toString('utf8');
    return { ok: true, whole: true, data: { ...ended, contentType: type, ...shownOf(text, wanted, truncated ? maxMb : undefined) } };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
