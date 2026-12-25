// When is an order too late for the demo bot (/trade) or the market service (/meme) to answer in the same batch?
// Seconds left that it takes: to encrypt and send the order, for the other side to notice it (it looks every 10 s),
// and what the other side itself still needs. No page logic here, so test/meme/Page.ts can check it.

/** From the button to a placed order. The slowest of seven measured on 25 Dec 2026 took 58.4 s (docs/BOTS.md). */
export const ORDER_SECONDS = 60;
export const LOOKS_EVERY = 10;
/** MIN_LEFT in scripts/bots/trader.ts and in services/meme/config.ts. */
export const NEEDS_LEFT = { bnb: 45, meme: 20 };

/** With less than this left in the batch, the page offers to wait for the next one. */
export const LATE_UNDER = { bnb: 120n, meme: 90n };

/** 105n -> "1:45" */
export const clock = (seconds: bigint): string => `${seconds / 60n}:${(seconds % 60n).toString().padStart(2, '0')}`;

/** The step of this ladder with the visitor's price. A new batch can have other steps: undefined if it is not there. */
export function stepOf(prices: readonly bigint[] | undefined, price: bigint | undefined): number | undefined {
  const i = price === undefined ? -1 : (prices?.indexOf(price) ?? -1);
  return i < 0 ? undefined : i;
}
