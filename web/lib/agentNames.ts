/**
 * The name the hub would give: `name` if none of `taken` matches it (ignoring case), else the first free
 * "base 2", "base 3"…, where base is `name` without a trailing number.
 * ponytail: copy of nextFreeName in src/registry/fields.ts (web can't import hub code); test/agentNames.test.ts checks they agree.
 */
export function nextFreeName(name: string, taken: string[], max = 64): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const base = name.replace(/ \d+$/, '');
  for (let n = 2; ; n++) {
    const next = `${base.slice(0, max - String(n).length - 1)} ${n}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}
