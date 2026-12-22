// pnpm demo:measure: settlement receipts at 3+3 and 6+6 orders on the deployed BSC testnet market.
// One order per address per side, so six traders (Alice, Bob and four helper wallets) each place one buy and
// one sell. Inputs are encrypted before the batch window, then sent. Every fill is decrypted by its own trader
// and checked against the plain reference matcher. HCU is not in a receipt: per-step HCU comes from the mock.
// The record is rewritten after each shape, so an interrupted run keeps its results.
import type { Hex } from 'viem';

import { matchBatch, maxPrice, type RefOrder } from '../../test/reference/matcher.ts';
import {
  decrypt,
  deposit,
  encryptOrder,
  freshBatch,
  helpers,
  ladderOf,
  loadDeployment,
  NUM_TICKS,
  parties,
  read,
  sendOrder,
  settleWhenClosed,
  writeJson,
} from './lib.ts';

const BUY = 3_000n;
const SELL = 2_000n;
const SHAPES = (process.argv[2] ?? '3,6').split(',').map(Number);

const { alice, bob } = await parties();
const traders = [alice, bob, ...(await helpers(alice, Math.max(...SHAPES) - 2))];
const names = traders.map((_, i) => (i === 0 ? 'Alice' : i === 1 ? 'Bob' : `helper ${i - 2}`));
const { vault, market } = loadDeployment();
const rows: {
  shape: string;
  batch: bigint;
  ladder: { basePrice: bigint; tickSize: bigint; numTicks: number };
  price: bigint;
  settleGas: bigint;
  settleTx: Hex;
  fills: { orderId: bigint; trader: string; isBuy: boolean; fill: bigint; reference: bigint }[];
  matched: boolean;
}[] = [];
const startedAt = new Date().toISOString();
const file = `evidence/data/testnet/settle-gas-${startedAt.slice(0, 16).replace(/:/g, '')}-${market.address.slice(2, 10)}.json`;

for (const n of SHAPES) {
  const group = traders.slice(0, n);
  // Buys lock at the top of the batch ladder; deposit for today's ladder with $20 of room.
  const top = maxPrice(await ladderOf(market, await read<bigint>(market, 'currentBatch'))) + 20n;
  for (const [i, p] of group.entries()) {
    await deposit(p, `${names[i]} (${n}+${n})`, vault, 'quote', BUY * top);
    await deposit(p, `${names[i]} (${n}+${n})`, vault, 'base', SELL);
  }
  const inputs = [];
  for (const p of group)
    inputs.push({
      buy: await encryptOrder(p, market, BUY, NUM_TICKS - 1),
      sell: await encryptOrder(p, market, SELL, 0),
    });

  const batch = await freshBatch(market, BigInt(30 + 30 * n));
  const placed: { id: bigint; batch: bigint; trader: number; isBuy: boolean }[] = [];
  for (const [i, p] of group.entries()) {
    const buy = await sendOrder(p, `${n}+${n}: ${names[i]} buy`, market, true, inputs[i].buy);
    placed.push({ ...buy, trader: i, isBuy: true });
    const sell = await sendOrder(p, `${n}+${n}: ${names[i]} sell`, market, false, inputs[i].sell);
    placed.push({ ...sell, trader: i, isBuy: false });
  }
  for (const o of placed)
    if (o.batch !== batch) throw new Error(`order ${o.id} landed in batch ${o.batch}, not ${batch}; run again`);

  const { receipt, price } = await settleWhenClosed(alice, market, batch, `settle ${n} + ${n} (batch ${batch})`);
  const ladder = await ladderOf(market, batch);
  if (maxPrice(ladder) > top) throw new Error('the feed moved more than $20 between deposit and order; run again');

  // Reference: this batch's orders, with each trader's deposit as their only balance (it covers every lock).
  const balances = new Map<string, bigint>();
  for (const p of group) {
    balances.set(`${p.account.address}:quote`, BUY * top);
    balances.set(`${p.account.address}:base`, SELL);
  }
  const orders: RefOrder[] = placed.map((o) => ({
    trader: traders[o.trader].account.address,
    isBuy: o.isBuy,
    size: o.isBuy ? BUY : SELL,
    tick: o.isBuy ? NUM_TICKS - 1 : 0,
  }));
  const ref = matchBatch(ladder, orders, price * 10n ** 8n, balances);
  const fills = [];
  for (const [i, o] of placed.entries()) {
    const handle = (await read<Hex[]>(market, 'orderHandles', [o.id]))[3];
    const fill = await decrypt(traders[o.trader], handle, market.address);
    fills.push({ orderId: o.id, trader: names[o.trader], isBuy: o.isBuy, fill, reference: ref[i].fill });
  }
  const matched = fills.every((x) => x.fill === x.reference);
  rows.push({
    shape: `${n}+${n}`,
    batch,
    ladder,
    price,
    settleGas: receipt.gasUsed,
    settleTx: receipt.transactionHash,
    fills,
    matched,
  });
  console.log({ shape: `${n}+${n}`, price, settleGas: receipt.gasUsed, matched });
  writeJson(file, {
    chainId: 97,
    runAt: startedAt,
    script: 'scripts/demo/measure.ts',
    contracts: { FathomVault: vault.address, FathomMarket: market.address },
    traders: traders.map((p, i) => ({ name: names[i], address: p.account.address })),
    rows,
    txs: traders.flatMap((p) => p.log).sort((a, b) => Number(BigInt(a.block) - BigInt(b.block))),
  });
}
process.exit(rows.every((r) => r.matched) ? 0 : 1);
