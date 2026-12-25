// Random batches on the meme market against the plain-number reference matcher, with its own size limits and
// ladder. Prices run from a 20x fall to a 100x rise. MEME_REF_BATCHES and REF_SEED change the run.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { bnbFor, deployMeme } from '../helpers/meme.ts';
import { MEME_RULES, UINT64_MAX, matchBatch, maxPrice, memeLadderAt, type RefOrder } from '../reference/matcher.ts';
import { DEFAULT_SEED, rng, shuffle } from '../reference/plan.ts';

const BATCHES = Number(process.env.MEME_REF_BATCHES ?? '10');
const SEED = Number(process.env.REF_SEED ?? String(DEFAULT_SEED));
const TRADERS = 8; // the first is the token's creator
const LOW = 227;
const HIGH = 453_300;

void describe(`Meme market against the reference: ${BATCHES} random batches (seed ${SEED})`, function () {
  void it('every encrypted fill and balance equals the plain-number reference', async function () {
    const f = await deployMeme();
    const traders = f.wallets.slice(1, 1 + TRADERS);
    const rand = rng(SEED);
    const int = (n: number) => Math.floor(rand() * n);
    const balances = new Map<string, bigint>();
    for (const t of traders) {
      const base = BigInt(int(6)) * 50_000n;
      const quote = BigInt(int(6)) * 5_000_000_000n;
      if (base > 0n) await f.deposit(t, 'base', base);
      if (quote > 0n) await f.deposit(t, 'quote', quote);
      balances.set(`${t.account.address}:base`, base);
      balances.set(`${t.account.address}:quote`, quote);
    }

    let matched = 0;
    let fills = 0;
    let nonZero = 0;
    let publicFills = 0;
    for (let n = 0; n < BATCHES; n++) {
      // A price anywhere between the two extremes, evenly on a log scale.
      const dollars = BigInt(Math.round(LOW * (HIGH / LOW) ** rand()));
      await f.setBnb(bnbFor(dollars));
      await f.closeBatch();
      const ladder = memeLadderAt(await f.answer());
      assert.ok(ladder);
      const sides = shuffle([...Array<boolean>(int(7)).fill(true), ...Array<boolean>(int(7)).fill(false)], rand);
      const queue = { buy: shuffle(traders, rand), sell: shuffle(traders, rand) };
      const planned = sides.map((isBuy) => {
        const wallet = (isBuy ? queue.buy : queue.sell).pop();
        if (!wallet) throw new Error('more orders than traders');
        const r = rand();
        const size = r < 0.1 ? MEME_RULES.minSize - 1n : r < 0.15 ? UINT64_MAX : BigInt(10 + int(40_000));
        const order: RefOrder = {
          trader: wallet.account.address,
          isBuy,
          size,
          // Buys lean high and sells low, so that most batches cross.
          tick: rand() > 0.95 ? 255 : isBuy ? Math.max(int(41), int(41)) : Math.min(int(41), int(41)),
          cancelled: rand() < 0.1,
        };
        return { wallet, order };
      });
      const batch = await f.market.read.currentBatch();
      const ids: bigint[] = [];
      for (const { wallet, order } of planned)
        ids.push((await f.place(wallet, order.isBuy, order.size, order.tick)).id);
      for (const [i, { wallet, order }] of planned.entries())
        if (order.cancelled) await f.market.write.cancelOrder([ids[i]], { account: wallet.account });
      for (const id of ids) assert.equal((await f.market.read.orderInfo([id]))[1], batch, `order ${id} left its batch`);
      if (ids.length > 0) assert.equal((await f.market.read.batchLadder([batch]))[0], ladder.basePrice);

      // The settlement price falls anywhere inside the ladder.
      const span = maxPrice(ladder) - ladder.basePrice - 2n;
      const settleAt = ladder.basePrice + 1n + BigInt(Math.floor(rand() * Number(span)));
      await f.setBnb(bnbFor(settleAt));
      await f.closeBatch();
      const orders = planned.map((p) => p.order);
      const expected = matchBatch(ladder, orders, await f.answer(), balances, MEME_RULES);
      await f.market.write.settle([batch]);

      for (const [i, { wallet, order }] of planned.entries()) {
        if (order.cancelled) continue;
        const got = await f.fillOf(ids[i], wallet);
        assert.equal(got, expected[i].fill, `batch ${n} order ${i}: fill ${got} != ${expected[i].fill}`);
        fills++;
        if (got > 0n) nonZero++;
        if (wallet === f.creator) {
          const open = await f.decryptPublic(await f.fillHandle(ids[i]));
          assert.equal(open.clearValues[0].value, got);
          publicFills++;
        } else if (got > 0n) await assert.rejects(f.decryptPublic(await f.fillHandle(ids[i])));
      }
      for (const t of traders)
        for (const asset of ['base', 'quote'] as const)
          assert.equal(
            await f.balanceOf(t, asset),
            balances.get(`${t.account.address}:${asset}`),
            `batch ${n}: ${asset} balance of ${t.account.address}`,
          );
      matched++;
    }
    assert.ok(nonZero * 5 > fills, `only ${nonZero} of ${fills} fills are above zero`);
    console.log(
      `meme reference: ${matched}/${BATCHES} random batches equal (${fills} fills, ${nonZero} above zero, ${publicFills} by the creator and public, seed ${SEED})`,
    );
  });
});
