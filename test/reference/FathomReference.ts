import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NUM_TICKS, TICK_SIZE, deployFathom } from '../helpers/fathom.ts';
import { ladderAt, matchBatch, maxPrice, type RefOrder } from './matcher.ts';
import { DEFAULT_SEED, PLAN_CAP, checkedFills, PLAN_TICKS, PLAN_TRADERS, planRun } from './plan.ts';

const BATCHES = Number(process.env.REF_BATCHES ?? '10');
const SEED = Number(process.env.REF_SEED ?? String(DEFAULT_SEED));
const TOP = 520n; // above the top tick of any ladder a $400..$500 feed opens

void describe(`Reference matcher: ${BATCHES} random batches (seed ${SEED})`, function () {
  void it('every encrypted fill and balance equals the plain-number reference', async function () {
    const f = await deployFathom();
    const traders = f.wallets.slice(1, 1 + PLAN_TRADERS);
    assert.equal(Number(await f.market.read.MAX_ORDERS_PER_SIDE()), PLAN_CAP, 'plan.ts cap = the contract cap');
    assert.equal(NUM_TICKS, PLAN_TICKS, 'plan.ts ticks = the ladder');
    // Every random choice comes from the seed alone (test/reference/plan.ts).
    const plan = planRun(SEED, BATCHES, TOP);
    const balances = new Map<string, bigint>();
    const credit = (t: string, asset: 'base' | 'quote', x: bigint) =>
      balances.set(`${t}:${asset}`, (balances.get(`${t}:${asset}`) ?? 0n) + x);

    for (const [i, t] of traders.entries()) {
      const { base, quote } = plan.deposits[i];
      if (base > 0n) await f.deposit(t, 'base', base);
      if (quote > 0n) await f.deposit(t, 'quote', quote);
      credit(t.account.address, 'base', base);
      credit(t.account.address, 'quote', quote);
    }

    let matched = 0;
    let fills = 0;
    for (let n = 0; n < BATCHES; n++) {
      await f.closeBatch(); // every batch starts with its full window ahead
      const batch = await f.market.read.currentBatch();
      // The batch's ladder is centred on the feed when its first order arrives: a random price in $400..$500.
      const { opening } = plan.batches[n];
      await f.feed.write.set([opening]);
      const ladder = ladderAt(opening, TICK_SIZE, NUM_TICKS);
      assert.ok(ladder);
      const planned = plan.batches[n].orders.map((o) => {
        const wallet = traders[o.trader];
        const order: RefOrder = { ...o, trader: wallet.account.address };
        return { wallet, order };
      });

      const ids: bigint[] = [];
      for (const { wallet, order } of planned)
        ids.push((await f.place(wallet, order.isBuy, order.size, order.tick)).id);
      for (let i = 0; i < planned.length; i++)
        if (planned[i].order.cancelled)
          await f.market.write.cancelOrder([ids[i]], { account: planned[i].wallet.account });
      for (const id of ids) assert.equal((await f.market.read.orderInfo([id]))[1], batch, `order ${id} left its batch`);
      if (planned.length > 0) {
        const [basePrice] = await f.market.read.batchLadder([batch]);
        assert.equal(basePrice, ladder.basePrice, `batch ${n}: ladder`);
      }

      await f.closeBatch();
      // A random feed price inside the batch's ladder, in feed units (8 decimals), to exercise the rounding.
      const low = ladder.basePrice * 10n ** 8n;
      const high = maxPrice(ladder) * 10n ** 8n;
      const answer = low + BigInt(Math.floor(plan.batches[n].settleDraw * Number((high - low) / 1000n))) * 1000n;
      await f.feed.write.set([answer]);
      const expected = matchBatch(
        ladder,
        planned.map((p) => p.order),
        answer,
        balances,
      );
      await f.market.write.settle([batch]);

      for (let i = 0; i < planned.length; i++) {
        if (planned[i].order.cancelled) continue;
        const got = await f.fillOf(ids[i], planned[i].wallet);
        assert.equal(got, expected[i].fill, `batch ${n} order ${i}: fill ${got} != reference ${expected[i].fill}`);
        fills++;
      }
      for (const t of traders)
        for (const asset of ['base', 'quote'] as const) {
          const want = balances.get(`${t.account.address}:${asset}`) ?? 0n;
          assert.equal(await f.balanceOf(t, asset), want, `batch ${n}: ${asset} balance of ${t.account.address}`);
        }
      matched++;
    }
    assert.equal(fills, checkedFills(plan), 'fills compared = orders planned and not cancelled');
    console.log(`${matched} of ${BATCHES} batches matched the reference (${fills} fills, seed ${SEED})`);
  });
});
