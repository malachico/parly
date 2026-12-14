/** Gemini's token counts (`usageMetadata`). The prompt count includes cached tokens; thoughts bill as output. */
export interface LlmUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  cachedContentTokenCount?: number;
  thoughtsTokenCount?: number;
}


/** USD per million tokens. */
export interface LlmPrices {
  input: number;
  output: number;
}

/** What a call cost, in millionths of a dollar: cached prompt tokens at 5% of the input price (Vertex bills hydrogen's cache reads at $0.25 vs $5). */
export function costMicros(prices: LlmPrices, u: LlmUsage): number {
  const cached = u.cachedContentTokenCount ?? 0;
  const prompt = Math.max(0, (u.promptTokenCount ?? 0) - cached);
  return Math.ceil(prices.input * (prompt + 0.05 * cached) + prices.output * ((u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0)));
}


/** Model routing (flag `model-routing`): light turns run on flash-lite, heavy ones (and every escalation) on hydrogen. */
export const HEAVY_MODEL = 'gemini-4-hydrogen';
export const LIGHT_MODEL = 'gemini-3.5-flash-lite';
export type ModelTier = 'light' | 'heavy';

/** USD per 1M tokens by model. Hydrogen measured from the BQ billing export (2026-12-09); flash-lite as graph/extract.ts. */
export const MODEL_PRICES: Readonly<Record<string, LlmPrices>> = {
  [HEAVY_MODEL]: { input: 1.5, output: 7.5 },
  [LIGHT_MODEL]: { input: 0.1, output: 0.4 },
};

/** A model's prices. One the map doesn't know is billed at hydrogen's rates, with a warning: never $0. */
export function pricesFor(model: string, map: Readonly<Record<string, LlmPrices>> = MODEL_PRICES): LlmPrices {
  const p = map[model];
  if (p) return p;
  console.warn(`llm prices: no price for model ${model}; billing at ${HEAVY_MODEL} rates`);
  return map[HEAVY_MODEL] ?? MODEL_PRICES[HEAVY_MODEL]!;
}
