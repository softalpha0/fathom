import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NUM_TICKS, TICK_SIZE, deployFathom } from '../helpers/fathom.ts';
import { MIN_SIZE, ladderAt, matchBatch, maxPrice, type RefOrder } from './matcher.ts';

const BATCHES = Number(process.env.REF_BATCHES ?? '10');
const SEED = Number(process.env.REF_SEED ?? '20261220');
const UNIT = 1_000_000n;

/** Small deterministic generator, so a failing batch can be replayed with REF_SEED. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

void describe(`Reference matcher: ${BATCHES} random batches (seed ${SEED})`, function () {
  void it('every encrypted fill and balance equals the plain-number reference', async function () {
    const f = await deployFathom();
    const traders = f.wallets.slice(1, 9);
    const rand = rng(SEED);
    const int = (n: number) => Math.floor(rand() * n);
    const cap = Number(await f.market.read.MAX_ORDERS_PER_SIDE());
    const top = 520n; // above the top tick of any ladder a $400..$500 feed opens
    const balances = new Map<string, bigint>();
    const credit = (t: string, asset: 'base' | 'quote', x: bigint) =>
      balances.set(`${t}:${asset}`, (balances.get(`${t}:${asset}`) ?? 0n) + x);

    // Uneven starting balances, so some orders are capped by funds and some traders have nothing.
    for (const t of traders) {
      const b = BigInt(int(20)) * UNIT;
      const q = BigInt(int(20)) * UNIT * top;
      if (b > 0n) await f.deposit(t, 'base', b);
      if (q > 0n) await f.deposit(t, 'quote', q);
      credit(t.account.address, 'base', b);
      credit(t.account.address, 'quote', q);
    }

    let matched = 0;
    let fills = 0;
    for (let n = 0; n < BATCHES; n++) {
      await f.closeBatch(); // every batch starts with its full window ahead
      const batch = await f.market.read.currentBatch();
      // The batch's ladder is centred on the feed when its first order arrives: a random price in $400..$500.
      const opening = 400n * 10n ** 8n + BigInt(int(100_000)) * 10n ** 5n;
      await f.feed.write.set([opening]);
      const ladder = ladderAt(opening, TICK_SIZE, NUM_TICKS);
      assert.ok(ladder);
      const sides = [...Array<boolean>(int(cap + 1)).fill(true), ...Array<boolean>(int(cap + 1)).fill(false)].sort(
        () => rand() - 0.5,
      );
      // One order per trader per side: each side draws from its own shuffle of the traders.
      const shuffled = () => [...traders].sort(() => rand() - 0.5);
      const queue = { buy: shuffled(), sell: shuffled() };
      const plan = sides.map((isBuy) => {
        const wallet = (isBuy ? queue.buy : queue.sell).pop();
        assert.ok(wallet);
        const r = rand();
        const size = r < 0.1 ? MIN_SIZE - 1n : r < 0.15 ? 2n ** 64n - 1n : BigInt(1 + int(8)) * UNIT;
        const tick = r > 0.95 ? 255 : int(NUM_TICKS);
        const order: RefOrder = { trader: wallet.account.address, isBuy, size, tick, cancelled: rand() < 0.1 };
        return { wallet, order };
      });

      const ids: bigint[] = [];
      for (const { wallet, order } of plan) ids.push((await f.place(wallet, order.isBuy, order.size, order.tick)).id);
      for (let i = 0; i < plan.length; i++)
        if (plan[i].order.cancelled) await f.market.write.cancelOrder([ids[i]], { account: plan[i].wallet.account });
      for (const id of ids) assert.equal((await f.market.read.orderInfo([id]))[1], batch, `order ${id} left its batch`);
      if (plan.length > 0) {
        const [basePrice] = await f.market.read.batchLadder([batch]);
        assert.equal(basePrice, ladder.basePrice, `batch ${n}: ladder`);
      }

      await f.closeBatch();
      // A random feed price inside the batch's ladder, in feed units (8 decimals), to exercise the rounding.
      const low = ladder.basePrice * 10n ** 8n;
      const high = maxPrice(ladder) * 10n ** 8n;
      const answer = low + BigInt(Math.floor(rand() * Number((high - low) / 1000n))) * 1000n;
      await f.feed.write.set([answer]);
      const expected = matchBatch(
        ladder,
        plan.map((p) => p.order),
        answer,
        balances,
      );
      await f.market.write.settle([batch]);

      for (let i = 0; i < plan.length; i++) {
        if (plan[i].order.cancelled) continue;
        const got = await f.fillOf(ids[i], plan[i].wallet);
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
    console.log(`${matched} of ${BATCHES} batches matched the reference (${fills} fills, seed ${SEED})`);
  });
});
