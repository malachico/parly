'use server';

import { revalidatePath } from 'next/cache';
import { hub, HubError } from '../hub';
import { field } from './helpers';
import { wsHref } from '../routes';
import type { VoucherResult } from '../vouchers';

export async function createCreditVoucher(form: FormData): Promise<VoucherResult> {
  const kind = field(form, 'kind') === 'comp' ? 'comp' : 'credits';
  const opt = (name: string) => field(form, name) || undefined;
  const num = (name: string) => (field(form, name) ? Number(field(form, name)) : undefined);
  try {
    await hub('/admin/vouchers', {
      method: 'POST',
      body: { kind, code: opt('code'), ...(kind === 'comp' ? { months: num('months') } : { credits: num('credits') }), maxUses: num('maxUses'), expiresAt: opt('expiresAt'), note: opt('note') },
    });
    revalidatePath('/admin/vouchers');
    return { ok: true, message: 'Voucher created.' };
  } catch (err) {
    if (err instanceof HubError) return { ok: false, error: err.message };
    return { ok: false, error: 'Unable to create the voucher. Please try again.' };
  }
}

export async function disableCreditVoucher(code: string): Promise<VoucherResult> {
  try {
    await hub(`/admin/vouchers/${encodeURIComponent(code)}/disable`, { method: 'POST' });
    revalidatePath('/admin/vouchers');
    return { ok: true, message: 'Voucher disabled.' };
  } catch (err) {
    return { ok: false, error: err instanceof HubError ? err.message : 'Unable to disable the voucher. Please try again.' };
  }
}

export async function redeemCreditVoucher(form: FormData): Promise<VoucherResult> {
  try {
    const result = await hub<{ creditsAdded: number }>('/me/vouchers/redeem', { method: 'POST', body: { code: field(form, 'code') } });
    revalidatePath('/billing');
    return { ok: true, message: `+${result.creditsAdded.toLocaleString()} credits added to your balance.` };
  } catch (err) {
    return { ok: false, error: err instanceof HubError ? err.message : 'Unable to apply the voucher. Please try again.' };
  }
}

export async function redeemWorkspaceVoucher(workspaceId: string, form: FormData): Promise<VoucherResult> {
  try {
    const r = await hub<{ kind: 'credits'; creditsAdded: number } | { kind: 'comp'; months: number; compUntil: string }>(`/workspaces/${encodeURIComponent(workspaceId)}/voucher`, {
      method: 'POST',
      body: { code: field(form, 'code') },
    });
    revalidatePath(wsHref(workspaceId), 'layout');
    revalidatePath('/billing');
    return {
      ok: true,
      message:
        r.kind === 'comp'
          ? `${r.months} free month${r.months === 1 ? '' : 's'} added. This workspace is free until ${new Date(r.compUntil).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' })}.`
          : `+${r.creditsAdded.toLocaleString()} credits added to this workspace.`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof HubError ? err.message : 'Unable to apply the voucher. Please try again.' };
  }
}

/** The single /billing voucher field: target is "me" or an owned workspace id. */
export async function redeemVoucher(form: FormData): Promise<VoucherResult> {
  const target = field(form, 'target');
  return !target || target === 'me' ? redeemCreditVoucher(form) : redeemWorkspaceVoucher(target, form);
}
