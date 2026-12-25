// Re-checks every recorded testnet transaction and the BSC mainnet sandwich fixtures. Needs no key: anyone can run
// `pnpm verify`.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Address, Hex, TransactionReceipt } from 'viem';
import {
  createPublicClient,
  http,
  isAddress,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  parseUnits,
  toFunctionSelector,
  zeroAddress,
} from 'viem';
import { bsc, bscTestnet } from 'viem/chains';

import { decodePlaceOrder, looksLikeHandle, placeOrderAbi } from '../scripts/lib/leaks.ts';
import {
  deploymentChecks,
  type Launch,
  type MemeDeployment,
  type MemeTrades,
  serviceChecks,
  type ServiceTrial,
  tradeChecks,
} from './fourmeme/checks.ts';
import { COUNT, countTokens, EXCLUDED, SCAN, type Scan } from './fourmeme/sandwich-tokens.ts';
import { amountInFor, amountOutFor, decodeRouterSwap } from './fixtures/router.ts';
import { MAINNET_RPCS, pickRpc } from './fixtures/rpc.ts';

interface Tx {
  label: string;
  hash: Hex;
  gasUsed: string;
  block: string;
  /** What the chain must show: success unless recorded otherwise (an attack that must revert). */
  status?: 'success' | 'reverted';
}
/** A recorded eth_call that must revert with a given error, re-run against the chain as it is now. */
interface Call {
  label: string;
  from: Address;
  to: Address;
  data: Hex;
  expectError: string;
}
interface EvidenceFile {
  chainId: number;
  contracts?: Record<string, Address>;
  finalized?: boolean;
  market?: Address | Record<string, unknown>; // an address in attack runs, settings in deployment records
  attacks?: { number: number; name: string; held: boolean; calls?: Call[] }[];
  txs: Tx[];
}

// Errors a recorded eth_call may expect, by name. Their selectors are checked against the revert data.
const ERRORS: Record<string, string> = {
  OwnableUnauthorizedAccount: 'OwnableUnauthorizedAccount(address)',
  NotMarket: 'NotMarket(address)',
  NotTrader: 'NotTrader(uint256)',
  OneOrderPerSide: 'OneOrderPerSide(uint64,bool)',
  BatchAlreadySettled: 'BatchAlreadySettled(uint64)',
  BatchStillOpen: 'BatchStillOpen(uint64)',
};
const PLACE_ORDER = toFunctionSelector(placeOrderAbi[0]);

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (p.endsWith('.json')) yield p;
  }
}

const records = [...files('evidence/data')]
  .map((file) => ({ file, rec: JSON.parse(readFileSync(file, 'utf8')) as EvidenceFile }))
  // recorded-order.json has its own check below; its transactions are also in the run it was taken from.
  .filter(({ rec }) => rec.chainId === 97 && Array.isArray(rec.txs));

// Public BSC testnet RPCs, tried in order. One is used only if eth_chainId answers 0x61 (97) and it still serves
// the oldest recorded receipt: some public RPCs drop old receipts, and then every old transaction would fail.
// Some networks cannot reach one or another of them. VERIFY_RPC_URL replaces the list.
const RPCS = ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545'];
const oldest = records
  .flatMap(({ rec }) => rec.txs)
  .filter((t) => t.block)
  .sort((a, b) => Number(BigInt(a.block) - BigInt(b.block)))[0] as Tx | undefined;

async function rpcFull(
  url: string,
  method: string,
  params: unknown[],
): Promise<{ result?: unknown; error?: { data?: unknown } }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    return (await res.json()) as { result?: unknown; error?: { data?: unknown } };
  } catch {
    return {};
  }
}

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    return ((await res.json()) as { result?: unknown }).result;
  } catch {
    return undefined;
  }
}

const candidates = process.env.VERIFY_RPC_URL ? [process.env.VERIFY_RPC_URL] : RPCS;
let url: string | undefined;
for (const c of candidates) {
  const id = await rpc(c, 'eth_chainId', []);
  if (id !== '0x61') {
    console.log(`RPC ${c}: ${id ? `chain ${JSON.stringify(id)}, not 0x61` : 'unreachable'}, trying the next`);
    continue;
  }
  if (oldest && !(await rpc(c, 'eth_getTransactionReceipt', [oldest.hash]))) {
    console.log(`RPC ${c}: no receipt for the oldest record (block ${oldest.block}), trying the next`);
    continue;
  }
  url = c;
  break;
}
if (!url) {
  console.log('No BSC testnet RPC answered with the full history. Set VERIFY_RPC_URL to one that does.');
  process.exit(1);
}
console.log(`RPC: ${url}${process.env.VERIFY_RPC_URL ? ' (from VERIFY_RPC_URL)' : ''}\n`);
const publicClient = createPublicClient({ chain: bscTestnet, transport: http(url, { retryCount: 5 }) });

const vaultViews = [
  { name: 'finalized', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { name: 'owner', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  {
    name: 'isMarket',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
] as const;

// Every recorded market: a transaction to one of them may be a placeOrder, whose calldata is checked.
const markets = records.flatMap(({ rec }) =>
  // Deployment records keep `market` as an object (settings); attack runs keep its address.
  [rec.contracts?.FathomMarket, rec.contracts?.FathomMemeMarket, rec.market].filter(
    (a): a is Address => typeof a === 'string' && isAddress(a),
  ),
);
const isMarket = (a?: Address | null) => !!a && markets.some((m) => isAddressEqual(m, a));

let ok = 0;
let orders = 0;
let bad = 0;
const fail = (msg: string) => {
  bad++;
  console.log(`  FAIL ${msg}`);
};

for (const { file, rec } of records) {
  console.log(file);
  for (const [name, address] of Object.entries(rec.contracts ?? {})) {
    const code = await publicClient.getCode({ address });
    if (!code || code === '0x') fail(`${name} has no code at ${address}`);
    else ok++;
  }
  // A deployment recorded as finalised: the vault's lists are frozen and nobody owns it.
  const vault = rec.contracts?.FathomVault;
  const market = rec.contracts?.FathomMarket;
  if (rec.finalized && vault && market) {
    const read = { address: vault, abi: vaultViews } as const;
    const checks: [string, boolean][] = [
      ['vault.finalized() is true', await publicClient.readContract({ ...read, functionName: 'finalized' })],
      [
        'vault.owner() is the zero address',
        (await publicClient.readContract({ ...read, functionName: 'owner' })) === zeroAddress,
      ],
      [
        'vault.isMarket(FathomMarket) is true',
        await publicClient.readContract({ ...read, functionName: 'isMarket', args: [market] }),
      ],
    ];
    for (const [what, pass] of checks) {
      if (pass) {
        ok++;
        console.log(`  ok ${what}`);
      } else fail(`${what}: not so on chain`);
    }
  }
  // Recorded eth_calls (attack 8): each must still revert with the recorded error.
  for (const a of rec.attacks ?? []) {
    if (!a.held) fail(`attack ${a.number} (${a.name}) is recorded as not held`);
    for (const call of a.calls ?? []) {
      const res = await rpcFull(url, 'eth_call', [{ from: call.from, to: call.to, data: call.data }, 'latest']);
      const data = typeof res.error?.data === 'string' ? res.error.data : '';
      const want = ERRORS[call.expectError] ? toFunctionSelector(ERRORS[call.expectError]) : undefined;
      if (want && data.startsWith(want)) {
        ok++;
        console.log(`  ok ${call.label}: reverts with ${call.expectError}`);
      } else
        fail(
          `${call.label}: expected ${call.expectError}, got ${res.error ? data || 'a revert without data' : 'no revert'}`,
        );
    }
  }
  // Read eight at a time, then checked one by one.
  const receipts: (TransactionReceipt | undefined)[] = [];
  for (let i = 0; i < rec.txs.length; i += 8)
    receipts.push(
      ...(await Promise.all(
        rec.txs
          .slice(i, i + 8)
          .map((tx) => publicClient.getTransactionReceipt({ hash: tx.hash }).catch(() => undefined)),
      )),
    );
  for (const [i, tx] of rec.txs.entries()) {
    const r = receipts[i];
    if (!r) {
      fail(`${tx.label}: ${tx.hash} not found`);
      continue;
    }
    const status = tx.status ?? 'success';
    // An order sent to a market: size and limit in the calldata must be ciphertext handles (bound to chain 97).
    if (isMarket(r.to)) {
      const { input } = await publicClient.getTransaction({ hash: tx.hash });
      if (input.startsWith(PLACE_ORDER)) {
        const d = decodePlaceOrder(input);
        if (looksLikeHandle(d.size, 97) && looksLikeHandle(d.limit, 97)) {
          ok++;
          orders++;
        } else fail(`${tx.label}: placeOrder size or limit is not a ciphertext handle`);
      }
    }
    if (r.status !== status) fail(`${tx.label}: status ${r.status}, recorded ${status}`);
    else if (r.gasUsed.toString() !== tx.gasUsed)
      fail(`${tx.label}: gas ${r.gasUsed} on chain, ${tx.gasUsed} recorded`);
    else if (tx.block && r.blockNumber.toString() !== tx.block)
      fail(`${tx.label}: block ${r.blockNumber}, recorded ${tx.block}`);
    else ok++;
  }
}
// The Four.meme market: every address, setting and list of its four contracts, the public side of its two
// batches, the trial of its service, and the service running on Railway.
{
  const load = (name: string) => JSON.parse(readFileSync(`evidence/data/fourmeme/${name}.json`, 'utf8')) as unknown;
  const launch = load('launch') as Launch;
  if (!(load('trades') as MemeTrades).creatorFill)
    console.log("NOT CHECKED: the creator's fill amount in fourmeme/trades.json has not been opened yet");
  for (const [name, run] of [
    ['deployment', () => deploymentChecks(publicClient, load('deployment') as MemeDeployment, launch)],
    ['trades', () => tradeChecks(publicClient, load('trades') as MemeTrades, launch.token.creator)],
    [
      'service-test',
      () =>
        serviceChecks(
          publicClient,
          load('service-test') as ServiceTrial,
          (load('deployment') as MemeDeployment).contracts.FathomMemeMarket,
        ),
    ],
    [
      'service-live',
      () =>
        serviceChecks(
          publicClient,
          load('service-live') as ServiceTrial,
          (load('deployment') as MemeDeployment).contracts.FathomMemeMarket,
        ),
    ],
  ] as const) {
    const checks = await run();
    for (const [what, good] of checks) {
      if (good) ok++;
      else fail(`fourmeme/${name}.json: ${what}`);
    }
    console.log(
      `evidence/data/fourmeme/${name}.json\n  the Four.meme market: ${checks.length} checks against the chain`,
    );
  }
}
// The recorded batch shown on the site ("See a real order"): everything on its public side is what the chain says.
{
  const file = 'evidence/data/recorded-order.json';
  const shown = JSON.parse(readFileSync(file, 'utf8')) as {
    market: Address;
    batch: string;
    orders: {
      id: string;
      trader: Address;
      tx: Hex;
      block: string;
      time: string;
      public: { side: string; calldataSize: Hex; calldataLimit: Hex; handles: Hex[] };
    }[];
    settle: { tx: Hex; block: string; time: string; price: string };
  };
  const abi = parseAbi([
    'event OrderPlaced(uint256 indexed orderId, uint64 indexed batchId, address indexed trader, bool isBuy)',
    'event BatchSettled(uint64 indexed batchId, uint64 price, uint256 buys, uint256 sells)',
    'function orderHandles(uint256 orderId) view returns (bytes32 size, bytes32 limit, bytes32 locked, bytes32 fill)',
  ]);
  const at = async (hash: Hex) => {
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const { timestamp } = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    const logs = receipt.logs.filter((l) => isAddressEqual(l.address, shown.market));
    return { receipt, logs, time: new Date(Number(timestamp) * 1000).toISOString() };
  };
  const checks: [string, boolean][] = [];
  for (const o of shown.orders) {
    const { receipt, logs, time } = await at(o.tx);
    const d = decodePlaceOrder((await publicClient.getTransaction({ hash: o.tx })).input);
    const placed = parseEventLogs({ abi, logs, eventName: 'OrderPlaced' }).at(0)?.args;
    const handles = await publicClient.readContract({
      address: shown.market,
      abi,
      functionName: 'orderHandles',
      args: [BigInt(o.id)],
    });
    checks.push(
      [`order ${o.id}: block and time`, receipt.blockNumber.toString() === o.block && time === o.time],
      [
        `order ${o.id}: side, size and limit in the calldata`,
        (d.isBuy ? 'buy' : 'sell') === o.public.side &&
          d.size === o.public.calldataSize &&
          d.limit === o.public.calldataLimit,
      ],
      [
        `order ${o.id}: id, batch and trader in OrderPlaced`,
        !!placed &&
          placed.orderId.toString() === o.id &&
          placed.batchId.toString() === shown.batch &&
          isAddressEqual(placed.trader, o.trader),
      ],
      [`order ${o.id}: the four stored handles`, handles.join() === o.public.handles.join()],
    );
  }
  const { receipt, logs, time } = await at(shown.settle.tx);
  const settled = parseEventLogs({ abi, logs, eventName: 'BatchSettled' }).at(0)?.args;
  checks.push(
    ['settlement: block and time', receipt.blockNumber.toString() === shown.settle.block && time === shown.settle.time],
    [
      'settlement: batch, price and order counts in BatchSettled',
      !!settled &&
        settled.batchId.toString() === shown.batch &&
        settled.price.toString() === shown.settle.price &&
        settled.buys === 1n &&
        settled.sells === 1n,
    ],
  );
  for (const [what, good] of checks) {
    if (good) ok++;
    else fail(`${file}: ${what}`);
  }
  console.log(`${file}\n  the batch shown on the site: ${checks.length} checks against the chain`);
}
console.log(`\nplaceOrder calldata checked: ${orders} orders, size and limit are ciphertext handles in each`);

// The BSC mainnet sandwich fixtures: every front-run, victim and back-run is on chain 56, in the recorded block,
// and succeeded. A public mainnet RPC is picked as for testnet: it answers chain 56 and serves the oldest receipt.
// VERIFY_MAINNET_RPC_URL replaces the list.
const FIXTURES = 'evidence/fixtures/sandwiches.json';
interface Sandwich {
  block: string;
  frontRun: { tx: Hex };
  victim: { tx: Hex };
  backRun: { tx: Hex };
  lossUsd: string;
  tradedToken?: { onPancakeSwapDefaultList: boolean };
}
const fixtureFile = JSON.parse(readFileSync(FIXTURES, 'utf8')) as {
  casesFound: number;
  totalLossUsdInScan: string;
  scanned: { hours?: string };
  perDay?: { cases: string; lossUsd: string };
  defaultList?: { casesOffList: number; casesOnList: number };
  zeroLossCasesFound?: number;
  cases: Sandwich[];
  zeroLossCases?: Sandwich[];
};
// Zero-loss cases are on chain too: every listed transaction is checked.
const fixtures = { cases: [...fixtureFile.cases, ...(fixtureFile.zeroLossCases ?? [])] };
let mainnetUrl: string | undefined;
if (fixtures.cases.length) {
  const oldestCase = [...fixtures.cases].sort((x, y) => Number(BigInt(x.block) - BigInt(y.block)))[0];
  const mainnetCandidates = process.env.VERIFY_MAINNET_RPC_URL ? [process.env.VERIFY_MAINNET_RPC_URL] : MAINNET_RPCS;
  try {
    mainnetUrl = await pickRpc(mainnetCandidates, '0x38', async (u) => {
      const r = await rpcFull(u, 'eth_getTransactionReceipt', [oldestCase.victim.tx]);
      if (!r.result) throw new Error(`no receipt for the oldest fixture (block ${oldestCase.block})`);
      return true;
    });
  } catch {
    mainnetUrl = undefined;
  }
}
console.log(`\n${FIXTURES}${mainnetUrl ? ` (BSC mainnet RPC: ${mainnetUrl})` : ''}`);
if (fixtures.cases.length && !mainnetUrl)
  fail('no BSC mainnet RPC serves the fixture receipts; set VERIFY_MAINNET_RPC_URL');
if (mainnetUrl) {
  const mainnet = createPublicClient({ chain: bsc, transport: http(mainnetUrl, { retryCount: 5 }) });
  for (const c of fixtures.cases)
    for (const [role, hash] of [
      ['front-run', c.frontRun.tx],
      ['victim', c.victim.tx],
      ['back-run', c.backRun.tx],
    ] as const) {
      const r = await mainnet.getTransactionReceipt({ hash }).catch(() => undefined);
      if (!r) fail(`block ${c.block} ${role}: ${hash} not found on BSC mainnet`);
      else if (r.status !== 'success') fail(`block ${c.block} ${role}: status ${r.status}`);
      else if (r.blockNumber.toString() !== c.block) fail(`block ${c.block} ${role}: in block ${r.blockNumber}`);
      else ok++;
    }
  console.log(`  ${fixtures.cases.length} sandwich cases, ${fixtures.cases.length * 3} mainnet transactions checked`);

  // Which token each victim traded: every pool's two tokens as recorded, and the excluded tokens are what they are
  // called, on BSC mainnet. The count itself is recomputed below, without the network.
  {
    const { cases, zeroLossCases } = JSON.parse(readFileSync(SCAN, 'utf8')) as Scan;
    const pools = [...new Map([...cases, ...zeroLossCases].map((c) => [c.pool.toLowerCase(), c])).values()];
    const abi = parseAbi([
      'function token0() view returns (address)',
      'function token1() view returns (address)',
      'function symbol() view returns (string)',
    ]);
    const poolTokens = await mainnet.multicall({
      contracts: pools.flatMap((c) =>
        (['token0', 'token1'] as const).map((functionName) => ({ address: c.pool, abi, functionName })),
      ),
      allowFailure: false,
    });
    const symbols = await mainnet.multicall({
      contracts: EXCLUDED.map((t) => ({ address: t.address, abi, functionName: 'symbol' as const })),
      allowFailure: false,
    });
    const checks: [string, boolean][] = [
      ...pools.map((c, i): [string, boolean] => [
        `the two tokens of pool ${c.pool}`,
        isAddressEqual(poolTokens[2 * i], c.token0) &&
          isAddressEqual(poolTokens[2 * i + 1], c.token1) &&
          [c.token0, c.token1].some((t) => isAddressEqual(t, c.tradedToken.address)),
      ]),
      ...EXCLUDED.map((t, i): [string, boolean] => [`${t.symbol} at ${t.address}`, symbols[i] === t.symbol]),
    ];
    for (const [what, good] of checks) {
      if (good) ok++;
      else fail(`${COUNT}: ${what}`);
    }
    console.log(`${COUNT}\n  ${pools.length} pools and ${EXCLUDED.length} excluded tokens checked on BSC mainnet`);
  }

  // The mainnet case shown on the site ("Two traders"): its terms, amounts and loss, from the chain again, and that
  // it is the largest of the cases whose victim called the PancakeSwap router.
  const file = 'evidence/data/two-traders.json';
  const shown = (
    JSON.parse(readFileSync(file, 'utf8')) as {
      public: {
        block: string;
        swapKind: string;
        observerReadsFromCalldata: { function: string; fixedAmount: string; limit: string };
        whatHappened: Record<string, string>;
        scan: Record<string, string | number>;
      };
    }
  ).public;
  type RouterCase = Sandwich & {
    pool: Address;
    token0: Address;
    reservesBeforeFrontRun: { reserve0: string; reserve1: string };
    victim: { viaPancakeRouter: boolean; tokenIn: Address; tokenInDecimals: number; tokenOutDecimals: number };
  };
  const cases = fixtureFile.cases as RouterCase[];
  const router = cases.filter((x) => x.victim.viaPancakeRouter);
  const decoded = await Promise.all(
    router.map(async (x) => {
      const tx = await mainnet.getTransaction({ hash: x.victim.tx });
      try {
        return decodeRouterSwap(tx.input, tx.value);
      } catch {
        return undefined;
      }
    }),
  );
  const c = router.find((x) => x.block === shown.block);
  const swap = c && decoded[router.indexOf(c)];
  const checks: [string, boolean][] = [
    ['every router call in the fixture decodes', decoded.every((d) => !!d)],
    ['number of router cases', router.length === shown.scan.routerCases],
    [
      'it is the largest router case',
      !!c && router.every((x) => Number(x.lossUsd) <= Number(c.lossUsd)) && c.lossUsd === shown.scan.thisLossUsd,
    ],
    [
      'average loss = total / cases',
      (Number(fixtureFile.totalLossUsdInScan) / cases.length).toFixed(2) === shown.scan.averageLossUsd,
    ],
    [
      'number of cases with a larger loss',
      cases.filter((x) => Number(x.lossUsd) > Number(shown.scan.thisLossUsd)).length === shown.scan.casesWithLargerLoss,
    ],
  ];
  if (c && swap) {
    // Recorded amounts are "123.45 SYMBOL"; compare them in base units.
    const inUnits = (text: string) => parseUnits(text.split(' ')[0], c.victim.tokenInDecimals);
    const outUnits = (text: string) => parseUnits(text.split(' ')[0], c.victim.tokenOutDecimals);
    const exactOutput = swap.kind === 'exact-output';
    const terms = shown.observerReadsFromCalldata;
    const what = shown.whatHappened;
    checks.push([
      'kind of swap, fixed amount and limit, as in the calldata',
      swap.kind === shown.swapKind &&
        swap.function === terms.function &&
        swap.fixed === (exactOutput ? outUnits : inUnits)(terms.fixedAmount) &&
        swap.limit === (exactOutput ? inUnits : outUnits)(terms.limit),
    ]);
    const receipt = await mainnet.getTransactionReceipt({ hash: c.victim.tx });
    const poolSwap = parseEventLogs({
      abi: parseAbi([
        'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)',
      ]),
      logs: receipt.logs.filter((l) => isAddressEqual(l.address, c.pool)),
    }).at(0)?.args;
    const inIs0 = isAddressEqual(c.token0, c.victim.tokenIn);
    const paid = poolSwap && (inIs0 ? poolSwap.amount0In : poolSwap.amount1In);
    const got = poolSwap && (inIs0 ? poolSwap.amount1Out : poolSwap.amount0Out);
    checks.push([
      "paid and received, as in the pool's Swap event",
      paid === inUnits(what.paid) && got === outUnits(what.got),
    ]);
    const { reserve0, reserve1 } = c.reservesBeforeFrontRun;
    const [rIn, rOut] = (inIs0 ? [reserve0, reserve1] : [reserve1, reserve0]).map(BigInt);
    if (paid && got) {
      const would = amountOutFor(paid, rIn, rOut);
      const cost = amountInFor(got, rIn, rOut);
      checks.push([
        'loss in tokens and overpayment, at the reserves before the front-run',
        would === outUnits(what.samePaymentWouldHaveBought) &&
          would - got === outUnits(what.lossInTokens) &&
          cost === inUnits(what.sameTokensWouldHaveCost) &&
          paid - cost === inUnits(what.overpaid),
      ]);
    }
  }
  for (const [what, good] of checks) {
    if (good) ok++;
    else fail(`${file}: ${what}`);
  }
  console.log(`${file}\n  the mainnet case shown on the site: ${checks.length} checks`);
}
// The summary is arithmetic on the listed cases: recompute it.
{
  const fx = fixtureFile;
  const total = fx.cases.reduce((s, x) => s + Number(x.lossUsd), 0);
  const zero = fx.zeroLossCases ?? [];
  const sums: [string, boolean][] = [
    ['casesFound = number of cases', fx.casesFound === fx.cases.length],
    ['every counted case lost more than $0.00', fx.cases.every((x) => Number(x.lossUsd) > 0)],
    ['every zero-loss case is at $0.00', zero.every((x) => Number(x.lossUsd) <= 0)],
    ['zeroLossCasesFound = number of zero-loss cases', (fx.zeroLossCasesFound ?? 0) === zero.length],
    ['total = sum of the counted cases', Math.abs(Number(fx.totalLossUsdInScan) - total) < 0.01],
  ];
  if (fx.perDay && fx.scanned.hours) {
    const h = Number(fx.scanned.hours);
    sums.push([
      'cases per day = cases / hours * 24',
      Math.abs(Number(fx.perDay.cases) - (fx.cases.length / h) * 24) < 0.06,
    ]);
    sums.push([
      'loss per day = total / hours * 24',
      Math.abs(Number(fx.perDay.lossUsd) - (Number(fx.totalLossUsdInScan) / h) * 24) < 0.01 * (24 / h) + 0.01,
    ]);
  }
  if (fx.defaultList) {
    const off = fx.cases.filter((x) => x.tradedToken && !x.tradedToken.onPancakeSwapDefaultList).length;
    sums.push([
      'casesOffList = cases with a token off the PancakeSwap default list',
      fx.defaultList.casesOffList === off,
    ]);
    sums.push(['casesOnList + casesOffList = cases', fx.defaultList.casesOnList + off === fx.cases.length]);
  }
  for (const [what, good] of sums) {
    if (good) ok++;
    else fail(`${FIXTURES}: ${what}`);
  }
  console.log(`  summary re-computed: ${sums.length} checks`);
}
// The count of victims by token is recomputed from the scan, and agrees with the README's default-list number.
{
  const recorded = JSON.parse(readFileSync(COUNT, 'utf8')) as ReturnType<typeof countTokens>;
  const checks: [string, boolean][] = [
    [
      'the count, recomputed from the scan',
      JSON.stringify(countTokens(JSON.parse(readFileSync(SCAN, 'utf8')) as Scan)) === JSON.stringify(recorded),
    ],
    ['its victims = the cases in the scan', recorded.victims === fixtureFile.casesFound],
    [
      "its count off PancakeSwap's default list = the README's",
      recorded.offPancakeSwapDefaultList === fixtureFile.defaultList?.casesOffList,
    ],
  ];
  for (const [what, good] of checks) {
    if (good) ok++;
    else fail(`${COUNT}: ${what}`);
  }
  console.log(`${COUNT}\n  the count re-computed: ${checks.length} checks`);
}

console.log(`${ok} checks passed, ${bad} failed`);
// pnpm verify --record keeps this run's totals for the README table (pnpm proof).
if (process.argv.includes('--record'))
  writeFileSync(
    'evidence/data/verify-summary.json',
    JSON.stringify({ at: new Date().toISOString(), rpc: url, passed: ok, failed: bad, placeOrders: orders }, null, 2) +
      '\n',
  );
process.exit(bad === 0 ? 0 : 1);
