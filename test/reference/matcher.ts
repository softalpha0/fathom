/**
 * Plain-text reference for FathomMarket (mode A). The encrypted market must produce exactly these fills.
 * It mirrors the contract's rules in clear numbers, so any difference is a bug in one of them.
 */
export const UINT64 = 2n ** 64n;

export interface MarketParams {
  ladderFloor: bigint;
  tickSize: bigint;
  minSize: bigint;
}

export interface RefOrder {
  trader: string;
  isBuy: boolean;
  size: bigint; // base units requested
  tick: number; // limit, tick index 0..255
  cancelled?: boolean;
}

export interface RefFill {
  locked: bigint;
  effective: bigint;
  fill: bigint;
}

export const maxPrice = (p: MarketParams) => p.ladderFloor + 255n * p.tickSize;

/** Price rounded down to the ladder, as `referenceTick()` does. */
export function referenceTick(p: MarketParams, feedWhole: bigint): { tick: number; price: bigint } {
  const tick = Number((feedWhole - p.ladderFloor) / p.tickSize);
  return { tick, price: p.ladderFloor + BigInt(tick) * p.tickSize };
}

/**
 * Locks funds for each order in placement order, then fills the batch.
 * `balances` maps `${trader}:${'base'|'quote'}` to vault balances and is updated in place.
 */
export function matchBatch(
  p: MarketParams,
  orders: RefOrder[],
  feedWhole: bigint,
  balances: Map<string, bigint>,
): RefFill[] {
  const top = maxPrice(p);
  const key = (t: string, asset: 'base' | 'quote') => `${t}:${asset}`;
  const get = (k: string) => balances.get(k) ?? 0n;

  const placed = orders.map((o) => {
    const k = key(o.trader, o.isBuy ? 'quote' : 'base');
    const wanted = o.isBuy ? (o.size * top) % UINT64 : o.size; // euint64 arithmetic wraps
    const locked = wanted < get(k) ? wanted : get(k);
    balances.set(k, get(k) - locked);
    let effective = o.isBuy ? locked / top : locked;
    if (effective < p.minSize) effective = 0n;
    return { ...o, locked, effective, fill: 0n };
  });

  // Cancelled orders get their funds back and are left out of matching.
  for (const o of placed.filter((x) => x.cancelled)) {
    const k = key(o.trader, o.isBuy ? 'quote' : 'base');
    balances.set(k, get(k) + o.locked);
  }

  const { tick, price } = referenceTick(p, feedWhole);
  const live = placed.filter((x) => !x.cancelled);
  const buys = live.filter((x) => x.isBuy);
  const sells = live.filter((x) => !x.isBuy);
  const eligible = (o: (typeof live)[number]) => ((o.isBuy ? o.tick >= tick : o.tick <= tick) ? o.effective : 0n);
  const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);
  const volume = buys.length > 0 && sells.length > 0 ? minBig(sum(buys.map(eligible)), sum(sells.map(eligible))) : 0n;

  for (const side of [buys, sells]) {
    let remaining = volume;
    for (const o of side) {
      const f = minBig(eligible(o), remaining);
      remaining -= f;
      o.fill = f;
      const cost = f * price;
      if (o.isBuy) {
        balances.set(key(o.trader, 'base'), get(key(o.trader, 'base')) + f);
        balances.set(key(o.trader, 'quote'), get(key(o.trader, 'quote')) + o.locked - cost);
      } else {
        balances.set(key(o.trader, 'quote'), get(key(o.trader, 'quote')) + cost);
        balances.set(key(o.trader, 'base'), get(key(o.trader, 'base')) + o.locked - f);
      }
    }
  }
  return placed.map(({ locked, effective, fill }) => ({ locked, effective, fill }));
}

function minBig(a: bigint, b: bigint) {
  return a < b ? a : b;
}
