// pnpm two-traders: the same kind of order, seen by an observer in public and on Fathom.
//   (a) public: a real BSC mainnet sandwich from evidence/fixtures/sandwiches.json whose victim called the
//       PancakeSwap V2 router. Its calldata is decoded here (token, size, direction, slippage limit), next to what
//       the sandwich bot took.
//   (b) Fathom: the whale order from the latest testnet attack run (evidence/data/testnet/attacks-*.json): what
//       the same kind of observer reads on BSC testnet.
// Reads BSC mainnet (public RPC, read-only) for (a). Writes evidence/data/two-traders.json.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Hex } from 'viem';
import { createPublicClient, decodeFunctionData, fallback, http, parseAbi } from 'viem';
import { bsc } from 'viem/chains';

import { MAINNET_RPCS } from './fixtures/rpc.ts';

const routerAbi = parseAbi([
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable',
  'function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
  'function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)',
]);

interface Case {
  block: string;
  pool: string;
  pair: string;
  victim: {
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

// (a) The largest-loss case whose victim's calldata decodes against the PancakeSwap V2 router.
// Every router case is decoded, to record how many the largest was picked from.
let pub: Record<string, unknown> | undefined;
let decodableCases = 0;
const byLoss = [...fixtures.cases].sort((x, y) => Number(y.lossUsd) - Number(x.lossUsd));
for (const c of byLoss) {
  if (!c.victim.viaPancakeRouter) continue;
  const tx = await client.getTransaction({ hash: c.victim.tx });
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: routerAbi, data: tx.input });
  } catch {
    continue;
  }
  decodableCases++;
  if (pub) continue;
  const args = decoded.args as readonly unknown[];
  const exactEth = decoded.functionName.startsWith('swapExactETH');
  const amountIn = exactEth ? tx.value : (args[0] as bigint);
  const amountOutMin = (exactEth ? args[0] : args[1]) as bigint;
  const path = (exactEth ? args[1] : args[2]) as string[];
  const deadline = (exactEth ? args[3] : args[4]) as bigint;
  const expected = BigInt(c.victimWouldHaveGot);
  const outDec = c.victim.tokenOutDecimals;
  pub = {
    label: 'Real BSC mainnet transactions (chain 56), read from a public RPC.',
    block: c.block,
    pool: c.pool,
    pair: c.pair,
    victimTx: c.victim.link,
    frontRunTx: c.frontRun.link,
    backRunTx: c.backRun.link,
    observerReadsFromCalldata: {
      function: decoded.functionName,
      direction: `${c.victim.tokenInSymbol} -> ${c.victim.tokenOutSymbol}`,
      path,
      size: `${fmt(amountIn, c.victim.tokenInDecimals)} ${c.victim.tokenInSymbol}`,
      minimumAccepted: `${fmt(amountOutMin, outDec)} ${c.victim.tokenOutSymbol}`,
      slippageAllowed:
        expected > 0n
          ? `${((Number(expected - amountOutMin) / Number(expected)) * 100).toFixed(2)}% below the pre-front-run quote`
          : 'n/a',
      deadline: deadline.toString(),
    },
    whatHappened: {
      victimWouldHaveGot: `${fmt(expected, outDec)} ${c.victim.tokenOutSymbol} (constant product, 0.25% fee, reserves before the front-run)`,
      victimGot: `${fmt(c.victim.amountOut, outDec)} ${c.victim.tokenOutSymbol}`,
      victimLost: `${fmt(c.loss, outDec)} ${c.victim.tokenOutSymbol}, $${c.lossUsd} (${c.usdSource})`,
      botProfit: `${fmt(c.actorProfitInInputToken, c.victim.tokenInDecimals)} ${c.victim.tokenInSymbol} before gas`,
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
    },
  };
}
if (!pub) {
  console.log('No case in evidence/fixtures/sandwiches.json has a victim that called the PancakeSwap V2 router.');
  process.exit(1);
}

pub.scan = { ...(pub.scan as object), decodableCases };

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
console.log('wrote evidence/data/two-traders.json');
