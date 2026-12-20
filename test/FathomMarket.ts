import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FEED_ANSWER, FEED_PRICE, LADDER, MAX_PRICE_AGE, PRICE_TICK, deployFathom } from './helpers/fathom.ts';
import { MIN_SIZE, maxPrice, maxSize } from './reference/matcher.ts';

const TOP = maxPrice(LADDER);
const UNIT = 1_000_000n; // 6 decimals

void describe('FathomMarket (mode A)', function () {
  void it('stores the ladder and the caps as named values', async function () {
    const f = await deployFathom();
    assert.equal(await f.market.read.basePrice(), LADDER.basePrice);
    assert.equal(await f.market.read.tickSize(), LADDER.tickSize);
    assert.equal(await f.market.read.numTicks(), LADDER.numTicks);
    assert.equal(await f.market.read.maxPrice(), TOP);
    assert.equal(await f.market.read.maxSize(), maxSize(LADDER));
    assert.equal(await f.market.read.MAX_ORDERS_PER_SIDE(), 6n);
    assert.equal(await f.market.read.MIN_SIZE(), MIN_SIZE);
    assert.equal(await f.market.read.BATCH_SECONDS(), 300n);
  });

  void it('rounds the feed to the nearest tick', async function () {
    const f = await deployFathom();
    for (const [answer, tick] of [
      [FEED_ANSWER, 5], // $438.00
      [438_99_000_000n, 5], // $438.99 rounds down
      [439_00_000_000n, 6], // $439.00 is half a step: rounds up
      [428_00_000_000n, 0],
      [446_00_000_000n, 9],
    ] as const) {
      await f.feed.write.set([answer]);
      const [t, p] = await f.market.read.referenceTick();
      assert.equal(t, tick, `answer ${answer}`);
      assert.equal(p, LADDER.basePrice + BigInt(tick) * LADDER.tickSize);
    }
  });

  void it('matches 1 vs 1 at the reference price, refunds the rest, and the seller withdraws', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 10n * UNIT * TOP);
    await f.deposit(bob, 'base', 4n * UNIT);

    const buy = await f.place(alice, true, 10n * UNIT, PRICE_TICK + 2);
    const sell = await f.place(bob, false, 4n * UNIT, PRICE_TICK - 1);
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
    assert.equal(await f.tokenBalance(bob, 'quote'), 4n * UNIT * FEED_PRICE);
  });

  void it('fills in time priority and leaves out orders whose limit misses the price', async function () {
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

  void it('an order below MIN_SIZE has effective size 0 and gets its funds back', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', MIN_SIZE - 1n);
    await f.deposit(bob, 'quote', UNIT * TOP);
    const dust = await f.place(alice, false, MIN_SIZE - 1n, 0);
    await f.place(bob, true, UNIT, 255);
    const [size] = await f.market.read.orderHandles([dust.id]);
    assert.equal(await f.decrypt64(size, f.market.address, alice), 0n);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(dust.id, alice), 0n);
    assert.equal(await f.balanceOf(alice, 'base'), MIN_SIZE - 1n);
  });

  void it('an order over the balance is capped to what the balance pays for', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 2n * UNIT * TOP + 7n); // enough for 2 units at the top tick, plus dust
    const buy = await f.place(alice, true, 1_000n * UNIT, 255);
    const [size, , locked] = await f.market.read.orderHandles([buy.id]);
    assert.equal(await f.decrypt64(size, f.market.address, alice), 2n * UNIT);
    assert.equal(await f.decrypt64(locked, f.market.address, alice), 2n * UNIT * TOP + 7n);
    assert.equal(await f.balanceOf(alice, 'quote'), 0n);
    await f.deposit(bob, 'base', 9n * UNIT);
    await f.place(bob, false, 9n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(buy.id, alice), 2n * UNIT);
    assert.equal(await f.balanceOf(alice, 'quote'), 2n * UNIT * (TOP - FEED_PRICE) + 7n);
  });

  void it('an order at MAX_SIZE fills without overflow, and a larger one is clamped to it', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    const max = maxSize(LADDER);
    assert.ok(max * TOP <= 2n ** 64n - 1n);
    assert.ok((max + 1n) * TOP > 2n ** 64n - 1n, 'MAX_SIZE is the largest size that cannot overflow');
    await f.deposit(alice, 'quote', max * TOP);
    await f.deposit(bob, 'base', max);
    const buy = await f.place(alice, true, 2n ** 64n - 1n, 255); // clamped to MAX_SIZE
    const sell = await f.place(bob, false, max, 0);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(buy.id, alice), max);
    assert.equal(await f.fillOf(sell.id, bob), max);
    assert.equal(await f.balanceOf(alice, 'base'), max);
    assert.equal(await f.balanceOf(alice, 'quote'), max * (TOP - FEED_PRICE));
    assert.equal(await f.balanceOf(bob, 'quote'), max * FEED_PRICE);
  });

  void it('settlement reverts on a stale price and on a price outside the ladder', async function () {
    const f = await deployFathom();
    const batch = await f.closeBatch();
    const now = (await f.publicClient.getBlock()).timestamp;
    await f.feed.write.setUpdatedAt([now - MAX_PRICE_AGE - 1n]);
    await assert.rejects(f.market.write.settle([batch]), /StalePrice/);
    await f.feed.write.set([(TOP + 1n) * 10n ** 8n]);
    await assert.rejects(f.market.write.settle([batch]), /PriceOutsideLadder/);
    await f.feed.write.set([(LADDER.basePrice - 1n) * 10n ** 8n]);
    await assert.rejects(f.market.write.settle([batch]), /PriceOutsideLadder/);
    await f.feed.write.set([FEED_ANSWER]);
    await f.market.write.settle([batch]);
  });

  void it('rejects a 7th order on one side, and the other side still has room', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    for (let i = 0; i < 6; i++) await f.place(alice, true, UNIT, 255);
    await assert.rejects(f.place(alice, true, UNIT, 255), /SideFull/);
    await f.place(alice, false, UNIT, 0);
  });

  void it('new orders go to the next batch once the window ends', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const first = await f.place(alice, false, UNIT, 0);
    const closed = await f.closeBatch();
    const second = await f.place(alice, false, UNIT, 0);
    assert.equal((await f.market.read.orderInfo([first.id]))[1], closed);
    assert.equal((await f.market.read.orderInfo([second.id]))[1], closed + 1n);
  });

  void it('cancels before settlement and unlocks the funds; cancel after settlement reverts', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 2n * UNIT);
    const sell = await f.place(alice, false, 2n * UNIT, 0);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
    await assert.rejects(f.market.write.cancelOrder([sell.id], { account: bob.account }), /NotTrader/);
    await f.market.write.cancelOrder([sell.id], { account: alice.account });
    assert.equal(await f.balanceOf(alice, 'base'), 2n * UNIT);
    await assert.rejects(f.market.write.cancelOrder([sell.id], { account: alice.account }), /AlreadyCancelled/);

    await f.deposit(alice, 'base', UNIT);
    const kept = await f.place(alice, false, UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);
    await assert.rejects(f.market.write.cancelOrder([kept.id], { account: alice.account }), /BatchAlreadySettled/);
  });

  void it('only the trader and their auditor can decrypt order size, limit, lock and fill', async function () {
    const f = await deployFathom();
    const [owner, alice, bob, auditor, stranger] = f.wallets;
    await f.vault.write.grantAuditor([auditor.account.address], { account: alice.account });
    await f.deposit(alice, 'quote', 3n * UNIT * TOP);
    await f.deposit(bob, 'base', 3n * UNIT);
    const buy = await f.place(alice, true, 3n * UNIT, 9);
    const sell = await f.place(bob, false, 3n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);

    const [size, limit, locked, fill] = await f.market.read.orderHandles([buy.id]);
    assert.equal(await f.decrypt64(size, f.market.address, alice), 3n * UNIT);
    assert.equal(await f.decrypt8(limit, f.market.address, alice), 9);
    assert.equal(await f.decrypt64(fill, f.market.address, alice), 3n * UNIT);
    assert.equal(await f.decrypt64(fill, f.market.address, auditor), 3n * UNIT);
    assert.equal(await f.fillOf(sell.id, bob), 3n * UNIT);
    for (const w of [owner, bob, stranger]) {
      await assert.rejects(f.decrypt64(fill, f.market.address, w));
      await assert.rejects(f.decrypt64(size, f.market.address, w));
      await assert.rejects(f.decrypt64(locked, f.market.address, w));
      await assert.rejects(f.decrypt8(limit, f.market.address, w));
    }
    // The auditor sees fills, not the order's limit.
    await assert.rejects(f.decrypt8(limit, f.market.address, auditor));
  });
});
