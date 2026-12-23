// pnpm two-traders: the same kind of order, seen by an observer in public and on Fathom.
//   (a) public: a real BSC mainnet sandwich from evidence/fixtures/sandwiches.json whose victim called the
//       PancakeSwap V2 router. Its calldata is decoded here (token, direction, amount and limit), next to what
//       the sandwich bot took.
//   (b) Fathom: the whale order from the latest testnet attack run (evidence/data/testnet/attacks-*.json): what
//       the same kind of observer reads on BSC testnet.
// Reads BSC mainnet (public RPC, read-only) for (a). Writes evidence/data/two-traders.json.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Hex } from 'viem';
import { createPublicClient, fallback, http } from 'viem';
import { bsc } from 'viem/chains';

import { amountInFor, decodeRouterSwap } from './fixtures/router.ts';
import { MAINNET_RPCS } from './fixtures/rpc.ts';

interface Case {
  block: string;
  pool: string;
  pair: string;
  token0: string;
  reservesBeforeFrontRun: { reserve0: string; reserve1: string };
  victim: {
    tokenIn: string;
    tx: Hex;
    viaPancakeRouter: boolean;
    tokenInSymbol: string;
    tokenOutSymbol: string;
    tokenInDecimals: number;
    tokenOutDecimals: number;
    amountIn: string;
    amountOut: string;
    link: string;
  };
  frontRun: { tx: Hex; link: string };
  backRun: { tx: Hex; link: string };
  victimWouldHaveGot: string;
  loss: string;
  lossUsd: string;
  usdSource: string;
  actorProfitInInputToken: string;
}

const fmt = (v: bigint | string, decimals: number) => {
  const s = BigInt(v)
    .toString()
    .padStart(decimals + 1, '0');
  return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`.replace(/\.?0+$/, '');
};

const fixtures = JSON.parse(readFileSync('evidence/fixtures/sandwiches.json', 'utf8')) as {
  cases: Case[];
  casesFound: number;
  totalLossUsdInScan: string;
  scanned: { fromBlock: string; toBlock: string; fromTime: string; toTime: string; hours: string };
};
const client = createPublicClient({ chain: bsc, transport: fallback(MAINNET_RPCS.map((u) => http(u))) });

// (a) The largest-loss case whose victim called the PancakeSwap V2 router. Only those calls have a public format, so
// only there do we know what the trader asked for. Every one is decoded; one that doesn't decode stops the script,
// because skipping it could change which case is the largest.
const byLoss = [...fixtures.cases].sort((x, y) => Number(y.lossUsd) - Number(x.lossUsd));
const viaRouter = byLoss.filter((c) => c.victim.viaPancakeRouter);
if (!viaRouter.length) throw new Error('no case in the fixture has a victim that called the PancakeSwap V2 router');
const swaps = await Promise.all(
  viaRouter.map(async (c) => {
    const tx = await client.getTransaction({ hash: c.victim.tx });
    return decodeRouterSwap(tx.input, tx.value);
  }),
);
const [c] = viaRouter;
const [swap] = swaps;
// On a longer route the calldata amounts are in tokens other than the pool's.
if (swap.path.length !== 2) throw new Error(`block ${c.block}: the route has ${swap.path.length} tokens, expected 2`);

const inToken = (v: bigint | string) => `${fmt(v, c.victim.tokenInDecimals)} ${c.victim.tokenInSymbol}`;
const outToken = (v: bigint | string) => `${fmt(v, c.victim.tokenOutDecimals)} ${c.victim.tokenOutSymbol}`;
const percent = (part: bigint, whole: bigint) => `${((Number(part) / Number(whole)) * 100).toFixed(2)}%`;
const { reserve0, reserve1 } = c.reservesBeforeFrontRun;
const inIsToken0 = c.token0.toLowerCase() === c.victim.tokenIn.toLowerCase();
const [reserveIn, reserveOut] = (inIsToken0 ? [reserve0, reserve1] : [reserve1, reserve0]).map(BigInt);
const paid = BigInt(c.victim.amountIn);
const expected = BigInt(c.victimWouldHaveGot);
const costBefore = amountInFor(BigInt(c.victim.amountOut), reserveIn, reserveOut);
const exactOutput = swap.kind === 'exact-output';
// "WBNB at 438.2666 USDT: ..." when the pool's quote side is WBNB.
const usdPerWbnb = c.victim.tokenInSymbol === 'WBNB' ? /^WBNB at ([\d.]+) /.exec(c.usdSource)?.[1] : undefined;
const pub = {
  label: 'Real BSC mainnet transactions (chain 56), read from a public RPC.',
  block: c.block,
  pool: c.pool,
  pair: c.pair,
  victimTx: c.victim.link,
  frontRunTx: c.frontRun.link,
  backRunTx: c.backRun.link,
  swapKind: swap.kind,
  observerReadsFromCalldata: {
    function: swap.function,
    direction: `${c.victim.tokenInSymbol} -> ${c.victim.tokenOutSymbol}`,
    path: swap.path,
    fixedAmount: exactOutput ? outToken(swap.fixed) : inToken(swap.fixed),
    limit: exactOutput ? inToken(swap.limit) : outToken(swap.limit),
    slippageAllowed: exactOutput
      ? `${percent(swap.limit - costBefore, costBefore)} above the price before the front-run`
      : `${percent(expected - swap.limit, expected)} below the price before the front-run`,
    deadline: swap.deadline.toString(),
  },
  whatHappened: {
    paid: inToken(paid),
    got: outToken(c.victim.amountOut),
    // The same trade at the pool's reserves before the front-run: constant product, 0.25% fee.
    sameTokensWouldHaveCost: inToken(costBefore),
    samePaymentWouldHaveBought: outToken(expected),
    // The scan's loss, the same for every case and both kinds of swap: the tokens the payment would have bought
    // minus the tokens received, valued at the pool's price before the front-run.
    lossInTokens: outToken(c.loss),
    lossUsd: c.lossUsd,
    usdSource: c.usdSource,
    // The same harm counted as money: what was paid minus what the same tokens would have cost.
    overpaid: inToken(paid - costBefore),
    ...(usdPerWbnb && { overpaidUsd: ((Number(paid - costBefore) / 1e18) * Number(usdPerWbnb)).toFixed(2) }),
    botProfit: `${inToken(c.actorProfitInInputToken)} before gas`,
  },
  scan: {
    record: 'evidence/fixtures/sandwiches.json',
    venue: 'PancakeSwap V2 only',
    ...fixtures.scanned,
    cases: fixtures.casesFound,
    totalLossUsd: fixtures.totalLossUsdInScan,
    averageLossUsd: (Number(fixtures.totalLossUsdInScan) / fixtures.casesFound).toFixed(2),
    medianLossUsd: byLoss[(byLoss.length - 1) >> 1].lossUsd,
    largestLossUsd: byLoss[0].lossUsd,
    thisLossUsd: c.lossUsd,
    casesWithLargerLoss: byLoss.filter((x) => Number(x.lossUsd) > Number(c.lossUsd)).length,
    routerCases: viaRouter.length,
    routerExactOutput: swaps.filter((x) => x.kind === 'exact-output').length,
  },
};

// (b) Fathom: the latest testnet attack run.
const runs = readdirSync('evidence/data/testnet')
  .filter((f) => /^attacks-.*\.json$/.test(f))
  .sort();
const runFile = join('evidence/data/testnet', runs.at(-1) ?? '');
const run = JSON.parse(readFileSync(runFile, 'utf8')) as {
  batch: string;
  price: string;
  market: string;
  wallets: Record<string, string>;
  attacks: { number: number; observed: string[]; txs: { label: string; hash: string }[] }[];
};
const a11 = run.attacks.find((a) => a.number === 11);
const a12 = run.attacks.find((a) => a.number === 12);
const whaleTx = a11?.txs.find((t) => t.label.startsWith('Bob: buy'));
const fathom = {
  label:
    'BSC testnet (chain 97): a different order from the mainnet case, of a different size and token. It is not a replay of it.',
  sizeNote:
    'The testnet order is 1.234567 cWBNBMock, a value picked so that a search for it is unambiguous; it is not scaled from the mainnet victim. What the observer can read does not depend on the size.',
  market: run.market,
  batch: run.batch,
  orderTx: whaleTx ? `https://testnet.bscscan.com/tx/${whaleTx.hash}` : undefined,
  observerReadsFromCalldata: {
    function: 'placeOrder(bool isBuy, bytes32 size, bytes32 limit, bytes inputProof)',
    direction: 'buy (isBuy is public)',
    size: 'a 32-byte ciphertext handle',
    limit: 'a 32-byte ciphertext handle',
    inputProof: 'opaque bytes',
  },
  observerSeesAfterSettlement: [
    'that the address placed an order in this batch, and its side (OrderPlaced event)',
    `the batch price: $${run.price} (BatchSettled event)`,
    'that the address deposited and which token (Deposited event; the wrapper shows the wrapped amount)',
  ],
  observerCannotRead: ['the size', 'the limit', 'the fill', 'the balance before or after'],
  checkedOnTestnet: [...(a11?.observed ?? []), ...(a12?.observed ?? [])],
  record: runFile.replace(/\\/g, '/'),
  sandwich:
    'Nothing to sandwich: the size and limit are not readable before settlement, and every order in a batch fills at one price.',
};

writeFileSync(
  'evidence/data/two-traders.json',
  JSON.stringify(
    { generatedAt: new Date().toISOString(), script: 'evidence/two-traders.ts', public: pub, fathom },
    null,
    2,
  ) + '\n',
);
console.log(
  `wrote evidence/data/two-traders.json: block ${pub.block} ${pub.pair}, $${pub.scan.thisLossUsd}, the largest of ` +
    `${pub.scan.routerCases} router cases (average of all ${pub.scan.cases}: $${pub.scan.averageLossUsd})`,
);
