/**
 * Plain-number reference for FathomMarket (mode A). The encrypted market must produce exactly these fills and
 * balances. It mirrors the contract's rules with bigints, so any difference is a bug in one of the two.
 */
export const UINT64_MAX = 2n ** 64n - 1n;
export const MIN_SIZE = 1_000n;

export interface Ladder {
  basePrice: bigint; // price of tick 0, whole dollars
  tickSize: bigint;
  numTicks: number;
}

export interface RefOrder {
  trader: string;
  isBuy: boolean;
  size: bigint; // base units requested
  tick: number; // encrypted limit, 0..255
  cancelled?: boolean;
}

export interface RefFill {
  locked: bigint;
  effective: bigint;
  fill: bigint;
}

export const PRICE_CAP = 100_000n;
/** Largest order size for any ladder: products size * price stay below 2^64 with price <= PRICE_CAP. */
export const MAX_SIZE = UINT64_MAX / PRICE_CAP;

/** The size limits of a market. FathomMemeMarket has its own; the matching rules are the same. */
export interface SizeRules {
  minSize: bigint;
  maxSize: bigint;
}
export const FATHOM_RULES: SizeRules = { minSize: MIN_SIZE, maxSize: MAX_SIZE };

export const MEME_TICKS = 41;
export const MEME_PRICE_CAP = 1_000_000n;
export const MEME_RULES: SizeRules = { minSize: 10n, maxSize: UINT64_MAX / MEME_PRICE_CAP };

export const maxPrice = (l: Ladder) => l.basePrice + BigInt(l.numTicks - 1) * l.tickSize;

/**
 * The ladder a batch gets when its first order arrives: the feed answer rounded to the nearest tick sits at
 * index numTicks / 2. Null where the contract would revert (too low, or above PRICE_CAP).
 */
export function ladderAt(answer: bigint, tickSize: bigint, numTicks: number, decimals = 8): Ladder | null {
  const step = tickSize * 10n ** BigInt(decimals);
  const centre = ((answer + step / 2n) / step) * tickSize;
  const below = BigInt(Math.floor(numTicks / 2)) * tickSize;
  if (centre <= below) return null;
  const l = { basePrice: centre - below, tickSize, numTicks };
  return maxPrice(l) <= PRICE_CAP ? l : null;
}

/** FathomMemeMarket's ladder: 41 ticks of 1% of the opening price, rounded, at least 1. Null where it would revert. */
export function memeLadderAt(answer: bigint, decimals = 8): Ladder | null {
  const scale = 10n ** BigInt(decimals);
  const percent = (answer + 50n * scale) / (100n * scale);
  const tickSize = percent === 0n ? 1n : percent;
  const step = tickSize * scale;
  const centre = ((answer + step / 2n) / step) * tickSize;
  const below = BigInt(Math.floor(MEME_TICKS / 2)) * tickSize;
  if (centre <= below) return null;
  const l = { basePrice: centre - below, tickSize, numTicks: MEME_TICKS };
  return maxPrice(l) <= MEME_PRICE_CAP ? l : null;
}

/** Feed answer (with `decimals`) rounded to the nearest tick, as `referenceTick(batchId)` does on that batch's ladder. Null if it would revert. */
export function referenceTick(l: Ladder, answer: bigint, decimals = 8): { tick: number; price: bigint } | null {
  const scale = 10n ** BigInt(decimals);
  const low = l.basePrice * scale;
  const high = maxPrice(l) * scale;
  if (answer < low || answer > high) return null;
  const step = l.tickSize * scale;
  const tick = (answer - low + step / 2n) / step;
  return { tick: Number(tick), price: l.basePrice + tick * l.tickSize };
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * `l` is the batch's own ladder (see ladderAt). Locks funds for each order in placement order, unlocks cancelled ones, then settles the batch.
 * `balances` maps `${trader}:${'base'|'quote'}` to free vault balances and is updated in place.
 */
export function matchBatch(
  l: Ladder,
  orders: RefOrder[],
  answer: bigint,
  balances: Map<string, bigint>,
  rules: SizeRules = FATHOM_RULES,
): RefFill[] {
  const top = maxPrice(l);
  const key = (t: string, asset: 'base' | 'quote') => `${t}:${asset}`;
  const get = (k: string) => balances.get(k) ?? 0n;
  const add = (k: string, x: bigint) => balances.set(k, get(k) + x);

  const placed = orders.map((o) => {
    const k = key(o.trader, o.isBuy ? 'quote' : 'base');
    const size = min(o.size, rules.maxSize);
    const wanted = o.isBuy ? size * top : size;
    const locked = min(wanted, get(k));
    balances.set(k, get(k) - locked);
    let effective = o.isBuy ? locked / top : locked;
    if (effective < rules.minSize) effective = 0n;
    return { ...o, locked, effective, fill: 0n };
  });

  for (const o of placed.filter((x) => x.cancelled)) add(key(o.trader, o.isBuy ? 'quote' : 'base'), o.locked);

  const ref = referenceTick(l, answer);
  if (!ref) throw new Error('price outside the ladder: settlement would revert');
  const { tick, price } = ref;
  const live = placed.filter((x) => !x.cancelled);
  const buys = live.filter((x) => x.isBuy);
  const sells = live.filter((x) => !x.isBuy);
  const eligible = (o: (typeof live)[number]) => ((o.isBuy ? o.tick >= tick : o.tick <= tick) ? o.effective : 0n);
  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const volume = buys.length > 0 && sells.length > 0 ? min(sum(buys.map(eligible)), sum(sells.map(eligible))) : 0n;

  for (const side of [buys, sells]) {
    let remaining = volume;
    for (const o of side) {
      const f = min(eligible(o), remaining);
      remaining -= f;
      o.fill = f;
      if (o.isBuy) {
        add(key(o.trader, 'base'), f);
        add(key(o.trader, 'quote'), o.locked - f * price);
      } else {
        add(key(o.trader, 'quote'), f * price);
        add(key(o.trader, 'base'), o.locked - f);
      }
    }
  }
  return placed.map(({ locked, effective, fill }) => ({ locked, effective, fill }));
}
