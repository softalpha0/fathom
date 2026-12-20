import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PARAMS, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';

// Per-transaction limits on BSC testnet, read from the HCULimit contract on Day 1 (docs/GAS.md).
const MAX_TX = 20_000_000n;
const MAX_DEPTH = 5_000_000n;
const UNIT = 1_000_000n;

void describe('HCU per transaction (mock)', function () {
  void it('place, cancel and settle at the side cap stay under the testnet HCU limits', async function () {
    const f = await deployFathom();
    const traders = f.wallets.slice(1, 13);
    const cap = Number(await f.market.read.MAX_ORDERS_PER_SIDE());
    const top = maxPrice(PARAMS);
    const rows: [string, bigint, bigint, bigint][] = [];
    const measure = async (label: string, hash: `0x${string}`) => {
      const { globalHCU, maxHCUDepth } = await f.fhevm.computeTransactionHCU(hash);
      const gas = (await f.publicClient.getTransactionReceipt({ hash })).gasUsed;
      rows.push([label, BigInt(globalHCU), BigInt(maxHCUDepth), gas]);
      assert.ok(BigInt(globalHCU) <= MAX_TX && BigInt(maxHCUDepth) <= MAX_DEPTH, `${label} over the HCU limit`);
    };

    for (let i = 0; i < cap; i++) {
      await f.deposit(traders[i], 'quote', 5n * UNIT * top);
      await f.deposit(traders[cap + i], 'base', 5n * UNIT);
    }
    await measure('deposit (confidentialTransferAndCall)', await f.deposit(traders[0], 'quote', UNIT));
    const extra = await f.place(traders[0], true, UNIT, 255);
    await measure('cancelOrder', await f.market.write.cancelOrder([extra.id], { account: traders[0].account }));
    for (let i = 0; i < cap; i++) {
      const buy = await f.place(traders[i], true, 4n * UNIT, 255);
      const sell = await f.place(traders[cap + i], false, 3n * UNIT, 0);
      if (i === 0) {
        await measure('placeOrder buy', buy.hash);
        await measure('placeOrder sell', sell.hash);
      }
    }
    await measure(`settle ${cap} + ${cap} (all eligible)`, await f.market.write.settle([await f.closeBatch()]));
    await measure('withdraw', await f.withdraw(traders[0], 'base', UNIT));

    console.log('step | HCU | depth | gas (local)');
    for (const [label, hcu, depth, gas] of rows) console.log(`${label} | ${hcu} | ${depth} | ${gas}`);
  });
});
