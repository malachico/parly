'use client';

import { useEffect, useId, useState, useTransition } from 'react';
import type { VoucherResult } from '@/lib/vouchers';

function Result({ result }: { result?: VoucherResult }) {
  return result ? <p role={result.ok ? 'status' : 'alert'} className={`text-sm ${result.ok ? 'text-[var(--ok-fg)]' : 'text-[var(--bad-fg)]'}`}>{result.ok ? result.message : result.error}</p> : null;
}

export function CreateVoucherForm({ action }: { action: (form: FormData) => Promise<VoucherResult> }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<VoucherResult>();
  const [credits, setCredits] = useState('');
  const [kind, setKind] = useState<'credits' | 'comp'>('credits');
  return <form className="card space-y-4" onSubmit={(e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    start(async () => { try { const res = await action(data); setResult(res); if (res.ok) { form.reset(); setCredits(''); setKind('credits'); } } catch { setResult({ ok: false, error: 'Request interrupted. Please try again.' }); } });
  }}>
    <h2 className="font-semibold">Create voucher</h2>
    <fieldset disabled={pending} className="grid gap-4 sm:grid-cols-2">
      <label className="space-y-1 text-sm"><span>Kind</span><select className="input w-full" name="kind" value={kind} onChange={(e) => setKind(e.target.value as 'credits' | 'comp')}><option value="credits">Credits</option><option value="comp">Free months (comp)</option></select></label>
      {kind === 'credits'
        ? <label className="space-y-1 text-sm"><span>Credits</span><input className="input w-full" name="credits" aria-label="Credits" aria-describedby="voucher-credit-value" type="number" min="1" step="1" required value={credits} onChange={(e) => setCredits(e.target.value)} /><span id="voucher-credit-value" className="block text-xs text-[var(--muted)]">{Number(credits) > 0 ? `$${(Number(credits) / 100).toFixed(2)} of usage` : '100 credits = $1 of usage'}</span></label>
        : <label className="space-y-1 text-sm"><span>Free months</span><input className="input w-full" name="months" type="number" min="1" max="120" step="1" required /></label>}
      <label className="space-y-1 text-sm"><span>Code (optional)</span><input className="input w-full" name="code" minLength={2} maxLength={40} pattern="[A-Za-z0-9_-]{2,40}" placeholder="Random if empty" autoCapitalize="none" spellCheck={false} autoComplete="off" /></label>
      <label className="space-y-1 text-sm"><span>Maximum uses</span><input className="input w-full" name="maxUses" type="number" min="1" step="1" placeholder="1" /></label>
      <label className="space-y-1 text-sm"><span>Redeem by (end of day UTC, optional)</span><input className="input w-full min-w-0" name="expiresAt" type="date" /></label>
      <label className="space-y-1 text-sm"><span>Note (optional)</span><input className="input w-full" name="note" maxLength={200} autoComplete="off" /></label>
    </fieldset>
    <p className="text-xs text-[var(--muted)]">Once per account or workspace. Granted credits are spent after the monthly allowance and remain until used. Amount, limit and deadline cannot be edited after creation.</p>
    <Result result={result} />
    <button type="submit" disabled={pending} className="btn-primary">{pending ? 'Creating…' : 'Create voucher'}</button>
  </form>;
}

export function DisableVoucherButton({ action }: { action: () => Promise<VoucherResult> }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<VoucherResult>();
  return <div className="space-y-2"><button type="button" className="btn-ghost" disabled={pending || result?.ok} onClick={() => start(async () => { try { setResult(await action()); } catch { setResult({ ok: false, error: 'Request interrupted. Please try again.' }); } })}>{pending ? 'Disabling…' : result?.ok ? 'Disabled' : 'Disable'}</button><Result result={result} /></div>;
}

export type VoucherTarget = { id: string; name: string };

/** One voucher field for /billing. With several targets (your account plus owned workspaces) it asks where to apply; preselects the workspace in the URL hash. */
export function UseVoucherCard({ action, targets }: { action: (form: FormData) => Promise<VoucherResult>; targets: VoucherTarget[] }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<VoucherResult>();
  const [target, setTarget] = useState(targets[0]?.id ?? 'me');
  const inputId = useId();
  const pickId = useId();
  useEffect(() => {
    const fromHash = decodeURIComponent(window.location.hash.slice(1));
    if (targets.some((t) => t.id === fromHash)) setTarget(fromHash);
  }, [targets]);
  const many = targets.length > 1;
  // Collapsed by default (most visits have no voucher); /billing#voucher opens it.
  const [open, setOpen] = useState(false);
  useEffect(() => { if (window.location.hash === '#voucher') setOpen(true); }, []);
  return <details id="voucher" className="card scroll-mt-4" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">Use a voucher</summary>
    <form className="mt-3 space-y-3" onSubmit={(e) => {
    e.preventDefault(); const form = e.currentTarget; const data = new FormData(form);
    start(async () => { try { const res = await action(data); setResult(res); if (res.ok) { form.reset(); document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } } catch { setResult({ ok: false, error: 'Request interrupted. Please try again.' }); } });
  }}>
    {many
      ? <label className="block space-y-1 text-sm" htmlFor={pickId}><span>Apply to</span><select id={pickId} disabled={pending} className="input w-full" name="target" value={target} onChange={(e) => { setTarget(e.target.value); setResult(undefined); }}>{targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      : <input type="hidden" name="target" value={target} />}
    <label className="block text-sm" htmlFor={inputId}>Voucher code</label>
    <div className="flex gap-2"><input id={inputId} disabled={pending} className="input min-w-0 flex-1" name="code" required minLength={2} maxLength={40} placeholder="Enter code" autoCapitalize="none" spellCheck={false} autoComplete="off" /><button type="submit" disabled={pending} className="btn-primary shrink-0">{pending ? 'Applying…' : 'Apply'}</button></div>
    <Result result={result} />
    <p className="text-xs text-[var(--muted)]">{target === 'me' ? 'Adds credits to your account.' : 'Adds credits or free months to the workspace.'} Each voucher works once per account or workspace.</p>
    </form>
  </details>;
}
