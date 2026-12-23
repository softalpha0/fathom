// pnpm fixtures:sandwiches: finds real sandwiches on PancakeSwap V2 pools on BSC mainnet, in the latest blocks.
// Read-only: public RPC, no key, no transaction. Writes evidence/fixtures/sandwiches.json.
//
// Env: HOURS (scan the blocks of the last N hours, found by block timestamp), or BLOCKS (how far back, default
// 20000), or FROM_BLOCK / TO_BLOCK (a fixed range); RESUME=1 (continue the scan saved in sandwiches.json: same last
// block, going further back from the oldest block it covered); MAINNET_RPC_URL (use this RPC instead of the list in rpc.ts).
//
// Summary: cases whose loss rounds to $0.00 are listed apart (zeroLossCases) and left out of the totals. Per day =
// count or loss / hours covered * 24, over the blocks actually scanned. Each case records the token the victim
// traded against the stablecoin or WBNB side, and whether it is on PancakeSwap's default token list
// (TOKEN_LIST_URL, fetched at run time, version recorded).
//
// Pattern, within one block and one pool: an actor swaps in the victim's direction before the victim's swap
// (front-run, the swap directly before the victim's in that pool), then sells 99% to 101% of what it bought right
// after (back-run), and gets back more of its input token than it put in.
// The actor is matched on the transaction's sender or on the contract the transaction called (bots often send
// from several addresses through one contract). Only pools whose factory() is the PancakeSwap V2 factory count.
//
// Victim's loss, from the pool's own Sync events:
//   reserves before a swap  = reserves in the Sync emitted with that swap - amountIn + amountOut (per token)
//   amountOut(x, Rin, Rout) = x * 9975 * Rout / (Rin * 10000 + x * 9975)
//                             (PancakeSwap V2 charges 0.25%: PancakePair.swap checks balance * 10000 - amountIn * 25)
//   counterfactual          = amountOut(victim amountIn, reserves before the front-run)
//   loss                    = counterfactual - what the victim got            (in the token the victim bought)
// Loss in USD, where the pool's other token is a USD stablecoin or WBNB:
//   loss in a stablecoin    = loss (18 decimals on BSC)
//   loss in the other token = loss * Rother / Rloss at the reserves before the front-run, then as below
//   WBNB in USD             = USDT reserve / WBNB reserve of the PancakeSwap V2 WBNB/USDT pool, at its last Sync
//                             before the front-run
// Other swaps between the front-run and the victim also move the price; they are listed in each case.
import { readFileSync, writeFileSync } from 'node:fs';

import type { Address, Hex, Log } from 'viem';
import { BaseError, createPublicClient, decodeEventLog, fallback, http, parseAbi } from 'viem';
import { bsc } from 'viem/chains';

import { MAINNET_LOG_RPCS, MAINNET_RPCS } from './rpc.ts';

export const FACTORY: Address = '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73'; // PancakeSwap V2 factory
export const ROUTER: Address = '0x10ED43C718714eb63d5aA57B78B54704E256024E'; // PancakeSwap V2 router
const WBNB: Address = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const WBNB_USDT: Address = '0x16b9a82891338f9bA80E2D6970FddA79D1eb0daE'; // factory.getPair(WBNB, USDT)
const STABLES: Record<string, string> = {
  '0x55d398326f99059ff775485246999027b3197955': 'USDT',
  '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'USDC',
  '0xe9e7cea3dedca5984780bafc599bd69add087d56': 'BUSD',
};
const TOKEN_LIST_URL = 'https://tokens.pancakeswap.finance/pancakeswap-default.json';
async function fetchJson(url: string): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(url, { signal: AbortSignal.timeout(30_000) }).then((r) => r.json());
    } catch (e) {
      if (attempt >= 6) throw e;
      await new Promise((r) => setTimeout(r, attempt * 5_000));
    }
  }
}
const tokenList = (await fetchJson(TOKEN_LIST_URL)) as {
  name: string;
  version: { major: number; minor: number; patch: number };
  tokens: { chainId: number; address: string; symbol: string }[];
};
const listed = tokenList.tokens.filter((t) => t.chainId === 56);
const onList = (a: string) => listed.some((t) => t.address.toLowerCase() === a.toLowerCase());
const CHUNK = BigInt(process.env.CHUNK ?? 25); // the log RPC's block-range limit per call (blockrazor: 25)
const SWAP_TOPIC: Hex = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';
const SYNC_TOPIC: Hex = '0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1';

const pairAbi = parseAbi([
  'event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)',
  'event Sync(uint112 reserve0, uint112 reserve1)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function factory() view returns (address)',
]);
const erc20Abi = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)']);

// Wide log queries (every pool, CHUNK blocks a call) go to the log RPCs in order, throttled; transactions and reads go
// to the receipt-serving RPCs. MAINNET_RPC_URL replaces the log RPCs.
const logRpcs = process.env.MAINNET_RPC_URL ? [process.env.MAINNET_RPC_URL] : MAINNET_LOG_RPCS;
console.log(`log RPCs: ${logRpcs.join(', ')}`);
const logClient = createPublicClient({
  chain: bsc,
  transport: fallback(logRpcs.map((u) => http(u, { retryCount: 4, retryDelay: 8_000, timeout: 60_000 }))),
});
const client = createPublicClient({
  chain: bsc,
  transport: fallback(MAINNET_RPCS.map((u) => http(u, { retryCount: 4, retryDelay: 3_000, timeout: 30_000 }))),
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface SwapLog {
  pair: Address;
  block: bigint;
  txHash: Hex;
  logIndex: number;
  zeroForOne: boolean;
  amountIn: bigint;
  amountOut: bigint;
  /** reserves before this swap */
  r0: bigint;
  r1: bigint;
  from?: Address;
  to?: Address | null;
  input?: Hex;
}

export const amountOut = (x: bigint, rin: bigint, rout: bigint) => (x * 9975n * rout) / (rin * 10000n + x * 9975n);
const bscscan = (h: string) => `https://bscscan.com/tx/${h}`;
const lower = (a?: string | null) => a?.toLowerCase();

const pairInfo = new Map<string, { pancake: boolean; token0: Address; token1: Address } | null>();
async function infoOf(pair: Address) {
  const key = pair.toLowerCase();
  if (!pairInfo.has(key)) {
    try {
      const [factory, token0, token1] = await Promise.all(
        (['factory', 'token0', 'token1'] as const).map((functionName) =>
          client.readContract({ address: pair, abi: pairAbi, functionName }),
        ),
      );
      pairInfo.set(key, { pancake: lower(factory) === lower(FACTORY), token0, token1 });
    } catch (e) {
      // The contract answered, but not like a V2 pair: not a PancakeSwap pool. Any other error is a failed read: throw,
      // so the group is recorded as not checked instead of being skipped.
      const answered = [
        'ContractFunctionRevertedError',
        'ContractFunctionZeroDataError',
        'AbiDecodingDataSizeTooSmallError',
      ];
      if (!(e instanceof BaseError) || !e.walk((x) => answered.includes((x as Error).name))) throw e;
      pairInfo.set(key, null);
    }
  }
  return pairInfo.get(key);
}

const symbols = new Map<string, { symbol: string; decimals: number }>();
async function tokenInfo(token: Address) {
  const key = token.toLowerCase();
  if (!symbols.has(key)) {
    const [symbol, decimals] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => '?'),
      client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }).catch(() => 18),
    ]);
    symbols.set(key, { symbol, decimals });
  }
  return symbols.get(key) ?? { symbol: '?', decimals: 18 };
}

/** USDT per WBNB from the WBNB/USDT pool's last Sync before (`block`, `logIndex`). */
async function wbnbUsd(block: bigint, logIndex: number): Promise<{ usdPerWbnb: number; syncBlock: bigint }> {
  for (let to = block; to > block - 1_000n; to -= CHUNK) {
    // The log RPCs: the read RPCs refuse getLogs or keep only recent blocks.
    const logs = await logClient.getLogs({
      address: WBNB_USDT,
      event: pairAbi[1],
      fromBlock: to - CHUNK + 1n,
      toBlock: to,
    });
    const last = logs.filter((l) => l.blockNumber < block || l.logIndex < logIndex).at(-1);
    if (last) {
      // token0 of WBNB/USDT is USDT (0x55d3... sorts before 0xbb4c...).
      return { usdPerWbnb: Number(last.args.reserve0) / Number(last.args.reserve1), syncBlock: last.blockNumber };
    }
  }
  throw new Error(`no WBNB/USDT Sync within 1000 blocks before ${block}`);
}

/** Pairs each V2 Swap with the Sync its pool emitted just before it in the same transaction. */
function parseSwaps(logs: Log[]): SwapLog[] {
  const out: SwapLog[] = [];
  const lastSync = new Map<string, { tx: Hex; r0: bigint; r1: bigint }>();
  for (const l of logs) {
    const key = l.address.toLowerCase();
    if (l.topics[0] === SYNC_TOPIC) {
      try {
        const { args } = decodeEventLog({ abi: pairAbi, data: l.data, topics: l.topics, eventName: 'Sync' });
        if (l.transactionHash) lastSync.set(key, { tx: l.transactionHash, r0: args.reserve0, r1: args.reserve1 });
      } catch {
        // same topic, other layout: not a V2 pair
      }
      continue;
    }
    const sync = lastSync.get(key);
    if (sync?.tx !== l.transactionHash || l.blockNumber === null || l.logIndex === null) continue;
    let a;
    try {
      a = decodeEventLog({ abi: pairAbi, data: l.data, topics: l.topics, eventName: 'Swap' }).args;
    } catch {
      continue;
    }
    if (a.amount0In > 0n === a.amount1In > 0n) continue; // both or neither: not a plain swap
    const zeroForOne = a.amount0In > 0n;
    out.push({
      pair: l.address,
      block: l.blockNumber,
      txHash: sync.tx,
      logIndex: l.logIndex,
      zeroForOne,
      amountIn: zeroForOne ? a.amount0In : a.amount1In,
      amountOut: zeroForOne ? a.amount1Out : a.amount0Out,
      r0: sync.r0 - a.amount0In + a.amount0Out,
      r1: sync.r1 - a.amount1In + a.amount1Out,
    });
  }
  return out;
}

/** All transactions of a block, fetched once: one call instead of one per swap. */
const blocksSeen = new Map<bigint, Map<string, { from: Address; to: Address | null; input: Hex }>>();
async function blockTxs(block: bigint) {
  let m = blocksSeen.get(block);
  if (!m) {
    const b = await client.getBlock({ blockNumber: block, includeTransactions: true });
    m = new Map(b.transactions.map((t) => [t.hash.toLowerCase(), { from: t.from, to: t.to, input: t.input }]));
    if (blocksSeen.size > 200) blocksSeen.clear();
    blocksSeen.set(block, m);
  }
  return m;
}

interface Saved {
  scanned: { fromBlock: string; toBlock: string };
  cases: Record<string, unknown>[];
  zeroLossCases: Record<string, unknown>[];
  groupsNotChecked: { block: string; pool: string; error: string }[];
}
const saved = process.env.RESUME
  ? (JSON.parse(readFileSync('evidence/fixtures/sandwiches.json', 'utf8')) as Saved)
  : undefined;
const head = await client.getBlockNumber();
const lastBlock = saved?.scanned.toBlock ?? process.env.TO_BLOCK;
const toBlock = lastBlock ? BigInt(lastBlock) : head - 5n;
const timeOf = async (n: bigint) => (await client.getBlock({ blockNumber: n })).timestamp;
const toTime = await timeOf(toBlock);
/** The first block at or after `t` (binary search on block timestamps). */
async function blockAt(t: bigint) {
  let lo = 1n;
  let hi = toBlock;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if ((await timeOf(mid)) < t) lo = mid + 1n;
    else hi = mid;
  }
  return lo;
}
const fromBlock = process.env.FROM_BLOCK
  ? BigInt(process.env.FROM_BLOCK)
  : process.env.HOURS
    ? await blockAt(toTime - BigInt(Math.round(Number(process.env.HOURS) * 3600)))
    : toBlock - BigInt(process.env.BLOCKS ?? 20_000) + 1n;
console.log(`scanning blocks ${fromBlock}..${toBlock} (${toBlock - fromBlock + 1n} blocks)`);
const cases: Record<string, unknown>[] = saved ? [...saved.cases, ...saved.zeroLossCases] : [];
const groupErrors: { block: string; pool: string; error: string }[] = saved?.groupsNotChecked ?? [];
let scannedFrom = saved ? BigInt(saved.scanned.fromBlock) : toBlock + 1n;
let scannedFromTime = saved ? await timeOf(scannedFrom) : toTime;
const startAt = scannedFrom - 1n;
if (saved) console.log(`resuming at block ${startAt} with ${cases.length} cases`);
let chunks = 0;

/**
 * One chunk's Swap and Sync logs. A long scan meets rate limits and dropped connections: a chunk is retried for up
 * to ~10 minutes; undefined means it could not be read, and the scan stops there so the scanned range has no holes.
 */
async function chunkLogs(from: bigint, to: bigint): Promise<Log[] | undefined> {
  let logs: Log[] | undefined;
  for (let attempt = 1; !logs; attempt++) {
    try {
      logs = await logClient
        .request({
          method: 'eth_getLogs',
          params: [
            {
              topics: [[SWAP_TOPIC, SYNC_TOPIC]],
              fromBlock: `0x${from.toString(16)}`,
              toBlock: `0x${to.toString(16)}`,
            },
          ],
        })
        .then(
          (ls) =>
            ls.map((l) => ({
              ...l,
              blockNumber: BigInt(l.blockNumber ?? 0),
              logIndex: Number(l.logIndex),
            })) as unknown as Log[],
        );
    } catch (e) {
      const msg = (e as Error).message.split('\n')[0];
      if (attempt >= 10) {
        console.log(`stopped at ${from}..${to}: ${msg}`);
        return undefined;
      }
      console.log(`  ${from}..${to}: ${msg}; retry ${attempt} in ${attempt * 10} s`);
      await sleep(attempt * 10_000);
    }
  }
  return logs;
}

// PARALLEL chunks are read at once (the log RPC answers CHUNK blocks a call, and download speed is the limit), then
// processed newest first, in order. The scan stops at the first chunk that cannot be read.
const PARALLEL = BigInt(process.env.PARALLEL ?? 8);
const prefetched = new Map<bigint, Promise<Log[] | undefined>>();
/** Runs `f` over `items`, at most `limit` at a time. Errors are left to the serial pass, which records them. */
async function warm<T>(items: T[], limit: number, f: (x: T) => Promise<unknown>) {
  const queue = [...items];
  const worker = async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await f(x).catch(() => undefined);
  };
  await Promise.all(Array.from({ length: limit }, worker));
}
const fromOf = (to: bigint) => (to - CHUNK + 1n < fromBlock ? fromBlock : to - CHUNK + 1n);
for (let to = startAt; to >= fromBlock; to -= CHUNK) {
  const started = Date.now();
  for (let k = 0n, t = to; k < PARALLEL && t >= fromBlock; k++, t -= CHUNK)
    if (!prefetched.has(t)) prefetched.set(t, chunkLogs(fromOf(t), t));
  const from = fromOf(to);
  const logs = await prefetched.get(to);
  prefetched.delete(to);
  if (!logs) break;
  scannedFrom = from;
  console.log(`chunk ${from}..${to}: ${logs.length} logs in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  scannedFromTime = await timeOf(from);
  chunks++;
  logs.sort((x, y) => Number((x.blockNumber ?? 0n) - (y.blockNumber ?? 0n)) || (x.logIndex ?? 0) - (y.logIndex ?? 0));
  const groups = new Map<string, SwapLog[]>();
  for (const s of parseSwaps(logs)) {
    const k = `${s.block}:${s.pair.toLowerCase()}`;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  // The reads the checks below need, several at once: the pools' tokens, then the blocks of the pools that count.
  const candidates = [...groups.values()].filter(
    (g) => g.length >= 3 && new Set(g.map((x) => x.zeroForOne)).size === 2,
  );
  await warm([...new Map(candidates.map((g) => [g[0].pair.toLowerCase(), g[0].pair])).values()], 8, infoOf);
  const counted = candidates.filter((g) => {
    const i = pairInfo.get(g[0].pair.toLowerCase());
    return i?.pancake && [i.token0, i.token1].some((t) => STABLES[t.toLowerCase()] || lower(t) === lower(WBNB));
  });
  await warm([...new Set(counted.map((g) => g[0].block))], 8, blockTxs);
  for (const group of groups.values()) {
    try {
      if (group.length < 3 || new Set(group.map((s) => s.zeroForOne)).size < 2) continue;
      const info = await infoOf(group[0].pair);
      if (!info?.pancake) continue;
      const quoteSide = [info.token0, info.token1].find((t) => STABLES[t.toLowerCase()] || lower(t) === lower(WBNB));
      if (!quoteSide) continue;
      const txs = await blockTxs(group[0].block);
      for (const s of group) {
        const tx = txs.get(s.txHash.toLowerCase()) ?? (await client.getTransaction({ hash: s.txHash }));
        Object.assign(s, { from: tx.from, to: tx.to, input: tx.input });
      }
      const same = (a: SwapLog, b: SwapLog) =>
        lower(a.from) === lower(b.from) || (!!a.to && lower(a.to) === lower(b.to) && lower(a.to) !== lower(ROUTER));
      for (let v = 1; v < group.length - 1; v++) {
        const victim = group[v];
        // The front-run is the swap just before the victim in this pool: no other swap moves the price in between.
        for (let f = v - 1; f === v - 1; f--) {
          const front = group[f];
          if (front.zeroForOne !== victim.zeroForOne || front.txHash === victim.txHash || same(front, victim)) continue;
          const back = group
            .slice(v + 1)
            .find((b) => b.zeroForOne !== victim.zeroForOne && b.txHash !== front.txHash && same(b, front));
          if (!back) continue;
          // The back-run sells what the front-run bought: between 99% and 101% of it.
          if (back.amountIn * 100n < front.amountOut * 99n || back.amountIn * 100n > front.amountOut * 101n) continue;
          const actorProfit = back.amountOut - front.amountIn; // in the token the actor put in
          if (actorProfit <= 0n) continue;
          const [rin, rout] = victim.zeroForOne ? [front.r0, front.r1] : [front.r1, front.r0];
          const counterfactual = amountOut(victim.amountIn, rin, rout);
          const loss = counterfactual - victim.amountOut;
          if (loss <= 0n) continue;

          const [tokenIn, tokenOut] = victim.zeroForOne ? [info.token0, info.token1] : [info.token1, info.token0];
          // The loss in the quote side (stablecoin or WBNB), at the reserves before the front-run.
          const quoteIs0 = lower(quoteSide) === lower(info.token0);
          const [rq, rb] = quoteIs0 ? [front.r0, front.r1] : [front.r1, front.r0];
          const lossInQuote = lower(tokenOut) === lower(quoteSide) ? loss : (loss * rq) / rb;
          let lossUsd: number;
          let usdSource: string;
          const stable = STABLES[quoteSide.toLowerCase()];
          if (stable) {
            lossUsd = Number(lossInQuote) / 1e18;
            usdSource = `${stable} taken as $1`;
          } else {
            const { usdPerWbnb, syncBlock } = await wbnbUsd(front.block, front.logIndex);
            lossUsd = (Number(lossInQuote) / 1e18) * usdPerWbnb;
            usdSource = `WBNB at ${usdPerWbnb.toFixed(4)} USDT: PancakeSwap V2 WBNB/USDT reserves, Sync in block ${syncBlock}`;
          }
          const traded = lower(quoteSide) === lower(info.token0) ? info.token1 : info.token0;
          const [t0, t1, tIn, tOut] = await Promise.all([info.token0, info.token1, tokenIn, tokenOut].map(tokenInfo));
          const c = {
            block: front.block.toString(),
            pool: front.pair,
            pair: `${t0.symbol}/${t1.symbol}`,
            token0: info.token0,
            token1: info.token1,
            frontRun: {
              tx: front.txHash,
              from: front.from,
              to: front.to,
              amountIn: front.amountIn.toString(),
              amountOut: front.amountOut.toString(),
              link: bscscan(front.txHash),
            },
            victim: {
              tx: victim.txHash,
              from: victim.from,
              to: victim.to,
              viaPancakeRouter: lower(victim.to) === lower(ROUTER),
              selector: victim.input?.slice(0, 10),
              tokenIn,
              tokenInSymbol: tIn.symbol,
              tokenInDecimals: tIn.decimals,
              tokenOut,
              tokenOutSymbol: tOut.symbol,
              tokenOutDecimals: tOut.decimals,
              amountIn: victim.amountIn.toString(),
              amountOut: victim.amountOut.toString(),
              link: bscscan(victim.txHash),
            },
            backRun: {
              tx: back.txHash,
              from: back.from,
              to: back.to,
              amountIn: back.amountIn.toString(),
              amountOut: back.amountOut.toString(),
              link: bscscan(back.txHash),
            },
            actorMatchedOn: lower(front.from) === lower(back.from) ? 'sender' : 'contract called',
            reservesBeforeFrontRun: { reserve0: front.r0.toString(), reserve1: front.r1.toString() },
            victimWouldHaveGot: counterfactual.toString(),
            victimGot: victim.amountOut.toString(),
            loss: loss.toString(),
            lossToken: tokenOut,
            // The token traded against the stablecoin or WBNB side; for WBNB/stablecoin pools, the WBNB side.
            tradedToken: {
              address: traded,
              symbol: (await tokenInfo(traded)).symbol,
              onPancakeSwapDefaultList: onList(traded),
            },
            lossUsd: lossUsd.toFixed(2),
            usdSource,
            actorProfitInInputToken: actorProfit.toString(),
            otherSwapsBetweenFrontRunAndVictim: group.slice(f + 1, v).map((x) => x.txHash),
          };
          cases.push(c);
          console.log(`case: block ${c.block} ${c.pair}, victim ${victim.txHash}, loss $${c.lossUsd}`);
          break;
        }
      }
    } catch (e) {
      // A read failed after the RPC's own retries: the group is recorded as not checked, never silently skipped.
      const msg = (e as Error).message.split('\n')[0];
      groupErrors.push({ block: group[0].block.toString(), pool: group[0].pair, error: msg });
      console.log(`  block ${group[0].block} pool ${group[0].pair} not checked: ${msg}`);
    }
  }
  if (chunks % 20 === 0) {
    console.log(`scanned ${scannedFrom}..${toBlock}: ${cases.length} cases`);
    save(); // keep what is found so far if the run is stopped
  }
}

save();

function save() {
  type Case = { lossUsd: string; tradedToken: { onPancakeSwapDefaultList: boolean } };
  cases.sort((a, b) => Number(b.block) - Number(a.block));
  const all = cases as unknown as Case[];
  // Loss that rounds to $0.00 is listed apart and left out of every total.
  const counted = all.filter((c) => Number(c.lossUsd) > 0);
  const zero = all.filter((c) => Number(c.lossUsd) <= 0);
  const totalUsd = counted.reduce((s, c) => s + Number(c.lossUsd), 0);
  const blocks = toBlock - scannedFrom + 1n;
  const hours = blocks > 0n ? Number(toTime - scannedFromTime) / 3600 : 0;
  const perDay = (x: number) => (hours > 0 ? (x / hours) * 24 : 0);
  const offList = counted.filter((c) => !c.tradedToken.onPancakeSwapDefaultList);
  const out = {
    chainId: 56,
    fetchedAt: new Date().toISOString(),
    script: 'evidence/fixtures/fetch-sandwiches.ts',
    rpc: { logs: logRpcs, reads: MAINNET_RPCS },
    method:
      'Every PancakeSwap V2 pool with a stablecoin or WBNB side. Same block and pool, same actor (sender, or contract called other than the PancakeSwap router): the swap directly before the victim in the pool goes the same way as the victim, and a later swap in the block sells 99% to 101% of what it bought, at a profit for the actor. Loss = constant-product output with the 0.25% fee at the reserves before the front-run, minus what the victim got. Reserves come from the pool Sync events.',
    factory: FACTORY,
    scanned: {
      fromBlock: scannedFrom.toString(),
      toBlock: toBlock.toString(),
      blocks: blocks.toString(),
      fromTime: new Date(Number(scannedFromTime) * 1000).toISOString(),
      toTime: new Date(Number(toTime) * 1000).toISOString(),
      hours: hours.toFixed(2),
    },
    casesFound: counted.length,
    totalLossUsdInScan: totalUsd.toFixed(2),
    perDay: { cases: perDay(counted.length).toFixed(1), lossUsd: perDay(totalUsd).toFixed(2) },
    defaultList: {
      definition: `${tokenList.name} token list v${tokenList.version.major}.${tokenList.version.minor}.${tokenList.version.patch} (${TOKEN_LIST_URL}), BSC entries; a case is on the list if the token traded against the stablecoin or WBNB side is`,
      tokens: listed.map((t) => `${t.symbol} ${t.address}`),
      casesOnList: counted.length - offList.length,
      casesOffList: offList.length,
      lossUsdOffList: offList.reduce((s, c) => s + Number(c.lossUsd), 0).toFixed(2),
    },
    zeroLossCasesFound: zero.length,
    groupsNotChecked: groupErrors,
    cases: counted,
    zeroLossCases: zero,
  };
  writeFileSync('evidence/fixtures/sandwiches.json', JSON.stringify(out, null, 2) + '\n');
  console.log(
    `wrote evidence/fixtures/sandwiches.json: ${counted.length} cases (+${zero.length} at $0.00) in ${blocks} blocks, ${hours.toFixed(1)} h, total $${totalUsd.toFixed(2)}`,
  );
}
