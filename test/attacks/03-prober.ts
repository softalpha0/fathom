import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LADDER, deployFathom } from '../helpers/fathom.ts';
import { MIN_SIZE, maxPrice } from '../reference/matcher.ts';

const TOP = maxPrice(LADDER);
const UNIT = 1_000_000n;

// PRD attack 3: a prober places tiny orders to find out whether there is liquidity.
void describe('Attack 3: probing with tiny orders', function () {
  void it('an order below MIN_SIZE fills 0 whether or not liquidity is there, and nothing reverts', async function () {
    for (const liquidity of [0n, 5n * UNIT]) {
      const f = await deployFathom();
      const [, prober, whale] = f.wallets;
      await f.deposit(prober, 'base', MIN_SIZE - 1n);
      if (liquidity > 0n) {
        await f.deposit(whale, 'quote', liquidity * TOP);
        await f.place(whale, true, liquidity, 255);
      }
      const probe = await f.place(prober, false, MIN_SIZE - 1n, 0);
      await f.market.write.settle([await f.closeBatch()]);
      // Same answer with and without a counterparty: the prober learns nothing.
      assert.equal(await f.fillOf(probe.id, prober), 0n, `liquidity ${liquidity}`);
      assert.equal(await f.balanceOf(prober, 'base'), MIN_SIZE - 1n);
      assert.equal(await f.balanceOf(prober, 'quote'), 0n);
    }
  });

  void it("dust does not take any of an honest order's fill", async function () {
    const f = await deployFathom();
    const [, prober, buyer, seller] = f.wallets;
    await f.deposit(prober, 'base', MIN_SIZE - 1n);
    await f.deposit(seller, 'base', 2n * UNIT);
    await f.deposit(buyer, 'quote', 2n * UNIT * TOP);
    await f.place(prober, false, MIN_SIZE - 1n, 0); // first in time priority
    const sell = await f.place(seller, false, 2n * UNIT, 0);
    const buy = await f.place(buyer, true, 2n * UNIT, 255);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(sell.id, seller), 2n * UNIT);
    assert.equal(await f.fillOf(buy.id, buyer), 2n * UNIT);
  });
});
