import { accountLabel, type AppAccountRow } from '@/lib/appAccounts';

/**
 * Which connected account a trigger (or tool) should use. Hidden when there is only one
 * (hub resolves that alone); required when there are several.
 */
export function AccountPicker({
  accounts,
  appName,
  name = 'account',
}: {
  accounts: AppAccountRow[];
  appName?: string;
  name?: string;
}) {
  if (accounts.length <= 1) {
    return accounts[0] ? <input type="hidden" name={name} value={accounts[0].id} /> : null;
  }
  return (
    <label className="flex flex-col gap-1 text-[13px]">
      Which {appName ?? 'account'}?
      <select name={name} required defaultValue={accounts.find((a) => a.status === 'ACTIVE')?.id ?? accounts[0]?.id} className="input">
        {accounts.map((a, i) => (
          <option key={a.id} value={a.id} disabled={a.status !== 'ACTIVE'}>
            {accountLabel(a, `${appName ?? 'Account'} ${i + 1}`)}
            {a.status !== 'ACTIVE' ? ` (${a.status.toLowerCase()})` : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
