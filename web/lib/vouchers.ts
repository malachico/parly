export type CreditVoucher = {
  code: string;
  kind?: 'comp';
  credits: number;
  months?: number;
  note?: string;
  maxUses: number;
  usedCount: number;
  redeemBefore: string;
  active: boolean;
};
export type VoucherResult = { ok: true; message: string } | { ok: false; error: string };
