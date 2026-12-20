import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PARAMS, PRICE_TICK, FEED_PRICE, deployFathom } from '../helpers/fathom.ts';
import { matchBatch, maxPrice, type RefOrder } from './matcher.ts';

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
  void it('every encrypted fill and balance equals the plain-text reference', async function () {
    const f = await deployFathom();
    const traders = f.wallets.slice(1, 9);
    const rand = rng(SEED);
    const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
    const cap = Number(await f.market.read.MAX_ORDERS_PER_SIDE());
    const top = maxPrice(PARAMS);
    const balances = new Map<string, bigint>();
    const credit = (t: string, asset: 'base' | 'quote', x: bigint) =>
      balances.set(`${t}:${asset}`, (balances.get(`${t}:${asset}`) ?? 0n) + x);

    // Uneven starting balances so some orders are capped by funds.
    for (const t of traders) {
      const b = BigInt(Math.floor(rand() * 20)) * UNIT;
      const q = BigInt(Math.floor(rand() * 20)) * UNIT * top;
      if (b > 0n) await f.deposit(t, 'base', b);
      if (q > 0n) await f.deposit(t, 'quote', q);
      credit(t.account.address, 'base', b);
      credit(t.account.address, 'quote', q);
    }

    let compared = 0;
    for (let n = 0; n < BATCHES; n++) {
      await f.closeBatch(); // every batch starts with its full 60 s ahead
      const batch = await f.market.read.currentBatch();
      const nBuys = Math.floor(rand() * (cap + 1));
      const nSells = Math.floor(rand() * (cap + 1));
      const plan: { wallet: (typeof traders)[number]; order: RefOrder }[] = [];
      const sides = [...Array<boolean>(nBuys).fill(true), ...Array<boolean>(nSells).fill(false)].sort(
        () => rand() - 0.5,
      );
      for (const isBuy of sides) {
        const wallet = pick(traders);
        const r = rand();
        const size = r < 0.1 ? PARAMS.minSize - 1n : BigInt(1 + Math.floor(rand() * 8)) * UNIT;
        const tick = Math.max(0, Math.min(255, PRICE_TICK + Math.floor(rand() * 13) - 6));
        plan.push({ wallet, order: { trader: wallet.account.address, isBuy, size, tick, cancelled: rand() < 0.1 } });
      }

      const ids: bigint[] = [];
      for (const { wallet, order } of plan) ids.push((await f.place(wallet, order.isBuy, order.size, order.tick)).id);
      for (let i = 0; i < plan.length; i++)
        if (plan[i].order.cancelled) await f.market.write.cancelOrder([ids[i]], { account: plan[i].wallet.account });

      for (const id of ids)
        assert.equal((await f.market.read.orderInfo([id]))[1], batch, `order ${id} left batch ${batch}`);

      const expected = matchBatch(
        PARAMS,
        plan.map((p) => p.order),
        FEED_PRICE,
        balances,
      );
      await f.market.write.settle([await f.closeBatch()]);

      for (let i = 0; i < plan.length; i++) {
        if (plan[i].order.cancelled) continue;
        const got = await f.fillOf(ids[i], plan[i].wallet);
        assert.equal(got, expected[i].fill, `batch ${n} order ${i}: fill ${got} != reference ${expected[i].fill}`);
        compared++;
      }
      for (const t of traders)
        for (const asset of ['base', 'quote'] as const) {
          const want = balances.get(`${t.account.address}:${asset}`) ?? 0n;
          assert.equal(await f.balanceOf(t, asset), want, `batch ${n}: ${asset} balance of ${t.account.address}`);
        }
    }
    console.log(`reference: ${BATCHES} batches, ${compared} fills, all equal (seed ${SEED})`);
  });
});
