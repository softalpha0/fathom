import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PARAMS, PRICE_TICK, FEED_PRICE, deployFathom } from './helpers/fathom.ts';
import { maxPrice } from './reference/matcher.ts';

const TOP = maxPrice(PARAMS);
const UNIT = 1_000_000n; // 6 decimals

void describe('FathomVault + FathomMarket (mode A)', function () {
  void it('deposits into the vault and only the trader can read the balance', async function () {
    const f = await deployFathom();
    const [owner, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 5_000n * UNIT);
    assert.equal(await f.balanceOf(alice, 'quote'), 5_000n * UNIT);
    const handle = await f.vault.read.balanceOf([alice.account.address, f.tokens.quote.wrapper.address]);
    await assert.rejects(f.decrypt64(handle, f.vault.address, bob));
    await assert.rejects(f.decrypt64(handle, f.vault.address, owner));
  });

  void it('matches 1 vs 1 at the reference price, refunds the rest and withdraws', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 10n * UNIT * TOP);
    await f.deposit(bob, 'base', 4n * UNIT);

    const buy = await f.place(alice, true, 10n * UNIT, PRICE_TICK + 5);
    const sell = await f.place(bob, false, 4n * UNIT, PRICE_TICK - 3);
    const batch = await f.closeBatch();
    await f.market.write.settle([batch]);

    assert.equal(await f.fillOf(buy.id, alice), 4n * UNIT);
    assert.equal(await f.fillOf(sell.id, bob), 4n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 4n * UNIT);
    assert.equal(await f.balanceOf(alice, 'quote'), 10n * UNIT * TOP - 4n * UNIT * FEED_PRICE);
    assert.equal(await f.balanceOf(bob, 'base'), 0n);
    assert.equal(await f.balanceOf(bob, 'quote'), 4n * UNIT * FEED_PRICE);

    const [settled, price] = await f.market.read.batchInfo([batch]);
    assert.equal(settled, true);
    assert.equal(price, FEED_PRICE);

    await f.withdraw(bob, 'quote', 4n * UNIT * FEED_PRICE);
    assert.equal(await f.balanceOf(bob, 'quote'), 0n);
    const tokenHandle = await f.tokens.quote.wrapper.read.confidentialBalanceOf([bob.account.address]);
    assert.equal(await f.decrypt64(tokenHandle, f.tokens.quote.wrapper.address, bob), 4n * UNIT * FEED_PRICE);
  });

  void it('fills by time priority and leaves out orders whose limit misses the price', async function () {
    const f = await deployFathom();
    const [, a, b, c, d] = f.wallets;
    for (const w of [a, b]) await f.deposit(w, 'quote', 5n * UNIT * TOP);
    for (const w of [c, d]) await f.deposit(w, 'base', 5n * UNIT);

    const early = await f.place(a, true, 3n * UNIT, PRICE_TICK);
    const late = await f.place(b, true, 3n * UNIT, PRICE_TICK + 1);
    const tooHigh = await f.place(c, false, 5n * UNIT, PRICE_TICK + 1); // asks above the price: out
    const seller = await f.place(d, false, 4n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);

    assert.equal(await f.fillOf(early.id, a), 3n * UNIT);
    assert.equal(await f.fillOf(late.id, b), 1n * UNIT);
    assert.equal(await f.fillOf(tooHigh.id, c), 0n);
    assert.equal(await f.fillOf(seller.id, d), 4n * UNIT);
    assert.equal(await f.balanceOf(c, 'base'), 5n * UNIT);
  });

  void it('cancels an open order, returns its funds and skips it at settlement', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 2n * UNIT);
    await f.deposit(bob, 'quote', 2n * UNIT * TOP);
    const sell = await f.place(alice, false, 2n * UNIT, 0);
    await f.place(bob, true, 2n * UNIT, 255);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);

    await assert.rejects(f.market.write.cancelOrder([sell.id], { account: bob.account }), /NotTrader/);
    await f.market.write.cancelOrder([sell.id], { account: alice.account });
    assert.equal(await f.balanceOf(alice, 'base'), 2n * UNIT);
    await assert.rejects(f.market.write.cancelOrder([sell.id], { account: alice.account }), /AlreadyCancelled/);

    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.balanceOf(alice, 'base'), 2n * UNIT);
    assert.equal(await f.balanceOf(bob, 'quote'), 2n * UNIT * TOP);
  });

  void it('keeps order size, limit and fill private to the trader and their auditor', async function () {
    const f = await deployFathom();
    const [owner, alice, bob, auditor, stranger] = f.wallets;
    await f.vault.write.grantAuditor([auditor.account.address], { account: alice.account });
    await f.deposit(alice, 'quote', 3n * UNIT * TOP);
    await f.deposit(bob, 'base', 3n * UNIT);
    const buy = await f.place(alice, true, 3n * UNIT, 200);
    await f.place(bob, false, 3n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);

    const [size, limit, locked, fill] = await f.market.read.orderHandles([buy.id]);
    assert.equal(await f.decrypt64(fill, f.market.address, alice), 3n * UNIT);
    assert.equal(await f.decrypt64(fill, f.market.address, auditor), 3n * UNIT);
    for (const w of [owner, bob, stranger]) {
      await assert.rejects(f.decrypt64(fill, f.market.address, w));
      await assert.rejects(f.decrypt64(size, f.market.address, w));
      await assert.rejects(f.decrypt64(locked, f.market.address, w));
      await assert.rejects(f.decrypt8(limit, f.market.address, w));
    }
    // The auditor reads the trader's balance but not the order's limit.
    assert.equal(await f.balanceOf(alice, 'base'), 3n * UNIT);
    const bal = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    assert.equal(await f.decrypt64(bal, f.vault.address, auditor), 3n * UNIT);
    await assert.rejects(f.decrypt8(limit, f.market.address, auditor));
  });
});
