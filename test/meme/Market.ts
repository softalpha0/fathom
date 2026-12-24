import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getAddress, zeroAddress } from 'viem';

import { MID, RATE, USD, WBNB, bnbFor, deployMeme } from '../helpers/meme.ts';
import { MEME_PRICE_CAP, MEME_RULES, UINT64_MAX, maxPrice, memeLadderAt } from '../reference/matcher.ts';

const MAX_SIZE = MEME_RULES.maxSize;

void describe('FathomMemeMarket: the OpenFour link', function () {
  void it('reads the creator from OpenFour, and refuses a token, a pool or a feed that does not match', async function () {
    const f = await deployMeme();
    const { viem, meme, core, openFourVault, factory, pair, feed, bnbFeed, tokens, vault, creator } = f;
    const { wrapper } = tokens.base;
    const deploy = (args: { wrapper?: `0x${string}`; feed?: `0x${string}`; core?: `0x${string}` } = {}) =>
      viem.deployContract('FathomMemeMarket', [
        vault.address,
        args.wrapper ?? wrapper.address,
        tokens.quote.wrapper.address,
        args.feed ?? feed.address,
        args.core ?? core.address,
      ]);
    assert.equal(await f.market.read.creator(), getAddress(creator.account.address));
    assert.equal(await f.market.read.memecoin(), getAddress(meme.address));
    await deploy();

    // Not an OpenFour token: a core that has never heard of it.
    const emptyCore = await viem.deployContract('MockOpenFourCore');
    await assert.rejects(deploy({ core: emptyCore.address }), /NotOpenFourToken/);
    // A core record without a creator is refused too: nobody's fills would be public.
    await emptyCore.write.create([meme.address, zeroAddress, openFourVault.address]);
    await assert.rejects(deploy({ core: emptyCore.address }), /NotOpenFourToken/);

    // Not graduated: every phase but Migrated (3).
    for (const phase of [0, 1, 2, 4, 5]) {
      await openFourVault.write.setPhase([phase]);
      await assert.rejects(deploy(), /NotGraduated/, `phase ${phase}`);
    }
    await openFourVault.write.setPhase([3]);

    // The wrong pool, 1: OpenFour does not list the pair.
    await meme.write.setMigratedPool([pair.address, false]);
    await assert.rejects(deploy(), /WrongPool/);
    await meme.write.setMigratedPool([pair.address, true]);
    // The wrong pool, 2: OpenFour lists it, but it is not PancakeSwap's V2 pair for the token and WBNB.
    const fake = await viem.deployContract('MockPancakePair', [meme.address, WBNB]);
    await fake.write.trade([1_000n, 1_000n]);
    await meme.write.setMigratedPool([fake.address, true]);
    const fakeFeed = await viem.deployContract('MemePriceFeed', [wrapper.address, fake.address, bnbFeed.address]);
    await assert.rejects(deploy({ feed: fakeFeed.address }), /WrongPool/);
    await factory.write.setPair([meme.address, WBNB, zeroAddress]);
    await assert.rejects(deploy(), /WrongPool/);
    await factory.write.setPair([meme.address, WBNB, pair.address]);

    // A feed priced for another wrapper of the same token, with another rate.
    const other = await viem.deployContract('MemeWrapper', [meme.address, RATE * 2n, 'Other', 'OTHER']);
    await assert.rejects(deploy({ wrapper: other.address }), /WrongFeed/);
    await deploy();
  });
});

void describe("FathomMemeMarket: the creator's fills are public, everyone else's are not", function () {
  void it('anyone can decrypt a creator fill after settlement; no other fill, and no size, limit or lock at all', async function () {
    const f = await deployMeme();
    const { creator } = f;
    const [, , holder, buyer, stranger] = f.wallets;
    await f.deposit(creator, 'base', 3_000n);
    await f.deposit(holder, 'base', 2_000n);
    await f.deposit(buyer, 'quote', 100n * USD);
    const creatorSell = await f.place(creator, false, 3_000n, 0);
    const holderSell = await f.place(holder, false, 2_000n, 0);
    const buy = await f.place(buyer, true, 4_000n, 40);

    const secrets = async () => {
      for (const { id } of [creatorSell, holderSell, buy]) {
        const [size, limit, locked] = await f.market.read.orderHandles([id]);
        for (const h of [size, limit, locked]) await assert.rejects(f.decryptPublic(h), `order ${id}`);
      }
    };
    await secrets(); // before settlement
    const batch = await f.closeBatch();
    await f.market.write.settle([batch]);
    const events = await f.market.getEvents.CreatorFillPublic();
    await secrets(); // and after it

    // The creator's fill: 3,000 units, read with no wallet.
    const opened = await f.decryptPublic(await f.fillHandle(creatorSell.id));
    assert.equal(opened.clearValues[0].value, 3_000n);
    assert.equal(events.length, 1, 'one event, for the creator only');
    assert.equal(events[0].args.orderId, creatorSell.id);
    assert.equal(events[0].args.fill, await f.fillHandle(creatorSell.id));

    // The other fills stay with their traders.
    for (const [o, owner, want] of [
      [holderSell, holder, 1_000n],
      [buy, buyer, 4_000n],
    ] as const) {
      const handle = await f.fillHandle(o.id);
      await assert.rejects(f.decryptPublic(handle));
      await assert.rejects(f.decrypt64(handle, f.market.address, stranger));
      await assert.rejects(f.decrypt64(handle, f.market.address, creator));
      assert.equal(await f.fillOf(o.id, owner), want);
    }
    // Vault balances stay encrypted for everyone, the creator included.
    for (const w of [creator, holder, buyer])
      for (const a of ['base', 'quote'] as const)
        await assert.rejects(
          f.decryptPublic(await f.vault.read.balanceOf([w.account.address, f.tokens[a].wrapper.address])),
        );
    // The creator still reads its own size; nobody else does.
    const [size] = await f.market.read.orderHandles([creatorSell.id]);
    assert.equal(await f.decrypt64(size, f.market.address, creator), 3_000n);
    await assert.rejects(f.decrypt64(size, f.market.address, stranger));
  });

  void it('a creator buy, a zero fill and a one-sided batch are public too; a cancelled creator order has no fill', async function () {
    const f = await deployMeme();
    const { creator } = f;
    const [, , holder] = f.wallets;
    const open = async (id: bigint) => (await f.decryptPublic(await f.fillHandle(id))).clearValues[0].value;
    await f.deposit(creator, 'quote', 100n * USD);
    await f.deposit(holder, 'base', 5_000n);
    const buy = await f.place(creator, true, 700n, 40);
    await f.place(holder, false, 5_000n, 0);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await open(buy.id), 700n);

    const missed = await f.place(creator, true, 700n, 0); // the limit is under the price
    await f.place(holder, false, 100n, 0);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await open(missed.id), 0n);

    const alone = await f.place(creator, true, 700n, 40);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await open(alone.id), 0n);

    const cancelled = await f.place(creator, true, 700n, 40);
    await f.market.write.cancelOrder([cancelled.id], { account: creator.account });
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(BigInt(await f.fillHandle(cancelled.id)), 0n);
  });

  void it('the limit of the rule: a creator who trades from another wallet has a private fill', async function () {
    const f = await deployMeme();
    const { creator } = f;
    const [, , second, buyer] = f.wallets;
    // The transfer is public: an ordinary ERC-20 Transfer event links the two wallets.
    const { erc20 } = f.tokens.base;
    await erc20.write.mint([creator.account.address, 1_000n * RATE]);
    await erc20.write.transfer([second.account.address, 1_000n * RATE], { account: creator.account });
    const [transfer] = await erc20.getEvents.Transfer();
    assert.equal(transfer.args.from, getAddress(creator.account.address));
    assert.equal(transfer.args.to, getAddress(second.account.address));

    await f.deposit(second, 'base', 1_000n);
    await f.deposit(buyer, 'quote', 100n * USD);
    const sell = await f.place(second, false, 1_000n, 0);
    await f.place(buyer, true, 1_000n, 40);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(sell.id, second), 1_000n);
    await assert.rejects(f.decryptPublic(await f.fillHandle(sell.id)));
    // The address and the side of the order are public.
    const [trader, , isBuy] = await f.market.read.orderInfo([sell.id]);
    assert.deepEqual([trader, isBuy], [getAddress(second.account.address), false]);
  });
});

void describe('FathomMemeMarket: ladder, price and size limits', function () {
  void it("stores each batch's tick with its opening price: a later price move does not change the ladder", async function () {
    const f = await deployMeme();
    const [, , alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 100n * USD);
    await f.deposit(bob, 'base', 2_000n);
    const opening = await f.answer();
    const ladder = memeLadderAt(opening);
    assert.ok(ladder);
    assert.equal(ladder.tickSize, 45n); // 1% of $4,533
    const buy = await f.place(alice, true, 1_000n, 40);
    const batch = await f.market.read.currentBatch();
    const stored = [ladder.basePrice, ladder.tickSize, 41];
    assert.deepEqual(await f.market.read.batchLadder([batch]), stored);

    // The price rises 10% inside the batch. A new ladder would now have a tick of 50.
    await f.setBnb(bnbFor(4_986n));
    assert.equal(memeLadderAt(await f.answer())?.tickSize, 50n);
    assert.deepEqual(await f.market.read.batchLadder([batch]), stored);
    const sell = await f.place(bob, false, 1_000n, 0);
    assert.deepEqual(await f.market.read.batchLadder([batch]), stored);
    await f.closeBatch();
    assert.deepEqual(await f.market.read.batchLadder([batch]), stored);
    await f.market.write.settle([batch]);
    const [, price] = await f.market.read.batchInfo([batch]);
    assert.equal((price - ladder.basePrice) % 45n, 0n, 'the settlement price is on the old ladder');
    assert.equal(price, ladder.basePrice + 30n * 45n);
    assert.equal(await f.fillOf(buy.id, alice), 1_000n);
    assert.equal(await f.fillOf(sell.id, bob), 1_000n);

    // The next batch gets the new tick. A past batch with no orders has none.
    assert.equal((await f.market.read.batchLadder([await f.market.read.currentBatch()]))[1], 50n);
    const empty = await f.closeBatch();
    assert.deepEqual(await f.market.read.batchLadder([empty]), [0n, 0n, 41]);
  });

  void it('if nobody calls update(), new orders and settlement stop, funds can be cancelled out, and it recovers', async function () {
    const f = await deployMeme();
    const [, , alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 100n * USD);
    await f.deposit(bob, 'base', 1_000n);
    await f.place(alice, true, 1_000n, 40);
    const batch = await f.market.read.currentBatch();
    // An hour and more with no update() and no trade in the pool. The BNB price stays fresh.
    const later = (await f.feed.read.lastObservationAt()) + 61n * 60n;
    await f.testClient.setNextBlockTimestamp({ timestamp: later });
    await f.testClient.mine({ blocks: 1 });
    await f.setBnb(bnbFor(4_533n));
    await assert.rejects(f.market.read.referenceTick([batch]), /NotEnoughHistory/);
    await assert.rejects(f.market.write.settle([batch]), /NotEnoughHistory/);
    const { encryptedValues, inputProof } = await f.fhevm.client.encryptValues({
      values: [
        { type: 'euint64', value: 1_000n },
        { type: 'euint8', value: 0n },
      ],
      contractAddress: f.market.address,
      userAddress: bob.account.address,
    });
    const order = [false, encryptedValues[0], encryptedValues[1], inputProof] as const;
    await assert.rejects(f.market.write.placeOrder([...order], { account: bob.account }), /NotEnoughHistory/);
    // One update() after the gap is not enough.
    await f.feed.write.update();
    await assert.rejects(f.market.write.placeOrder([...order], { account: bob.account }), /NotEnoughHistory/);
    await f.market.write.cancelOrder([0n], { account: alice.account });
    assert.equal(await f.balanceOf(alice, 'quote'), 100n * USD);
    await f.pass(31n);
    await f.place(bob, false, 1_000n, 0);
  });

  void it("needs a fresh price for every order, not only for a batch's first", async function () {
    const f = await deployMeme();
    const [, , alice, bob] = f.wallets;
    await f.place(alice, true, 1_000n, 40);
    await f.bnbFeed.write.setUpdatedAt([(await f.now()) - 7_210n]);
    await assert.rejects(f.place(bob, false, 1_000n, 0), /StaleBnbPrice/);
  });

  void it('no size x price can overflow: the largest order fills at the highest ladder there is', async function () {
    assert.ok(MAX_SIZE * MEME_PRICE_CAP <= UINT64_MAX);
    assert.ok((MAX_SIZE + 1n) * MEME_PRICE_CAP > UINT64_MAX, 'MAX_SIZE is the largest safe size');
    const f = await deployMeme();
    assert.equal(await f.market.read.MAX_SIZE(), MAX_SIZE);
    assert.equal(await f.market.read.PRICE_CAP(), MEME_PRICE_CAP);
    assert.equal(await f.market.read.MIN_SIZE(), MEME_RULES.minSize);
    assert.equal(await f.market.read.NUM_TICKS(), 41);
    const [, , alice, bob] = f.wallets;
    await f.setBnb(bnbFor(833_000n));
    const ladder = memeLadderAt(await f.answer());
    assert.ok(ladder);
    const top = maxPrice(ladder);
    assert.ok(top > 999_000n && top <= MEME_PRICE_CAP, `top tick ${top}`);
    await f.deposit(alice, 'quote', MAX_SIZE * top);
    await f.deposit(bob, 'base', MAX_SIZE);
    const buy = await f.place(alice, true, UINT64_MAX, 40); // clamped to MAX_SIZE
    const sell = await f.place(bob, false, MAX_SIZE, 0);
    const batch = await f.closeBatch();
    await f.market.write.settle([batch]);
    const [, price] = await f.market.read.batchInfo([batch]);
    assert.equal(await f.fillOf(buy.id, alice), MAX_SIZE);
    assert.equal(await f.fillOf(sell.id, bob), MAX_SIZE);
    assert.equal(await f.balanceOf(alice, 'quote'), MAX_SIZE * (top - price));
    assert.equal(await f.balanceOf(bob, 'quote'), MAX_SIZE * price);
  });

  void it('opens a ladder from $21 to $833,000 per 1,000,000 units, and refuses beyond', async function () {
    const f = await deployMeme();
    const current = async () => f.market.read.batchLadder([await f.market.read.currentBatch()]);
    for (const dollars of [21n, 50n, 149n, 151n, 227n, 4_533n, 453_300n, 833_000n]) {
      await f.setBnb(bnbFor(dollars) + 1n);
      const l = memeLadderAt(await f.answer());
      assert.ok(l, `$${dollars}`);
      assert.deepEqual(await current(), [l.basePrice, l.tickSize, 41], `$${dollars}`);
      assert.ok(l.tickSize >= 1n && l.basePrice >= 1n && maxPrice(l) <= MEME_PRICE_CAP);
      assert.equal(l.basePrice + BigInt(MID) * l.tickSize, ((dollars + l.tickSize / 2n) / l.tickSize) * l.tickSize);
    }
    for (const dollars of [20n, 834_500n]) {
      await f.setBnb(bnbFor(dollars) + 1n);
      assert.equal(memeLadderAt(await f.answer()), null);
      await assert.rejects(current(), /PriceOutsideLadder/, `$${dollars}`);
    }
  });

  void it('an order under 10 units counts as 0 and gets its funds back', async function () {
    const f = await deployMeme();
    const [, , alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 9n);
    await f.deposit(bob, 'quote', USD);
    const dust = await f.place(alice, false, 9n, 0);
    await f.place(bob, true, 10n, 40);
    const [size] = await f.market.read.orderHandles([dust.id]);
    assert.equal(await f.decrypt64(size, f.market.address, alice), 0n);
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.fillOf(dust.id, alice), 0n);
    assert.equal(await f.balanceOf(alice, 'base'), 9n);
  });
});
