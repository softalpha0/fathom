// Public reads of the market: what anyone can see without a key.
import { type Address, type Hex, isAddressEqual, parseEventLogs } from 'viem';

import { FEED, feedAbi, MARKET, marketAbi, publicClient } from './config';

const read = <T>(functionName: string, args: readonly unknown[] = []) =>
  publicClient.readContract({ address: MARKET, abi: marketAbi, functionName, args }) as Promise<T>;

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

export async function readFeed(): Promise<Feed> {
  const [[, answer, , updatedAt], maxAge] = await Promise.all([
    publicClient.readContract({ address: FEED, abi: feedAbi, functionName: 'latestRoundData' }),
    read<bigint>('MAX_PRICE_AGE'),
  ]);
  return { answer, updatedAt, maxAge };
}

export async function readBatch(id?: bigint): Promise<BatchView> {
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
  }
  return view;
}

/** Closed batches of the last `lookback` that have orders and are not settled yet. */
export async function unsettledBatches(current: bigint, lookback = 24n) {
  const ids: bigint[] = [];
  for (let b = current - 1n; b >= 0n && b >= current - lookback; b--) ids.push(b);
  const infos = await publicClient.multicall({
    contracts: ids.map((b) => ({ address: MARKET, abi: marketAbi, functionName: 'batchInfo', args: [b] })),
    allowFailure: false,
  });
  return ids.filter((_, i) => {
    const [settled, , buys, sells] = infos[i] as [boolean, bigint, bigint[], bigint[]];
    return !settled && buys.length + sells.length > 0;
  });
}

/** The id the market gave an order, from the OrderPlaced event of its transaction. */
export async function orderIdOf(hash: Hex): Promise<bigint | undefined> {
  const { logs } = await publicClient.getTransactionReceipt({ hash });
  const [placed] = parseEventLogs({
    abi: marketAbi,
    eventName: 'OrderPlaced',
    logs: logs.filter((l) => isAddressEqual(l.address, MARKET)),
  });
  return (placed?.args as { orderId?: bigint } | undefined)?.orderId;
}

/** The orders a trader placed, newest first, from the last `scan` orders (multicall over orderInfo). */
export async function readOrdersOf(trader: Address, scan = 300n): Promise<OrderView[]> {
  const count = await read<bigint>('orderCount');
  const ids: bigint[] = [];
  for (let i = count - 1n; i >= 0n && i >= count - scan; i--) ids.push(i);
  if (ids.length === 0) return [];
  const infos = (await publicClient.multicall({
    contracts: ids.map((id) => ({ address: MARKET, abi: marketAbi, functionName: 'orderInfo', args: [id] })),
    allowFailure: false,
  })) as [Address, bigint, boolean, boolean][];
  const mine = ids.filter((_, i) => infos[i][0].toLowerCase() === trader.toLowerCase());
  return Promise.all(mine.map((id) => readOrder(id, infos[ids.indexOf(id)])));
}

export async function readOrder(id: bigint, info?: [Address, bigint, boolean, boolean]): Promise<OrderView> {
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
