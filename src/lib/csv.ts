/** Rows as CSV under a header line: one column per key, quoted where a value holds a quote, comma or newline. */
export function csvOf<K extends string>(columns: readonly K[], rows: Record<K, unknown>[]): string {
  const cell = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n');
}
