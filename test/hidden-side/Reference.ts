import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FEED_ANSWER, LADDER } from '../helpers/fathom.ts';
import { matchBatch, maxPrice, type RefOrder } from '../reference/matcher.ts';
import { rng } from '../reference/plan.ts';
import { deployHidden } from './helper.ts';

const BATCHES = Number(process.env.HIDDEN_BATCHES ?? '8');
const SEED = Number(process.env.HIDDEN_SEED ?? '20261225');
const SIZES = [12, 6, 10, 4, 8, 12, 5, 2];
const ONE_TX = 6; // at most this many orders settle in one transaction here; larger batches use the two steps
const UNIT = 1_000_000n;
const ASSETS = ['base', 'quote'] as const;

void describe(`Hidden side: ${BATCHES} random batches (seed ${SEED})`, function () {
  void it('every fill and balance equals the plain-number reference, and no token is lost', async function () {
    const f = await deployHidden();
    const rand = rng(SEED);
    const int = (n: number) => Math.floor(rand() * n);
    const traders = f.wallets.slice(1, 13);
    const balances = new Map<string, bigint>();
    const total = { base: 0n, quote: 0n };
    for (const [i, t] of traders.entries()) {
      // Two traders hold only one token, so some orders can lock nothing at all.
      const amount = {
        base: i === 0 ? 0n : BigInt(1 + int(12)) * UNIT,
        quote: i === 1 ? 0n : BigInt(1 + int(12)) * UNIT * maxPrice(LADDER),
      };
      for (const a of ASSETS) {
        if (amount[a] === 0n) continue;
        await f.deposit(t, a, amount[a]);
        balances.set(`${t.account.address}:${a}`, amount[a]);
        total[a] += amount[a];
      }
    }

    let fills = 0;
    let filled = 0;
    for (let n = 0; n < BATCHES; n++) {
      await f.closeHidden();
      const start = int(12);
      const orders: (RefOrder & { wallet: (typeof traders)[number] })[] = [];
      for (let i = 0; i < SIZES[n % SIZES.length]; i++) {
        const wallet = traders[(start + i) % 12];
        const kind = int(10);
        // Mostly ordinary sizes; sometimes below the minimum, or far more than the balance or the size limit.
        const size = kind === 0 ? BigInt(int(1_000)) : kind === 1 ? 2n ** 63n : BigInt(1 + int(5_000_000));
        const isBuy = int(2) === 0;
        // Mostly limits that cross at the reference price (tick 3 to 7), so that many orders fill.
        const tick = int(8) === 0 ? 255 : int(4) === 0 ? int(10) : isBuy ? 7 + int(3) : int(4);
        orders.push({
          wallet,
          trader: wallet.account.address,
          isBuy,
          size,
          tick,
          cancelled: int(8) === 0,
        });
      }
      const ids: bigint[] = [];
      for (const o of orders) ids.push((await f.placeHidden(o.wallet, o.isBuy, o.size, o.tick)).id);
      for (const [i, o] of orders.entries())
        if (o.cancelled) await f.hidden.write.cancelOrder([ids[i]], { account: o.wallet.account });
      const batch = await f.closeHidden();
      const answer = FEED_ANSWER + BigInt(int(9) - 4) * 10n ** 8n;
      await f.feed.write.set([answer]);
      const want = matchBatch(LADDER, orders, answer, balances);
      if (orders.length <= ONE_TX) await f.hidden.write.settle([batch]);
      else {
        await f.hidden.write.settleFills([batch]);
        await f.hidden.write.settleBalances([batch]);
      }

      for (const [i, o] of orders.entries()) {
        if (o.cancelled) continue;
        const got = await f.hidden.read.order([ids[i]]);
        const buy = await f.decrypt64(got.buyFill, f.hidden.address, o.wallet);
        const sell = await f.decrypt64(got.sellFill, f.hidden.address, o.wallet);
        assert.equal(o.isBuy ? buy : sell, want[i].fill, `batch ${n} order ${i}: fill`);
        assert.equal(o.isBuy ? sell : buy, 0n, `batch ${n} order ${i}: the other side must be zero`);
        fills++;
        if (want[i].fill > 0n) filled++;
      }
      const sum = { base: 0n, quote: 0n };
      for (const t of traders)
        for (const a of ASSETS) {
          const handle = await f.vault.read.balanceOf([t.account.address, f.tokens[a].wrapper.address]);
          const got = BigInt(handle) === 0n ? 0n : await f.balanceOf(t, a);
          assert.equal(got, balances.get(`${t.account.address}:${a}`) ?? 0n, `batch ${n}: ${a} balance`);
          sum[a] += got;
        }
      assert.deepEqual(sum, total, `batch ${n}: all vault balances add up to all deposits`);
    }
    assert.ok(filled > 0, 'some orders must fill');
    console.log(`${BATCHES} of ${BATCHES} batches matched (${fills} orders compared, ${filled} with a fill)`);
  });
});
