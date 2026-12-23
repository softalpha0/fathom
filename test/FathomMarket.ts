import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_DEPOSIT, DEFAULT_DEPOSIT_ASSET, DEFAULT_ORDER, midTick } from '../web/lib/defaults.ts';
import { FEED_ANSWER, FEED_PRICE, LADDER, MAX_PRICE_AGE, PRICE_TICK, deployFathom } from './helpers/fathom.ts';
import { MAX_SIZE, MIN_SIZE, PRICE_CAP, ladderAt, maxPrice } from './reference/matcher.ts';

const TOP = maxPrice(LADDER);
const UNIT = 1_000_000n; // 6 decimals

void describe('FathomMarket (mode A)', function () {
  void it('stores the ladder shape and the caps as named values', async function () {
    const f = await deployFathom();
    assert.equal(await f.market.read.tickSize(), LADDER.tickSize);
    assert.equal(await f.market.read.numTicks(), LADDER.numTicks);
    assert.equal(await f.market.read.PRICE_CAP(), PRICE_CAP);
    assert.equal(await f.market.read.MAX_SIZE(), MAX_SIZE);
    assert.ok(MAX_SIZE * PRICE_CAP <= 2n ** 64n - 1n, 'no size * price product can wrap');
    assert.equal(await f.market.read.MAX_ORDERS_PER_SIDE(), 6n);
    assert.equal(await f.market.read.MIN_SIZE(), MIN_SIZE);
    assert.equal(await f.market.read.BATCH_SECONDS(), 300n);
  });

  void it('rounds the feed to the nearest tick of the batch ladder', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.place(alice, false, 0n, 0); // the first order fixes the batch's ladder at $428..$446
    const batch = await f.market.read.currentBatch();
    for (const [answer, tick] of [
      [FEED_ANSWER, 5], // $438.00
      [438_99_000_000n, 5], // $438.99 rounds down
      [439_00_000_000n, 6], // $439.00 is half a step: rounds up
      [428_00_000_000n, 0],
      [446_00_000_000n, 9],
    ] as const) {
      await f.feed.write.set([answer]);
      const [t, p] = await f.market.read.referenceTick([batch]);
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

  void it('a new user who accepts every default on the Trade page gets the whole order they see', async function () {
    const f = await deployFathom();
    const [, user, seller] = f.wallets;
    const units = (n: string) => BigInt(Math.round(Number(n) * Number(UNIT)));
    const size = units(DEFAULT_ORDER.size);
    await f.deposit(user, DEFAULT_DEPOSIT_ASSET, units(DEFAULT_DEPOSIT[DEFAULT_DEPOSIT_ASSET]));
    const order = await f.place(user, DEFAULT_ORDER.isBuy, size, midTick(LADDER.numTicks));
    const [handle] = await f.market.read.orderHandles([order.id]);
    assert.equal(await f.decrypt64(handle, f.market.address, user), size, 'the order did not shrink');

    const across = DEFAULT_ORDER.isBuy ? 'base' : 'quote';
    await f.deposit(seller, across, across === 'base' ? size : size * TOP);
    await f.place(seller, !DEFAULT_ORDER.isBuy, size, DEFAULT_ORDER.isBuy ? 0 : 255);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(order.id, user), size);
  });

  void it('an order at MAX_SIZE fills without overflow, and a larger one is clamped to it', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    const max = MAX_SIZE;
    assert.ok(max * PRICE_CAP <= 2n ** 64n - 1n);
    assert.ok(
      (max + 1n) * PRICE_CAP > 2n ** 64n - 1n,
      'MAX_SIZE is the largest size that cannot overflow at PRICE_CAP',
    );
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
    const [, alice] = f.wallets;
    await f.place(alice, false, 0n, 0);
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
    const traders = f.wallets.slice(1, 8);
    for (let i = 0; i < 6; i++) await f.place(traders[i], true, UNIT, 255);
    await assert.rejects(f.place(traders[6], true, UNIT, 255), /SideFull/);
    await f.place(traders[6], false, UNIT, 0);
  });

  void it('each batch centres its own ladder on the feed when its first order arrives', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    const first = await f.closeBatch();
    // Before any order, batchLadder shows the ladder the next order would fix.
    assert.deepEqual(await f.market.read.batchLadder([first + 1n]), [428n, 2n, 10]);
    await f.place(alice, false, 0n, 0);
    const opened = await f.market.read.currentBatch();
    await f.feed.write.set([455_20_000_000n]); // the price moves, but this batch's ladder stays put
    assert.deepEqual(await f.market.read.batchLadder([opened]), [428n, 2n, 10]);
    await f.place(bob, true, 0n, 9);
    assert.deepEqual(await f.market.read.batchLadder([opened]), [428n, 2n, 10]);

    // The next batch opens at $455.20: nearest tick $456 on index 5, so $446..$464.
    await f.closeBatch();
    await f.feed.write.set([455_20_000_000n]);
    await f.place(alice, false, 0n, 0);
    const next = await f.market.read.currentBatch();
    assert.deepEqual(await f.market.read.batchLadder([next]), [446n, 2n, 10]);
    assert.deepEqual(ladderAt(455_20_000_000n, 2n, 10), { basePrice: 446n, tickSize: 2n, numTicks: 10 });
    assert.deepEqual((await f.market.read.referenceTick([next])).slice(), [5, 456n]);
    // A past batch that never had an order has no ladder, and settles as empty.
    assert.deepEqual(await f.market.read.batchLadder([first]), [0n, 2n, 10]);
  });

  void it('buys lock at the top of their own batch ladder, and settle at a price far from deploy time', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    const answer = 1_203_40_000_000n; // $1,203.40: far off the $428..$446 ladder of a $438 feed
    const ladder = ladderAt(answer, 2n, 10);
    assert.ok(ladder);
    const top = maxPrice(ladder);
    await f.deposit(alice, 'quote', 2n * UNIT * top);
    await f.deposit(bob, 'base', UNIT);
    await f.closeBatch();
    await f.feed.write.set([answer]);
    const buy = await f.place(alice, true, 5n * UNIT, 9); // the balance pays for 2 units at this ladder's top
    const sell = await f.place(bob, false, UNIT, 0);
    const [, , locked] = await f.market.read.orderHandles([buy.id]);
    assert.equal(await f.decrypt64(locked, f.market.address, alice), 2n * UNIT * top);
    const batch = await f.closeBatch();
    await f.feed.write.set([answer]);
    await f.market.write.settle([batch]);
    const [, price] = await f.market.read.batchInfo([batch]);
    assert.equal(price, 1_204n);
    assert.equal(await f.fillOf(buy.id, alice), UNIT);
    assert.equal(await f.fillOf(sell.id, bob), UNIT);
    assert.equal(await f.balanceOf(alice, 'quote'), 2n * UNIT * top - UNIT * 1_204n);
  });

  void it('if the price leaves a batch ladder, settle reverts and both traders cancel to get their funds back', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', UNIT * TOP);
    await f.deposit(bob, 'base', UNIT);
    const buy = await f.place(alice, true, UNIT, 9);
    const sell = await f.place(bob, false, UNIT, 0);
    const batch = await f.closeBatch();
    await f.feed.write.set([427_00_000_000n]); // below $428
    await assert.rejects(f.market.write.settle([batch]), /PriceOutsideLadder/);
    await f.market.write.cancelOrder([buy.id], { account: alice.account });
    await f.market.write.cancelOrder([sell.id], { account: bob.account });
    assert.equal(await f.balanceOf(alice, 'quote'), UNIT * TOP);
    assert.equal(await f.balanceOf(bob, 'base'), UNIT);
  });

  void it('an order cannot open a ladder on a stale feed', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const now = (await f.publicClient.getBlock()).timestamp;
    await f.feed.write.setUpdatedAt([now - MAX_PRICE_AGE - 1n]);
    await assert.rejects(f.place(alice, false, UNIT, 0), /StalePrice/);
  });

  void it('new orders go to the next batch once the window ends', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const first = await f.place(alice, false, UNIT, 0);
    const closed = await f.closeBatch();
    const second = await f.place(alice, false, UNIT, 0); // the same side again, but in a new batch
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

    // A cancelled order still counts as the trader's order on that side for this batch.
    await assert.rejects(f.place(alice, false, UNIT, 0), /OneOrderPerSide/);
    await f.closeBatch();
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
