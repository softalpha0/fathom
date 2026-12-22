import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FEED_PRICE, LADDER, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';

const TOP = maxPrice(LADDER);
const UNIT = 1_000_000n;

// PRD attack 4: a trader orders more than their balance covers.
void describe('Attack 4: ordering more than the balance', function () {
  void it('a sell larger than the balance is capped to the balance, with no revert', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 2n * UNIT);
    await f.deposit(bob, 'quote', 9n * UNIT * TOP);
    const sell = await f.place(alice, false, 1_000n * UNIT, 0);
    await f.place(bob, true, 9n * UNIT, 255);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(sell.id, alice), 2n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
    assert.equal(await f.balanceOf(alice, 'quote'), 2n * UNIT * FEED_PRICE);
    assert.equal(await f.balanceOf(bob, 'base'), 2n * UNIT);
  });

  void it('a buy with an empty balance becomes a zero order', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(bob, 'base', 5n * UNIT);
    const buy = await f.place(alice, true, 5n * UNIT, 255);
    const sell = await f.place(bob, false, 5n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(buy.id, alice), 0n);
    assert.equal(await f.fillOf(sell.id, bob), 0n);
    assert.equal(await f.balanceOf(bob, 'base'), 5n * UNIT);
  });

  void it('two orders cannot spend the same balance twice', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 3n * UNIT);
    await f.deposit(bob, 'quote', 20n * UNIT * TOP);
    // One order per side per batch, so the second sell goes in the next batch while the first is still open.
    const first = await f.place(alice, false, 3n * UNIT, 0);
    await f.place(bob, true, 10n * UNIT, 255);
    const batch = await f.closeBatch();
    const second = await f.place(alice, false, 3n * UNIT, 0); // nothing left to lock
    await f.place(bob, true, 10n * UNIT, 255);
    await f.market.write.settle([batch]);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(first.id, alice), 3n * UNIT);
    assert.equal(await f.fillOf(second.id, alice), 0n);
    assert.equal(await f.balanceOf(bob, 'base'), 3n * UNIT);
  });

  void it('withdrawing funds locked in an open order is not possible', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.deposit(alice, 'base', 3n * UNIT);
    await f.place(alice, false, 3n * UNIT, 0);
    await f.withdraw(alice, 'base', 3n * UNIT);
    assert.equal(await f.tokenBalance(alice, 'base'), 0n);
  });
});
