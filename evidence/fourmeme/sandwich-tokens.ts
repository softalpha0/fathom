// How many victims of the recorded sandwich scan were trading a token other than BNB, a stablecoin, ETH or BTCB?
//   node evidence/fourmeme/sandwich-tokens.ts
// Reads evidence/fixtures/sandwiches.json, writes evidence/data/fourmeme/sandwich-tokens.json. No network, no key.
// `pnpm verify` runs countTokens() again and compares, and checks each pool's two tokens on BSC mainnet.
//
// The traded token is the side of the pool that is not WBNB or the stablecoin the scan looked for. It counts as
// excluded by its address, never by its name: anyone can call a token USDT. As a second test that needs no list,
// each token's dollar price is worked out from the pool's reserves before the front-run. A dollar stablecoin would be
// near $1, and BNB, ETH or BTCB at hundreds of dollars or more.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import type { Address, Hex } from 'viem';

export const SCAN = 'evidence/fixtures/sandwiches.json';
export const COUNT = 'evidence/data/fourmeme/sandwich-tokens.json';

// Addresses from PancakeSwap's own token lists, read on 24 Dec 2026.
const DEFAULT_LIST = 'https://tokens.pancakeswap.finance/pancakeswap-default.json (v2.16.10)';
const EXTENDED_LIST = 'https://tokens.pancakeswap.finance/pancakeswap-extended.json (v2.16.811)';
export const EXCLUDED: { symbol: string; address: Address; kind: string; source: string }[] = [
  ['WBNB', '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', 'BNB', DEFAULT_LIST],
  ['ETH', '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', 'ETH', DEFAULT_LIST],
  ['BTCB', '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', 'BTCB', DEFAULT_LIST],
  ['USDT', '0x55d398326f99059fF775485246999027B3197955', 'stablecoin', DEFAULT_LIST],
  ['USDC', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 'stablecoin', DEFAULT_LIST],
  ['BUSD', '0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56', 'stablecoin', DEFAULT_LIST],
  ['DAI', '0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3', 'stablecoin', DEFAULT_LIST],
  ['FDUSD', '0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409', 'stablecoin', EXTENDED_LIST],
  ['USD1', '0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d', 'stablecoin', EXTENDED_LIST],
  ['USDe', '0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34', 'stablecoin', EXTENDED_LIST],
  ['TUSD', '0x40af3827F39D0EAcBF4A168f8D4ee67c121D11c9', 'stablecoin', EXTENDED_LIST],
  ['lisUSD', '0x0782b6d8c4551B9760e74c0545a9bCD90bdc41E5', 'stablecoin', EXTENDED_LIST],
].map(([symbol, address, kind, source]) => ({ symbol, address: address as Address, kind, source }));

interface Case {
  pool: Address;
  token0: Address;
  token1: Address;
  victim: { tx: Hex; tokenIn: Address; tokenOut: Address; tokenInDecimals: number; tokenOutDecimals: number };
  reservesBeforeFrontRun: { reserve0: string; reserve1: string };
  tradedToken: { address: Address; symbol: string; onPancakeSwapDefaultList: boolean };
  lossUsd: string;
  usdSource: string;
}
export interface Scan {
  scanned: { fromBlock: string; toBlock: string; fromTime: string; toTime: string };
  defaultList: { tokens: string[]; casesOffList: number };
  cases: Case[];
  zeroLossCases: Case[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isExcluded = (a: Address) => EXCLUDED.some((t) => same(t.address, a));

/** The traded token's price in dollars, from the pool's reserves just before the front-run. */
function priceUsd(c: Case): number {
  const { token0, victim, tradedToken, reservesBeforeFrontRun: r } = c;
  const bought = same(victim.tokenOut, tradedToken.address);
  const [tokenDecimals, otherDecimals] = bought
    ? [victim.tokenOutDecimals, victim.tokenInDecimals]
    : [victim.tokenInDecimals, victim.tokenOutDecimals];
  const [token, other] = same(token0, tradedToken.address) ? [r.reserve0, r.reserve1] : [r.reserve1, r.reserve0];
  // The scan priced the other side: "WBNB at 442.1784 USDT: ..." or "USDT taken as $1".
  const otherUsd = c.usdSource.includes('taken as $1') ? 1 : Number(/^WBNB at ([0-9.]+) USDT/.exec(c.usdSource)?.[1]);
  const price = (Number(other) / 10 ** otherDecimals / (Number(token) / 10 ** tokenDecimals)) * otherUsd;
  if (!(price > 0)) throw new Error(`no price for ${tradedToken.symbol} in ${victim.tx}`);
  return price;
}

export function countTokens(scan: Scan) {
  const { cases, zeroLossCases, scanned, defaultList } = scan;
  const tokens = new Map<string, { address: Address; symbol: string; victims: number; pricesUsd: number[] }>();
  for (const c of cases) {
    const key = c.tradedToken.address.toLowerCase();
    const t = tokens.get(key) ?? { ...c.tradedToken, victims: 0, pricesUsd: [] };
    t.victims++;
    t.pricesUsd.push(priceUsd(c));
    tokens.set(key, t);
  }
  const rows = [...tokens.values()].sort((a, b) => b.victims - a.victims || (a.address < b.address ? -1 : 1));
  const prices = rows.flatMap((t) => t.pricesUsd);
  const digits = (x: number) => Number(x.toPrecision(4));
  const onDefaultList = (a: Address) => defaultList.tokens.some((t) => t.toLowerCase().endsWith(` ${a.toLowerCase()}`));
  return {
    script: 'evidence/fourmeme/sandwich-tokens.ts',
    scan: SCAN,
    venue: 'PancakeSwap V2 only, pools with a WBNB or stablecoin side',
    ...scanned,
    victims: cases.length,
    tradingAnotherToken: cases.filter((c) => !isExcluded(c.tradedToken.address)).length,
    buying: cases.filter((c) => same(c.victim.tokenOut, c.tradedToken.address)).length,
    differentTokens: rows.length,
    victimsInTheFourMostHitTokens: rows.slice(0, 4).reduce((s, t) => s + t.victims, 0),
    offPancakeSwapDefaultList: cases.filter((c) => !onDefaultList(c.tradedToken.address)).length,
    zeroLossCasesKeptApart: {
      cases: zeroLossCases.length,
      tradingAnotherToken: zeroLossCases.filter((c) => !isExcluded(c.tradedToken.address)).length,
    },
    priceCheck: {
      nearOneDollar: prices.filter((p) => p > 0.9 && p < 1.1).length,
      highestUsd: digits(Math.max(...prices)),
      lowestUsd: digits(Math.min(...prices)),
    },
    excluded: EXCLUDED,
    tokens: rows.map(({ address, symbol, victims, pricesUsd }) => ({
      address,
      symbol,
      victims,
      highestPriceUsd: digits(Math.max(...pricesUsd)),
    })),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = countTokens(JSON.parse(readFileSync(SCAN, 'utf8')) as Scan);
  writeFileSync(COUNT, JSON.stringify(out, null, 2) + '\n');
  const { victims, tradingAnotherToken, buying, differentTokens, offPancakeSwapDefaultList, priceCheck } = out;
  console.log({ victims, tradingAnotherToken, buying, differentTokens, offPancakeSwapDefaultList, priceCheck });
  console.log(out.zeroLossCasesKeptApart, out.victimsInTheFourMostHitTokens, `wrote ${COUNT}`);
}
