// pnpm recorded-order: one settled testnet batch, step by step, for the site's "See a real order" section.
// The batch is batch 0 of the live market, from the recorded end-to-end run (RUN below): Alice buys, Bob sells less,
// the batch settles, Alice's order fills in part. What the public sees is read from BSC testnet here (calldata,
// orderHandles, block times). The decrypted values are the ones recorded in that run, by the two test wallets.
// Read-only, no key. Writes evidence/data/recorded-order.json; `pnpm verify` compares it with the chain.
import { readFileSync, writeFileSync } from 'node:fs';

import type { Address, Hex } from 'viem';
import { createPublicClient, decodeFunctionData, http, parseAbi } from 'viem';
import { bscTestnet } from 'viem/chains';

import { PRIMARY_RPC, rpcFallback } from '../web/lib/rpc.ts';

const RUN = 'evidence/data/testnet/demo-run-2026-12-22.json';
const marketAbi = parseAbi([
  'function placeOrder(bool isBuy, bytes32 encSize, bytes32 encLimit, bytes inputProof)',
  'function orderHandles(uint256 orderId) view returns (bytes32 size, bytes32 limit, bytes32 locked, bytes32 fill)',
]);

const run = JSON.parse(readFileSync(RUN, 'utf8')) as {
  contracts: { FathomMarket: Address };
  ladder: { basePrice: string; tickSize: string };
  batch: string;
  settledPrice: string;
  alice: Address;
  bob: Address;
  orders: Record<'aliceBuy' | 'bobSell', { id: string; size: string; limitTick: number }>;
  decrypted: { aliceFill: string; bobFill: string };
  reference: { aliceFill: string; bobFill: string };
  txs: { label: string; hash: Hex }[];
};
if (run.decrypted.aliceFill !== run.reference.aliceFill || run.decrypted.bobFill !== run.reference.bobFill)
  throw new Error('the recorded fills differ from the reference');

const client = createPublicClient({
  chain: bscTestnet,
  transport: http(PRIMARY_RPC, { retryCount: 5, timeout: 30_000, fetchFn: rpcFallback(PRIMARY_RPC, 10_000).fetchFn }),
});
const market = run.contracts.FathomMarket;
const hashOf = (label: string) => {
  const tx = run.txs.find((t) => t.label === label);
  if (!tx) throw new Error(`${RUN} has no transaction "${label}"`);
  return tx.hash;
};
/** Amounts have 6 decimals on the encrypted side. */
const units = (v: bigint) => {
  const s = v.toString().padStart(7, '0');
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, '');
};
const priceOf = (tick: number) => BigInt(run.ladder.basePrice) + BigInt(tick) * BigInt(run.ladder.tickSize);

async function timeOf(hash: Hex) {
  const { blockNumber } = await client.getTransactionReceipt({ hash });
  const { timestamp } = await client.getBlock({ blockNumber });
  return { block: blockNumber.toString(), time: new Date(Number(timestamp) * 1000).toISOString() };
}

async function order(who: string, trader: Address, key: 'aliceBuy' | 'bobSell', label: string, fill: string) {
  const rec = run.orders[key];
  const tx = hashOf(label);
  const { input } = await client.getTransaction({ hash: tx });
  const decoded = decodeFunctionData({ abi: marketAbi, data: input });
  if (decoded.functionName !== 'placeOrder') throw new Error(`${tx} is not a placeOrder`);
  const handles = await client.readContract({
    address: market,
    abi: marketAbi,
    functionName: 'orderHandles',
    args: [BigInt(rec.id)],
  });
  return {
    who,
    trader,
    id: rec.id,
    tx,
    ...(await timeOf(tx)),
    // What anyone can read: the calldata of the order, then the handles the market stores.
    public: {
      side: decoded.args[0] ? 'buy' : 'sell',
      calldataSize: decoded.args[1],
      calldataLimit: decoded.args[2],
      handles: [...handles],
    },
    decrypted: {
      size: units(BigInt(rec.size)),
      limitPrice: priceOf(rec.limitTick).toString(),
      fill: units(BigInt(fill)),
      value: units(BigInt(fill) * BigInt(run.settledPrice)),
    },
  };
}

const settleTx = hashOf(`settle batch ${run.batch}`);
const out = {
  script: 'evidence/recorded-order.ts',
  record: RUN,
  chainId: 97,
  market,
  batch: run.batch,
  base: 'cWBNBMock',
  quote: 'cUSDCMock',
  orders: [
    await order('Alice', run.alice, 'aliceBuy', 'Alice: place buy (size, limit encrypted)', run.decrypted.aliceFill),
    await order('Bob', run.bob, 'bobSell', 'Bob: place sell (size, limit encrypted)', run.decrypted.bobFill),
  ],
  settle: { tx: settleTx, ...(await timeOf(settleTx)), price: run.settledPrice },
};
writeFileSync('evidence/data/recorded-order.json', JSON.stringify(out, null, 2) + '\n');
console.log(`wrote evidence/data/recorded-order.json: batch ${out.batch}, settled at $${out.settle.price}`);
process.exit(0);
