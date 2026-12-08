/** One connected account for an app (contract: MyApp.accounts / trigger-types). */
export type AppAccountRow = { id: string; status: string; label?: string };

/** Prefer `accounts[]`; fall back to singular `account` until hub tracks A/C land. */
export function accountsOf(app: {
  account?: { id: string; status: string; label?: string } | null;
  accounts?: AppAccountRow[] | null;
}): AppAccountRow[] {
  if (app.accounts?.length) return app.accounts;
  if (app.account?.id) return [{ id: app.account.id, status: app.account.status, label: app.account.label }];
  return [];
}

export function accountLabel(a: AppAccountRow, fallback = 'Account'): string {
  return a.label?.trim() || fallback;
}

/** Apps an agent may Write in (lowercase); the rest of its toolkits are Read. Legacy `act: true` means all. Mirrors the hub's writeApps. */
export function writeApps(agent: { tools?: { toolkits: string[]; write?: string[]; act?: boolean } }): string[] {
  const t = agent.tools;
  return t ? (t.write ?? (t.act ? t.toolkits : [])).filter((x) => typeof x === 'string').map((x) => x.toLowerCase()) : [];
}
