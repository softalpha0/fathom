// Public reads of the market: what anyone can see without a key.
import { type Address, BaseError, ContractFunctionRevertedError, type Hex, isAddressEqual, parseEventLogs } from 'viem';

import { publicClient } from './config';
import { type Pause, pauseOf } from './meme-rules';
import { BNB, type Venue } from './venue';

const reader =
  (v: Venue) =>
  <T>(functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({ address: v.market, abi: v.marketAbi, functionName, args }) as Promise<T>;

export interface Ladder {
  basePrice: bigint;
  tickSize: bigint;
  numTicks: number;
  /** Dollar price of each tick, index = tick. */
  prices: bigint[];
}

export interface BatchView {
  id: bigint;
  closesAt: bigint;
  now: bigint;
  settled: boolean;
  price: bigint;
  buys: bigint[];
  sells: bigint[];
  ladder?: Ladder;
  ladderError?: string;
  /** The contract's name for that error, if it has one. */
  ladderErrorName?: string;
}

export interface Feed {
  /** Dollars with 8 decimals. */
  answer: bigint;
  updatedAt: bigint;
  maxAge: bigint;
}

export interface OrderView {
  id: bigint;
  trader: Address;
  batchId: bigint;
  isBuy: boolean;
  cancelled: boolean;
  handles: { size: Hex; limit: Hex; locked: Hex; fill: Hex };
  /** `others`: orders on the other side of the batch that are not cancelled. Public, like all counts. */
  batch: { settled: boolean; price: bigint; others: number };
  ladder?: Ladder;
  placedTx?: Hex;
}

function toLadder([basePrice, tickSize, numTicks]: [bigint, bigint, number]): Ladder | undefined {
  if (basePrice === 0n) return undefined;
  return {
    basePrice,
    tickSize,
    numTicks,
    prices: Array.from({ length: numTicks }, (_, i) => basePrice + BigInt(i) * tickSize),
  };
}

export async function readFeed(v: Venue = BNB): Promise<Feed> {
  const [[, answer, , updatedAt], maxAge] = await Promise.all([
    publicClient.readContract({ address: v.feed, abi: v.feedAbi, functionName: 'latestRoundData' }) as Promise<
      [bigint, bigint, bigint, bigint, bigint]
    >,
    reader(v)<bigint>('MAX_PRICE_AGE'),
  ]);
  return { answer, updatedAt, maxAge };
}

/** The name of the error a contract call reverted with. Anything else, like an RPC that is down, is thrown again. */
function revertName(e: unknown): string {
  const revert = e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError);
  if (revert instanceof ContractFunctionRevertedError) return revert.data?.errorName ?? 'unknown';
  throw e;
}

/** Meme market only: why it takes no orders now, if it doesn't, and its price if there is one. */
export async function readMemePrice(v: Venue, batch: BatchView): Promise<{ feed?: Feed; pause?: Pause }> {
  let error = batch.ladderErrorName;
  const [feed, last] = await Promise.all([
    readFeed(v).catch((e: unknown) => {
      error = revertName(e);
      return undefined;
    }),
    publicClient.readContract({
      address: v.feed,
      abi: v.feedAbi,
      functionName: 'lastObservationAt',
    }) as Promise<bigint>,
  ]);
  const pause = pauseOf({
    error,
    now: Number(batch.now),
    lastObservationAt: Number(last),
    closesAt: Number(batch.closesAt),
  });
  return { feed, pause };
}

export async function readBatch(id?: bigint, v: Venue = BNB): Promise<BatchView> {
  const read = reader(v);
  const batchId = id ?? (await read<bigint>('currentBatch'));
  const [closesAt, info, block] = await Promise.all([
    read<bigint>('batchClosesAt', [batchId]),
    read<[boolean, bigint, bigint[], bigint[]]>('batchInfo', [batchId]),
    publicClient.getBlock(),
  ]);
  const view: BatchView = {
    id: batchId,
    closesAt,
    now: block.timestamp,
    settled: info[0],
    price: info[1],
    buys: [...info[2]],
    sells: [...info[3]],
  };
  try {
    view.ladder = toLadder(await read<[bigint, bigint, number]>('batchLadder', [batchId]));
  } catch (e) {
    // batchLadder reverts for the open batch when the feed is stale or out of range: no order can be placed then.
    view.ladderError = (e as { shortMessage?: string }).shortMessage ?? 'The price feed is stale or out of range.';
    if (v.creator) view.ladderErrorName = revertName(e);
  }
  return view;
}

/** Closed batches of the last `lookback` that have orders and are not settled yet. */
export async function unsettledBatches(current: bigint, lookback = 24n, v: Venue = BNB) {
  const ids: bigint[] = [];
  for (let b = current - 1n; b >= 0n && b >= current - lookback; b--) ids.push(b);
  const infos = await publicClient.multicall({
    contracts: ids.map((b) => ({ address: v.market, abi: v.marketAbi, functionName: 'batchInfo', args: [b] })),
    allowFailure: false,
  });
  return ids.filter((_, i) => {
    const [settled, , buys, sells] = infos[i] as [boolean, bigint, bigint[], bigint[]];
    return !settled && buys.length + sells.length > 0;
  });
}

/**
 * The order a transaction placed: its id, from the OrderPlaced event, and the ladder it landed on. The ladder is read
 * in the order's own block. In an earlier block it can still be the one the contract only expected.
 */
export async function landedOrder(hash: Hex, v: Venue = BNB): Promise<{ id: bigint; prices?: bigint[] } | undefined> {
  const { logs, blockNumber } = await publicClient.getTransactionReceipt({ hash });
  const [placed] = parseEventLogs({
    abi: v.marketAbi,
    eventName: 'OrderPlaced',
    logs: logs.filter((l) => isAddressEqual(l.address, v.market)),
  });
  if (!placed) return undefined;
  const { orderId: id, batchId } = placed.args as unknown as { orderId: bigint; batchId: bigint };
  // The RPC node that answers may be a block behind the one that had the receipt: ask again.
  for (let i = 0; i < 4; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1500));
    const ladder = await (
      publicClient.readContract({
        address: v.market,
        abi: v.marketAbi,
        functionName: 'batchLadder',
        args: [batchId],
        blockNumber,
      }) as Promise<[bigint, bigint, number]>
    ).catch(() => undefined);
    if (ladder) return { id, prices: toLadder(ladder)?.prices };
  }
  return { id };
}

/** The orders a trader placed, newest first, from the last `scan` orders (multicall over orderInfo). */
export async function readOrdersOf(trader: Address, scan = 300n, v: Venue = BNB): Promise<OrderView[]> {
  const count = await reader(v)<bigint>('orderCount');
  const ids: bigint[] = [];
  for (let i = count - 1n; i >= 0n && i >= count - scan; i--) ids.push(i);
  if (ids.length === 0) return [];
  const infos = (await publicClient.multicall({
    contracts: ids.map((id) => ({ address: v.market, abi: v.marketAbi, functionName: 'orderInfo', args: [id] })),
    allowFailure: false,
  })) as [Address, bigint, boolean, boolean][];
  const mine = ids.filter((_, i) => infos[i][0].toLowerCase() === trader.toLowerCase());
  return Promise.all(mine.map((id) => readOrder(id, v, infos[ids.indexOf(id)])));
}

export async function readOrder(
  id: bigint,
  v: Venue = BNB,
  info?: [Address, bigint, boolean, boolean],
): Promise<OrderView> {
  const read = reader(v);
  const [trader, batchId, isBuy, cancelled] =
    info ?? (await read<[Address, bigint, boolean, boolean]>('orderInfo', [id]));
  const [handles, batchInfo, ladder] = await Promise.all([
    read<[Hex, Hex, Hex, Hex]>('orderHandles', [id]),
    read<[boolean, bigint, bigint[], bigint[]]>('batchInfo', [batchId]),
    read<[bigint, bigint, number]>('batchLadder', [batchId]).catch(() => undefined),
  ]);
  const across = [...batchInfo[isBuy ? 3 : 2]];
  const cancelledAcross = await Promise.all(
    across.map(async (x) => (await read<[Address, bigint, boolean, boolean]>('orderInfo', [x]))[3]),
  );
  return {
    id,
    trader,
    batchId,
    isBuy,
    cancelled,
    handles: { size: handles[0], limit: handles[1], locked: handles[2], fill: handles[3] },
    batch: { settled: batchInfo[0], price: batchInfo[1], others: cancelledAcross.filter((x) => !x).length },
    ladder: ladder && toLadder(ladder),
  };
}
