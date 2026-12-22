import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LADDER, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';

// Per-transaction limits on BSC testnet, read from the HCULimit contract on Day 1 (docs/GAS.md).
const MAX_TX = 20_000_000n;
const MAX_DEPTH = 5_000_000n;
// The brief: lower the cap if a full settlement at the cap goes over about 18M HCU or 4.5M depth.
const BUDGET_TX = 18_000_000n;
const BUDGET_DEPTH = 4_500_000n;
const UNIT = 1_000_000n;

void describe('HCU per transaction (mock)', function () {
  void it('deposit, place, cancel, withdraw and settle at 1+1, 3+3 and 6+6 stay inside the budget', async function () {
    const f = await deployFathom();
    const traders = f.wallets.slice(1, 13);
    const top = maxPrice(LADDER);
    const rows: [string, bigint, bigint, bigint][] = [];
    const measure = async (label: string, hash: `0x${string}`, budget = [MAX_TX, MAX_DEPTH]) => {
      const { globalHCU, maxHCUDepth } = await f.fhevm.computeTransactionHCU(hash);
      const gas = (await f.publicClient.getTransactionReceipt({ hash })).gasUsed;
      rows.push([label, BigInt(globalHCU), BigInt(maxHCUDepth), gas]);
      assert.ok(BigInt(globalHCU) <= budget[0] && BigInt(maxHCUDepth) <= budget[1], `${label} over budget`);
    };

    for (let i = 0; i < 6; i++) {
      await f.deposit(traders[i], 'quote', 20n * UNIT * top);
      await f.deposit(traders[6 + i], 'base', 20n * UNIT);
    }
    await measure('deposit', await f.deposit(traders[0], 'quote', UNIT));
    const extra = await f.place(traders[0], true, UNIT, 9);
    await measure('cancelOrder', await f.market.write.cancelOrder([extra.id], { account: traders[0].account }));

    for (const n of [1, 3, 6]) {
      await f.closeBatch();
      for (let i = 0; i < n; i++) {
        const buy = await f.place(traders[i], true, 3n * UNIT, 9);
        const sell = await f.place(traders[6 + i], false, 2n * UNIT, 0);
        if (n === 1) {
          await measure('placeOrder (buy)', buy.hash);
          await measure('placeOrder (sell)', sell.hash);
        }
      }
      await measure(`settle ${n} + ${n}`, await f.market.write.settle([await f.closeBatch()]), [
        BUDGET_TX,
        BUDGET_DEPTH,
      ]);
    }
    await measure('withdraw', await f.withdraw(traders[6], 'quote', UNIT));

    console.log('step | HCU (mock) | depth (mock) | gas (local mock chain)');
    for (const [label, hcu, depth, gas] of rows) console.log(`${label} | ${hcu} | ${depth} | ${gas}`);
  });
});
