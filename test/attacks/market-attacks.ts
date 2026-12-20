import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FEED_PRICE, MAX_PRICE_AGE, PARAMS, PRICE_TICK, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';

const TOP = maxPrice(PARAMS);
const UNIT = 1_000_000n;

void describe('Attacks on FathomVault + FathomMarket', function () {
  void it('an order larger than the balance is capped, not reverted, so the attempt reveals nothing', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 2n * UNIT);
    await f.deposit(bob, 'quote', 9n * UNIT * TOP);
    const sell = await f.place(alice, false, 1_000n * UNIT, 0);
    await f.place(bob, true, 9n * UNIT, 255);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(sell.id, alice), 2n * UNIT);
    assert.equal(await f.balanceOf(alice, 'quote'), 2n * UNIT * FEED_PRICE);
    assert.equal(await f.balanceOf(bob, 'base'), 2n * UNIT);
  });

  void it('a size chosen to overflow the buy lock cannot buy more than the funds cover', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 1n * UNIT * TOP);
    await f.deposit(bob, 'base', 50n * UNIT);
    // 2^64 / TOP + 1 makes size * TOP wrap around to a small number.
    const wrapSize = 2n ** 64n / TOP + 1n;
    const buy = await f.place(alice, true, wrapSize, 255);
    await f.place(bob, false, 50n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);
    const filled = await f.fillOf(buy.id, alice);
    assert.ok(filled * FEED_PRICE <= 1n * UNIT * TOP, `filled ${filled} costs more than the deposit`);
    const quoteLeft = await f.balanceOf(alice, 'quote');
    assert.equal(quoteLeft + filled * FEED_PRICE, 1n * UNIT * TOP);
  });

  void it('dust orders below the minimum size fill zero and get their funds back', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', PARAMS.minSize - 1n);
    await f.deposit(bob, 'quote', UNIT * TOP);
    const dust = await f.place(alice, false, PARAMS.minSize - 1n, 0);
    await f.place(bob, true, UNIT, 255);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(dust.id, alice), 0n);
    assert.equal(await f.balanceOf(alice, 'base'), PARAMS.minSize - 1n);
  });

  void it('an empty vault balance places a zero order instead of reverting', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const buy = await f.place(alice, true, 5n * UNIT, 255);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(buy.id, alice), 0n);
  });

  void it('a batch cannot be settled while open, or twice', async function () {
    const f = await deployFathom();
    const batch = await f.market.read.currentBatch();
    await assert.rejects(f.market.write.settle([batch]), /BatchStillOpen/);
    await f.closeBatch();
    await f.market.write.settle([batch]);
    await assert.rejects(f.market.write.settle([batch]), /BatchAlreadySettled/);
  });

  void it('an order cannot be cancelled after its batch closes (no waiting for the price)', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.deposit(alice, 'base', UNIT);
    const sell = await f.place(alice, false, UNIT, 0);
    await f.closeBatch();
    await assert.rejects(f.market.write.cancelOrder([sell.id], { account: alice.account }), /BatchClosed/);
  });

  void it('a side is capped per batch so settlement stays inside the HCU limit', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const cap = Number(await f.market.read.MAX_ORDERS_PER_SIDE());
    for (let i = 0; i < cap; i++) await f.place(alice, true, UNIT, 255);
    await assert.rejects(f.place(alice, true, UNIT, 255), /SideFull/);
    await f.place(alice, false, UNIT, 0); // the other side still has room
  });

  void it('only a registered market can move vault funds', async function () {
    const f = await deployFathom();
    const [, alice, mallory] = f.wallets;
    await f.deposit(alice, 'quote', 10n * UNIT);
    const handle = await f.vault.read.balanceOf([alice.account.address, f.tokens.quote.wrapper.address]);
    const token = f.tokens.quote.wrapper.address;
    const as = { account: mallory.account };
    await assert.rejects(f.vault.write.reserve([alice.account.address, token, handle], as), /NotMarket/);
    await assert.rejects(f.vault.write.credit([mallory.account.address, token, handle], as), /NotMarket/);
    assert.equal(await f.balanceOf(alice, 'quote'), 10n * UNIT);
  });

  void it('a fake token cannot credit itself a deposit', async function () {
    const f = await deployFathom();
    const [, , mallory] = f.wallets;
    const fake = '0x0000000000000000000000000000000000000000000000000000000000000001';
    await assert.rejects(
      f.vault.write.onConfidentialTransferReceived([mallory.account.address, mallory.account.address, fake, '0x'], {
        account: mallory.account,
      }),
      /UnsupportedToken/,
    );
  });

  void it('withdrawing more than the balance only withdraws the balance', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.deposit(alice, 'base', 3n * UNIT);
    await f.withdraw(alice, 'base', 1_000n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
    const h = await f.tokens.base.wrapper.read.confidentialBalanceOf([alice.account.address]);
    assert.equal(await f.decrypt64(h, f.tokens.base.wrapper.address, alice), 3n * UNIT);
  });

  void it('settlement refuses a stale or out-of-ladder price', async function () {
    const f = await deployFathom();
    const batch = await f.closeBatch();
    const now = (await f.publicClient.getBlock()).timestamp;
    await f.feed.write.setUpdatedAt([now - MAX_PRICE_AGE - 1n]);
    await assert.rejects(f.market.write.settle([batch]), /StalePrice/);
    await f.feed.write.set([(TOP + 1n) * 10n ** 8n]);
    await assert.rejects(f.market.write.settle([batch]), /PriceOutsideLadder/);
    await f.feed.write.set([FEED_PRICE * 10n ** 8n]);
    await f.market.write.settle([batch]);
  });

  void it('only the owner can add tokens or markets, and the owner cannot read balances', async function () {
    const f = await deployFathom();
    const [owner, alice, mallory] = f.wallets;
    await assert.rejects(
      f.vault.write.setMarket([mallory.account.address, true], { account: mallory.account }),
      /OwnableUnauthorizedAccount/,
    );
    await assert.rejects(
      f.vault.write.addToken([mallory.account.address], { account: mallory.account }),
      /OwnableUnauthorizedAccount/,
    );
    await f.deposit(alice, 'base', UNIT);
    const h = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    await assert.rejects(f.decrypt64(h, f.vault.address, owner));
  });

  void it('a revoked auditor does not see balances that change after the revoke', async function () {
    const f = await deployFathom();
    const [, alice, auditor] = f.wallets;
    await f.vault.write.grantAuditor([auditor.account.address], { account: alice.account });
    await f.deposit(alice, 'base', UNIT);
    const before = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    assert.equal(await f.decrypt64(before, f.vault.address, auditor), UNIT);
    await f.vault.write.revokeAuditor([auditor.account.address], { account: alice.account });
    await f.deposit(alice, 'base', UNIT);
    const after = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    await assert.rejects(f.decrypt64(after, f.vault.address, auditor));
  });

  void it('orders that miss the price on one side leave the other side unfilled', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', UNIT * TOP);
    await f.deposit(bob, 'base', UNIT);
    const buy = await f.place(alice, true, UNIT, PRICE_TICK - 1); // bids below the price
    const sell = await f.place(bob, false, UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(buy.id, alice), 0n);
    assert.equal(await f.fillOf(sell.id, bob), 0n);
    assert.equal(await f.balanceOf(alice, 'quote'), UNIT * TOP);
    assert.equal(await f.balanceOf(bob, 'base'), UNIT);
  });
});
