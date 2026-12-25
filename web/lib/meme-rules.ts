// The Four.meme market in the words and numbers of its page. No imports, so test/meme/Page.ts can load it.
//
// The contract counts in encrypted units of 200,000 tokens and prices 1,000,000 units in whole dollars. The page never
// shows those: only tokens, and dollars per 1 million tokens.

export const TOKENS_PER_UNIT = 200_000n; // MemeWrapper.rate() without the token's 18 decimals
export const MIN_UNITS = 10n; // FathomMemeMarket.MIN_SIZE: 2,000,000 tokens
export const PER_SIDE = 6; // FathomMemeMarket.MAX_ORDERS_PER_SIDE
const MAX_WINDOW = 60 * 60; // MemePriceFeed.MAX_WINDOW, in seconds
const MIN_WINDOW = 30 * 60; // MemePriceFeed.MIN_WINDOW

const commas = (n: bigint) => n.toLocaleString('en-US');

/** 250n units → "50,000,000" tokens. */
export const tokensText = (units: bigint) => commas(units * TOKENS_PER_UNIT);

/** "50,000,000" tokens → 250n units, rounded down to a whole step of 200,000 tokens. */
export function unitsOf(text: string): bigint {
  const t = text.trim().replaceAll(',', '');
  if (!/^\d+$/.test(t)) throw new Error('Enter a whole number of tokens, like 50,000,000');
  return BigInt(t) / TOKENS_PER_UNIT;
}

/** The contract's price → dollars per 1 million tokens, exact: 4545n → "$0.022725". */
export function priceText(price: bigint): string {
  const millionths = price * 5n; // 1 million tokens are 5 units, and the price is for a million units
  return `$${commas(millionths / 1_000_000n)}.${(millionths % 1_000_000n).toString().padStart(6, '0')}`;
}

/** What the chain says about the price. */
export interface PriceReading {
  /** The error the price or the ladder reverted with. Undefined: there is a price. */
  error?: string;
  /** Unix seconds, all three. */
  now: number;
  lastObservationAt: number;
  closesAt: number;
}
export interface Pause {
  why: string;
  next: string;
}

export function duration(seconds: number): string {
  const m = Math.max(0, Math.round(seconds / 60));
  if (m < 120) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
}

// A new recording can be used once it is 30 minutes old, and by then the last one is too old.
const RESTART = 'Anyone can restart it by calling update() on the price contract. Orders reopen 30 minutes after that.';

/** Why an order placed now would fail, or could not settle. Undefined: the market is open. */
export function pauseOf(p: PriceReading): Pause | undefined {
  const age = p.now - p.lastObservationAt;
  switch (p.error) {
    case undefined:
      if (p.lastObservationAt + MAX_WINDOW > p.closesAt + 60) return undefined;
      // The price still works, but it would run out before this batch can settle.
      return {
        why: `The price was last recorded ${duration(age)} ago, and it expires before this batch could settle.`,
        next: RESTART,
      };
    case 'NotEnoughHistory': {
      // The last recording is itself old enough to use 30 minutes after it was made.
      const wait = MIN_WINDOW - age;
      if (wait > 0)
        return {
          why: 'The price was not recorded for a while and has just restarted. It is an average over at least 30 minutes, so it needs that much new history.',
          next: `Orders reopen in ${duration(Math.max(60, wait))} at the latest.`,
        };
      return {
        why: `The price is too old. It was last recorded ${duration(age)} ago, and the market never uses one older than 60 minutes.`,
        next: RESTART,
      };
    }
    case 'StaleBnbPrice':
      return {
        why: 'The Chainlink BNB/USD price on BSC testnet is over 2 hours old, and the FTMEME price is calculated from it.',
        next: 'Orders reopen by themselves when Chainlink updates it.',
      };
    case 'EmptyPool':
    case 'PriceIsZero':
      return { why: 'The FTMEME pool on PancakeSwap gives no price.', next: 'Orders reopen when it does.' };
    case 'PriceOutsideLadder':
      return {
        why: 'The FTMEME price is outside the range this market can trade in.',
        next: 'Orders reopen when it is back in range.',
      };
    default:
      return { why: 'The market contract does not accept the current price.', next: 'Orders reopen when it does.' };
  }
}

/** What the forms start with. Someone who accepts all of it gets the order they see (test/meme/Page.ts). */
export const MEME_DEFAULTS = {
  deposit: { base: '50,000,000', quote: '100' },
  depositAsset: 'quote',
  order: { isBuy: true, size: '50,000,000' },
} as const;
