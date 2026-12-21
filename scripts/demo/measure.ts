// pnpm demo:measure: settlement receipts at 3+3 and 6+6 orders on BSC testnet, on a freshly centred market
// added to the deployed vault. The record is rewritten after each shape, so an interrupted run keeps its results.
// Alice places every buy and Bob every sell (the cap counts orders, not traders). Fills are decrypted and checked
// against the plain reference matcher. HCU is not in a receipt: per-step HCU comes from the mock (test/gas).
import type { Hex } from 'viem';

import { matchBatch, maxPrice, type RefOrder } from '../../test/reference/matcher.ts';
import {
  addMarket,
  decrypt,
  deposit,
  freshBatch,
  loadDeployment,
  NUM_TICKS,
  parties,
  placeOrder,
  read,
  settleWhenClosed,
  TICK_SIZE,
  writeJson,
} from './lib.ts';

const BUY = 3_000n;
const SELL = 2_000n;
const SHAPES = (process.argv[2] ?? '3,6').split(',').map(Number);

const { alice, bob } = await parties();
const { vault } = loadDeployment();
const { market, basePrice, answer } = await addMarket(alice, vault);
const ladder = { basePrice, tickSize: TICK_SIZE, numTicks: NUM_TICKS };
const top = maxPrice(ladder);
const rows: { shape: string; batch: bigint; price: bigint; settleGas: bigint; settleTx: Hex; matched: boolean }[] = [];
const startedAt = new Date().toISOString();

for (const n of SHAPES) {
  await deposit(alice, `Alice (${n}+${n})`, vault, 'quote', BigInt(n) * BUY * top);
  await deposit(bob, `Bob (${n}+${n})`, vault, 'base', BigInt(n) * SELL);
  const batch = await freshBatch(market, BigInt(30 + 30 * n));
  const ids: { id: bigint; isBuy: boolean }[] = [];
  for (let i = 0; i < n; i++) {
    ids.push({
      ...(await placeOrder(alice, `${n}+${n}: Alice buy ${i + 1}`, market, true, BUY, NUM_TICKS - 1)),
      isBuy: true,
    });
    ids.push({ ...(await placeOrder(bob, `${n}+${n}: Bob sell ${i + 1}`, market, false, SELL, 0)), isBuy: false });
  }
  for (const o of ids) {
    const [, b] = await read<[string, bigint]>(market, 'orderInfo', [o.id]);
    if (b !== batch) throw new Error(`order ${o.id} landed in batch ${b}, not ${batch}; run again`);
  }
  const receipt = await settleWhenClosed(alice, market, batch, `settle ${n} + ${n} (batch ${batch})`);
  const [, price] = await read<[boolean, bigint]>(market, 'batchInfo', [batch]);

  // Reference: only this batch's orders, with each side's locked funds as its only balance.
  const balances = new Map<string, bigint>([
    [`${alice.account.address}:quote`, BigInt(n) * BUY * top],
    [`${bob.account.address}:base`, BigInt(n) * SELL],
  ]);
  const orders: RefOrder[] = ids.map((o) => ({
    trader: o.isBuy ? alice.account.address : bob.account.address,
    isBuy: o.isBuy,
    size: o.isBuy ? BUY : SELL,
    tick: o.isBuy ? NUM_TICKS - 1 : 0,
  }));
  const ref = matchBatch(ladder, orders, price * 10n ** 8n, balances);
  let matched = true;
  for (let i = 0; i < ids.length; i++) {
    const p = ids[i].isBuy ? alice : bob;
    const fill = await decrypt(p, (await read<Hex[]>(market, 'orderHandles', [ids[i].id]))[3], market.address);
    if (fill !== ref[i].fill) matched = false;
  }
  rows.push({
    shape: `${n}+${n}`,
    batch,
    price,
    settleGas: receipt.gasUsed,
    settleTx: receipt.transactionHash,
    matched,
  });
  console.log(rows.at(-1));
  writeJson(`evidence/data/testnet/settle-gas-${startedAt.slice(0, 10)}.json`, {
    chainId: 97,
    runAt: startedAt,
    script: 'scripts/demo/measure.ts',
    contracts: { FathomVault: vault.address, FathomMarket: market.address },
    ladder,
    feedAnswerAtDeploy: answer,
    rows,
    txs: [...alice.log, ...bob.log].sort((a, b) => Number(BigInt(a.block) - BigInt(b.block))),
  });
}
process.exit(rows.every((r) => r.matched) ? 0 : 1);
