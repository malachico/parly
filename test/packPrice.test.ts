import { describe, expect, it } from 'vitest';
import { PACK_PRICE, packPrice } from '../web/lib/labels.js';

/** The packs the billing cards sell: dollars of credit granted, smallest first. '10' is the base pack, at face value. */
const LADDER = ['10', '25', '50', '100'];

const priceOf = (usd: string) => Number(packPrice(usd).slice(1));

describe('top-up pack prices', () => {
  it('sells the base pack at face value and every bigger one at or below it', () => {
    expect(priceOf('10')).toBe(10);
    for (const usd of LADDER) {
      expect(priceOf(usd), `pack ${usd}`).toBeGreaterThan(0);
      expect(priceOf(usd), `pack ${usd}`).toBeLessThanOrEqual(Number(usd));
    }
  });

  it('gets cheaper per credit as the pack grows', () => {
    const perCredit = LADDER.map((usd) => priceOf(usd) / Number(usd));
    for (let i = 1; i < perCredit.length; i++) {
      const here = perCredit[i] ?? 0;
      const before = perCredit[i - 1] ?? 0;
      expect(here, `${LADDER[i]} should cost less per credit than ${LADDER[i - 1]}`).toBeLessThan(before);
    }
  });

  it('prices every pack Paddle can sell, so none falls back to full price', () => {
    // The hub grants `usd x 100` credits for a pack and charges whatever Paddle charges for it, so a key that
    // PACK_PRICE doesn't know silently sells at 1 cent per credit while the page still shows a discount ladder.
    // CI has no Paddle config; a hub that does gets the drift caught here.
    const raw = process.env.PADDLE_PRICES;
    if (!raw) return;
    const topups = (JSON.parse(raw) as { topups?: Record<string, string> }).topups ?? {};
    for (const usd of Object.keys(topups)) {
      if (usd === '10') continue; // the base pack is meant to be at face value
      expect(PACK_PRICE[usd], `Paddle sells a $${usd} pack that packPrice() has no price for (it would show $${usd})`).toBeDefined();
    }
  });

  it('formats a whole price without cents and a fraction with two', () => {
    expect(packPrice('50')).toBe('$40');
    expect(packPrice('25')).toBe('$22.50');
  });
});
