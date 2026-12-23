/**
 * Every random choice of the reference check, drawn from the seed alone, with no chain and no wallet.
 *
 * The draws are made in a fixed order and shuffles use Fisher-Yates, which calls rand() a known number of times.
 * An earlier version shuffled with `array.sort(() => rand() - 0.5)`: how often and in which order the engine calls
 * that comparator depends on its sort implementation, so the same seed gave different batches on Node 26 (540
 * fills) and on Node 24 in CI (536 fills). test/reference/ReferencePlan.ts pins this plan's fingerprint.
 */
import { createHash } from 'node:crypto';

import { MIN_SIZE } from './matcher.ts';

export const DEFAULT_SEED = 20261220;
export const PLAN_TRADERS = 8;
export const PLAN_CAP = 6; // FathomMarket.MAX_ORDERS_PER_SIDE
export const PLAN_TICKS = 10; // FathomMarket's ladder: 10 ticks
const UNIT = 1_000_000n;

/** mulberry32: small and deterministic, so a failing batch can be replayed with REF_SEED. */
export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates on a copy: exactly a.length - 1 draws, the same on every engine. */
export function shuffle<T>(a: readonly T[], rand: () => number): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface PlannedOrder {
  trader: number; // index into the test's traders
  isBuy: boolean;
  size: bigint;
  tick: number; // 0..9, or 255 (outside the ladder)
  cancelled: boolean;
}

export interface PlannedBatch {
  /** Feed answer (8 decimals) when the first order arrives: it centres the batch's ladder. */
  opening: bigint;
  orders: PlannedOrder[];
  /** In [0, 1): where in the ladder the settlement price falls. */
  settleDraw: number;
}

export interface Plan {
  deposits: { base: bigint; quote: bigint }[]; // per trader, base units and quote units
  batches: PlannedBatch[];
}

export function planRun(seed: number, batches: number, topPrice: bigint): Plan {
  const rand = rng(seed);
  const int = (n: number) => Math.floor(rand() * n);
  // Uneven starting balances, so some orders are capped by funds and some traders have nothing.
  const deposits = Array.from({ length: PLAN_TRADERS }, () => {
    const base = BigInt(int(20)) * UNIT;
    const quote = BigInt(int(20)) * UNIT * topPrice;
    return { base, quote };
  });
  const out: PlannedBatch[] = [];
  for (let n = 0; n < batches; n++) {
    // A random opening price in $400..$500.
    const opening = 400n * 10n ** 8n + BigInt(int(100_000)) * 10n ** 5n;
    const buys = int(PLAN_CAP + 1);
    const sells = int(PLAN_CAP + 1);
    const sides = shuffle([...Array<boolean>(buys).fill(true), ...Array<boolean>(sells).fill(false)], rand);
    // One order per trader per side: each side draws from its own shuffle of the traders.
    const everyone = [...Array(PLAN_TRADERS).keys()];
    const queue = { buy: shuffle(everyone, rand), sell: shuffle(everyone, rand) };
    const orders = sides.map((isBuy): PlannedOrder => {
      const trader = (isBuy ? queue.buy : queue.sell).pop();
      if (trader === undefined) throw new Error('more orders than traders');
      const r = rand();
      const size = r < 0.1 ? MIN_SIZE - 1n : r < 0.15 ? 2n ** 64n - 1n : BigInt(1 + int(8)) * UNIT;
      const tick = r > 0.95 ? 255 : int(PLAN_TICKS);
      return { trader, isBuy, size, tick, cancelled: rand() < 0.1 };
    });
    out.push({ opening, orders, settleDraw: rand() });
  }
  return { deposits, batches: out };
}

/** Orders that settle (not cancelled): each one's fill is compared with the reference. */
export const checkedFills = (p: Plan, batches = p.batches.length) =>
  p.batches.slice(0, batches).reduce((s, b) => s + b.orders.filter((o) => !o.cancelled).length, 0);

/** sha256 of the plan, so any change in what the seed produces is visible. */
export const fingerprint = (p: Plan) =>
  createHash('sha256')
    .update(JSON.stringify(p, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)))
    .digest('hex');
