import { createHash } from 'node:crypto';
import { HubError } from '../lib/errors.js';
import { cleanSkillDescription, cleanSkillInstructions, cleanSkillName } from './fields.js';
import type { SkillRecord } from './types.js';

export type SkillFile = { path: string; content: string };

/** Imported SKILL.md, split into frontmatter fields and body. */
export type ParsedSkillFile = { name?: string; description?: string; instructions: string };

export const SKILL_FILES_MAX = 20;
export const SKILL_FILES_TOTAL_MAX = 200_000;
export const SKILL_IMPORT_BYTES_MAX = 160_000;

/** Decodes UTF-8 strictly (binary is rejected) and splits the YAML frontmatter by hand. */
export function parseSkillFile(bytes: Buffer): ParsedSkillFile {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new HubError('invalid', 'The skill file is not UTF-8 text');
  }
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!m) return { instructions: text.trim() };
  // ponytail: top-level `key: value` plus > and | block scalars only; add a yaml dependency if skills need more.
  const fields: Record<string, string> = {};
  const lines = (m[1] ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(lines[i] ?? '');
    if (!kv?.[1]) continue;
    let value = (kv[2] ?? '').trim();
    if (/^[>|][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(\s|$)/.test(lines[i + 1] ?? '')) block.push((lines[++i] ?? '').trim());
      value = value.startsWith('>') ? block.filter(Boolean).join(' ') : block.join('\n').trim();
    } else if (/^(["']).*\1$/.test(value) && value.length >= 2) {
      value = value.slice(1, -1);
    }
    fields[kv[1]] = value;
  }
  return {
    ...(fields.name ? { name: fields.name } : {}),
    ...(fields.description ? { description: fields.description } : {}),
    instructions: text.slice(m[0].length).trim(),
  };
}

/** sha256 of the original bytes plus companion files, so a changed script also counts as a change. */
export function skillHash(bytes: Buffer, files: SkillFile[] = []): string {
  const h = createHash('sha256').update(bytes);
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) h.update(`\0${f.path}\0${f.content}`);
  return h.digest('hex');
}

const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['API key (sk-)', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
];

/** First secret found, as its type and 1-based line only: never the value. */
export function findSecret(text: string): { type: string; line: number } | undefined {
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    for (const [type, re] of SECRET_PATTERNS) if (re.test(line)) return { type, line: i + 1 };
  }
  return undefined;
}

/** Relative paths inside the skill folder only. */
export function checkSkillFilePath(path: string): string {
  const p = path.replace(/\\/g, '/');
  if (!p || p.length > 300 || p.includes('\0') || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) {
    throw new HubError('invalid', `File path "${path.slice(0, 100)}" must be relative to the skill folder, without ".."`);
  }
  return p;
}

/** Validates companion files and the main body; blocks secrets without echoing them. */
export function checkImport(mainName: string, instructions: string, files: SkillFile[] = []): SkillFile[] {
  if (files.length > SKILL_FILES_MAX) throw new HubError('invalid', `At most ${SKILL_FILES_MAX} companion files`);
  let total = 0;
  const clean = files.map((f) => ({ path: checkSkillFilePath(f.path), content: f.content }));
  for (const [where, text] of [[mainName, instructions], ...clean.map((f) => [f.path, f.content])] as Array<[string, string]>) {
    total += text.length;
    const hit = findSecret(text);
    if (hit) throw new HubError('invalid', `Blocked: ${where} line ${hit.line} looks like a ${hit.type}. Remove it and import again.`);
  }
  if (total - instructions.length > SKILL_FILES_TOTAL_MAX) throw new HubError('invalid', `Companion files are limited to ${SKILL_FILES_TOTAL_MAX} characters in total`);
  return clean;
}

export type ImportArgs = {
  fromFile: string;
  name?: string;
  description?: string;
  source?: string;
  files?: SkillFile[];
  replace?: boolean;
  dryRun?: boolean;
};

type ImportDeps = {
  readOwned: (id: string, maxBytes: number) => Promise<Buffer>;
  ownedSkills: () => Promise<SkillRecord[]>;
  create: (input: { name: string; description: string; instructions: string; source?: string; hash: string; files: SkillFile[] }) => Promise<SkillRecord>;
  update: (id: string, changes: { description: string; instructions: string; source?: string; hash: string; files: SkillFile[] }) => Promise<SkillRecord>;
};

export type ImportStatus = 'new' | 'unchanged' | 'exists' | 'blocked' | 'created' | 'replaced';
export type ImportResult = { status: ImportStatus; name?: string; id?: string; reason?: string; skill?: SkillRecord };

/** create_skill with fromFile: parse, scan, hash, dedupe by name among the caller's own skills. dryRun reports, never saves. */
export async function importSkill(deps: ImportDeps, args: ImportArgs): Promise<ImportResult> {
  let name: string, description: string, instructions: string, files: SkillFile[], hash: string;
  let blockedName = args.name;
  try {
    const bytes = await deps.readOwned(args.fromFile, SKILL_IMPORT_BYTES_MAX);
    const parsed = parseSkillFile(bytes);
    if (!(args.name ?? parsed.name)) throw new HubError('invalid', 'The skill file has no name in its frontmatter; pass name');
    name = cleanSkillName(args.name ?? parsed.name!);
    blockedName = name;
    description = cleanSkillDescription((args.description ?? parsed.description ?? name).slice(0, 300));
    instructions = cleanSkillInstructions(parsed.instructions);
    files = checkImport(name, instructions, args.files ?? []);
    hash = skillHash(bytes, files);
  } catch (err) {
    // ponytail: a blocked upload stays in the file store (Files has no delete yet).
    if (args.dryRun && err instanceof HubError && err.code === 'invalid') return { status: 'blocked', name: blockedName, reason: err.message };
    throw err;
  }
  const body = { description, instructions, ...(args.source ? { source: args.source } : {}), hash, files };
  // ponytail: full scan of the caller's skills per import; add an (ownerId, name) index if owners hold thousands.
  const existing = (await deps.ownedSkills()).find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    if (existing.hash === hash) return { status: 'unchanged', name, id: existing.id };
    if (!args.replace || args.dryRun) return { status: 'exists', name, id: existing.id };
    return { status: 'replaced', name, skill: await deps.update(existing.id, body) };
  }
  if (args.dryRun) return { status: 'new', name };
  return { status: 'created', name, skill: await deps.create({ name, ...body }) };
}
