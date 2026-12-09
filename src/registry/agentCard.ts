import { BlockList, isIP } from 'node:net';
import { parseCardAuth, type CardAuth } from '../hub/agentAuth.js';
import { HubError } from '../lib/errors.js';
import type { AgentSkillInfo } from './types.js';

/** Agent cards and agent URLs: fetching a card, splitting a URL, and refusing private hosts (moved out of registry.ts). */
export const AGENT_CARD_PATH = '.well-known/agent-card.json';

export interface FetchedCard {
  name: string;
  description: string;
  skills: AgentSkillInfo[];
  /** What the card says a caller must authenticate with; undefined when it declares nothing. */
  auth?: CardAuth;
}

/** Fetches and minimally validates an agent card. Injectable for tests. */
export type CardFetcher = (baseUrl: string, cardPath: string, fetchImpl?: typeof fetch) => Promise<FetchedCard>;

export const fetchAgentCard: CardFetcher = async (baseUrl, cardPath, fetchImpl = fetch) => {
  const url = `${baseUrl}/${cardPath}`;
  let res: Response;
  try {
    // No redirects: one could lead to a private address after the URL check.
    res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  } catch (err) {
    throw new HubError('invalid', `Could not reach agent card at ${url}: ${(err as Error).message}`);
  }
  if (!res.ok) throw new HubError('invalid', `Agent card at ${url} returned HTTP ${res.status}`);
  const card = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!card || typeof card.name !== 'string') throw new HubError('invalid', `${url} is not a valid A2A agent card`);
  const skills = Array.isArray(card.skills) ? card.skills : [];
  const auth = parseCardAuth(card);
  return {
    name: card.name,
    description: typeof card.description === 'string' ? card.description : '',
    ...(auth ? { auth } : {}),
    skills: skills.map((s: Record<string, unknown>) => ({
      id: String(s.id ?? s.name ?? ''),
      name: String(s.name ?? s.id ?? ''),
      description: typeof s.description === 'string' ? s.description : undefined,
      tags: Array.isArray(s.tags) ? s.tags.map(String) : undefined,
    })),
  };
};

/** Splits "https://x/y/.well-known/agent-card.json" into base + card path; plain URLs get the default path. */
export function splitAgentUrl(raw: string): { url: string; cardPath: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new HubError('invalid', `"${raw}" is not a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HubError('invalid', 'Agent URL must be http(s)');
  }
  const href = parsed.href.replace(/\/+$/, '');
  const idx = href.indexOf('/.well-known/');
  if (idx >= 0) return { url: href.slice(0, idx), cardPath: href.slice(idx + 1) };
  return { url: href, cardPath: AGENT_CARD_PATH };
}

const PRIVATE_RANGES = new BlockList();
for (const cidr of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4']) {
  const [net = '', bits] = cidr.split('/');
  PRIVATE_RANGES.addSubnet(net, Number(bits), 'ipv4');
}
// ::/96 covers :: and ::1. IPv4-mapped (::ffff:a.b.c.d) is matched by BlockList against the IPv4 ranges above;
// an ::ffff:0:0/96 entry here would match every IPv4 address. NAT64 prefixes are refused whole.
for (const cidr of ['::/96', '64:ff9b::/96', '64:ff9b:1::/48', '100::/64', '2001:db8::/32', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8']) {
  const [net = '', bits] = cidr.split('/');
  PRIVATE_RANGES.addSubnet(net, Number(bits), 'ipv6');
}

/**
 * True for hosts that point inside the hub's own network: loopback, private ranges,
 * link-local (incl. the cloud metadata server), and internal names. Registration is open, so
 * on a deployed hub these are refused to avoid using the hub as an SSRF proxy.
 * (Literal checks only; DNS names resolving to private IPs are not caught.)
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return true;
  const v = isIP(host);
  return v !== 0 && PRIVATE_RANGES.check(host, v === 4 ? 'ipv4' : 'ipv6');
}
