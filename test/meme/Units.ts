// Real token amounts through the whole path: wrap, deposit, trade, withdraw, unwrap. At the launch price, after a
// 20x fall and after a 100x rise, moved by real trades in the (mock) pool and read through the TWAP.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BNB, POOL_BNB, POOL_TOKENS, RATE, TOKEN, USD, deployMeme } from '../helpers/meme.ts';
import { MEME_RULES, memeLadderAt } from '../reference/matcher.ts';

const show = (x: bigint, d: number, digits = 6) =>
  (Number(x) / 10 ** d).toLocaleString('en-US', { maximumFractionDigits: digits });

// Pool reserves after the move, along the pool's constant product.
const CASES = [
  { name: 'at the launch price', tokens: POOL_TOKENS, bnb: POOL_BNB, price: 4_533n, tick: 45n },
  {
    name: 'after a 20x fall',
    tokens: (POOL_TOKENS * 44_721n) / 10_000n,
    bnb: (POOL_BNB * 10_000n) / 44_721n,
    price: 227n,
    tick: 2n,
  },
  { name: 'after a 100x rise', tokens: POOL_TOKENS / 10n, bnb: POOL_BNB * 10n, price: 453_335n, tick: 4_533n },
];

void describe('Meme market units', function () {
  for (const c of CASES)
    void it(`${c.name}: wrap, trade and unwrap lose nothing but the documented rounding`, async function () {
      const f = await deployMeme();
      const [, , buyer, seller] = f.wallets;
      const { erc20: meme, wrapper: base } = f.tokens.base;
      await f.pair.write.trade([c.tokens, c.bnb]);
      await f.pass(75n); // the average covers only the time after the move
      const answer = await f.answer();
      assert.equal((answer + 5n * 10n ** 7n) / 10n ** 8n, c.price);

      // The seller holds 123,456,789.5 tokens: 617 units. The rest never leaves the wallet.
      const holding = (1_234_567_895n * TOKEN) / 10n;
      const units = holding / RATE;
      const dust = holding % RATE;
      assert.equal(units, 617n);
      await f.wrap(seller, 'base', holding);
      assert.equal(await meme.read.balanceOf([seller.account.address]), dust);
      await f.depositWrapped(seller, 'base', units);
      const cash = 1_000n * USD;
      await f.deposit(buyer, 'quote', cash);

      const buy = await f.place(buyer, true, 2_000n, 21);
      const sell = await f.place(seller, false, units, 19);
      const batch = await f.closeBatch();
      await f.market.write.settle([batch]);
      const [, tickSize] = await f.market.read.batchLadder([batch]);
      assert.equal(tickSize, c.tick);
      assert.equal(tickSize, memeLadderAt(answer)?.tickSize);
      const [, price] = await f.market.read.batchInfo([batch]);
      // The batch price is the feed rounded to a tick: at most half a tick, under 0.6% of the price, away.
      const gap = price * 10n ** 8n > answer ? price * 10n ** 8n - answer : answer - price * 10n ** 8n;
      assert.ok(gap <= (tickSize * 10n ** 8n) / 2n + 100n && gap * 1000n <= answer * 6n, `price ${price}`);

      const cost = units * price;
      assert.equal(await f.fillOf(buy.id, buyer), units);
      assert.equal(await f.fillOf(sell.id, seller), units);
      assert.equal(await f.balanceOf(buyer, 'base'), units);
      assert.equal(await f.balanceOf(buyer, 'quote'), cash - cost);
      assert.equal(await f.balanceOf(seller, 'quote'), cost);
      assert.equal(await f.balanceOf(seller, 'base'), 0n);

      // The buyer takes the tokens out again: exactly the whole units come back.
      await f.withdraw(buyer, 'base', units);
      const [out, proof] = await f.encrypt64(base.address, buyer, units);
      const to = buyer.account.address;
      await base.write.unwrap([to, to, out, proof], { account: buyer.account });
      const [request] = await base.getEvents.UnwrapRequested();
      const id = request.args.unwrapRequestId;
      assert.ok(id);
      const open = await f.decryptPublic(id);
      await base.write.finalizeUnwrap([id, units, open.checkSignaturesArgs.decryptionProof]);
      const back = await meme.read.balanceOf([to]);
      assert.equal(back, units * RATE);
      assert.equal(back + dust, holding, 'no token is lost');

      const smallest = MEME_RULES.minSize * price;
      console.log(
        `meme units ${c.name}: price $${price} per 1,000,000 units ($${(Number(price) / 2e11).toExponential(4)} a token), tick $${tickSize}`,
      );
      console.log(
        `  ${show(back, 18)} tokens for $${show(cost, 6)}; ${show(dust, 18)} stayed in the wallet; smallest order ${show(MEME_RULES.minSize * RATE, 18)} tokens = $${show(smallest, 6)} (BNB at $${show(BNB, 8, 2)})`,
      );
    });
});
