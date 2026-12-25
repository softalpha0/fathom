// What it costs to move MemePriceFeed's price by 5% and 10%, for the recorded pool and for larger ones.
//   node evidence/fourmeme/twap-cost.ts
// Reads evidence/data/fourmeme/launch.json, writes evidence/data/fourmeme/twap-cost.json. No network, no key.
//
// The pool holds Q WBNB against T tokens, and T x Q stays constant in a swap. Raising the pool price by a factor k
// takes Q (sqrt(k) - 1) WBNB. The feed averages over a window of W seconds, 1,800 at the shortest, so to raise the
// average by m the pool price must be up by m for the whole window, or by m W / d for d seconds of it.
// If someone trades the pool back to the market price, the attacker is left with tokens bought too dear and loses
// Q (s - 1)^2 / s, where s = sqrt(k). If nobody does, the attacker trades back alone and loses only the two swap
// fees of 0.25% of the amount (PancakeSwap V2's fee; the fee's own effect on the pool is ignored).
import { readFileSync, writeFileSync } from 'node:fs';

const { pool } = JSON.parse(readFileSync('evidence/data/fourmeme/launch.json', 'utf8')) as {
  pool: { wbnbReserve: string; bnbUsd: string; block: string };
};
const WINDOW = 1_800;
const FEE = 0.0025;
const bnb = Number(pool.bnbUsd);
const round = (x: number, digits = 4) => Number(x.toPrecision(digits));

interface Row {
  move: string;
  heldSeconds: number;
  poolPriceTimes: number;
  capitalUsd: number;
  lossIfNobodyTradesBackUsd: number;
  lossIfTradedBackOnceUsd: number;
}
function cost(quoteUsd: number, move: number, seconds: number): Row {
  const k = 1 + (move * WINDOW) / seconds;
  const s = Math.sqrt(k);
  const capital = quoteUsd * (s - 1);
  return {
    move: `+${(move * 100).toFixed(0)}%`,
    heldSeconds: seconds,
    poolPriceTimes: round(k),
    capitalUsd: round(capital),
    lossIfNobodyTradesBackUsd: round(2 * FEE * capital),
    lossIfTradedBackOnceUsd: round((quoteUsd * (s - 1) ** 2) / s),
  };
}

const ours = Number(pool.wbnbReserve) * bnb;
const pools = [ours, 10_000, 100_000, 1_000_000].map((quoteUsd, i) => ({
  pool: i === 0 ? 'our testnet pool' : 'example',
  wbnbSideUsd: round(quoteUsd),
  rows: [0.05, 0.1].flatMap((m) => [WINDOW, 60, 1].map((d) => cost(quoteUsd, m, d))),
}));
const out = {
  script: 'evidence/fourmeme/twap-cost.ts',
  kind: 'calculated from the recorded pool, not run on chain',
  windowSeconds: WINDOW,
  bnbUsd: bnb,
  poolBlock: pool.block,
  // The other way is harder: a price cannot fall below 0, so lowering the average by m takes at least m x W seconds.
  secondsNeededToLower: { '-5%': 0.05 * WINDOW, '-10%': 0.1 * WINDOW },
  pools,
};
writeFileSync('evidence/data/fourmeme/twap-cost.json', JSON.stringify(out, null, 2) + '\n');
for (const p of pools) {
  console.log(`${p.pool}: $${p.wbnbSideUsd} on the WBNB side`);
  console.table(p.rows);
}
