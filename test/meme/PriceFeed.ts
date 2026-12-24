import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';

const MIN = 60n;
const HOUR = 60n * MIN;
const TOKEN = 10n ** 18n;
const RATE = 200_000n * TOKEN;
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
// FTMEME's pool right after graduation: 2,000,000,000 tokens and 0.098 WBNB (evidence/data/fourmeme/launch.json).
const POOL_TOKENS = 2_000_000_000n * TOKEN;
const POOL_BNB = 98n * 10n ** 15n;
const BNB = 462_58_627_662n; // $462.58627662, 8 decimals

/** Dollars for 1,000,000 units with 8 decimals, for a constant pool price. */
const dollars = (bnbReserve: bigint, tokenReserve: bigint, bnb = BNB) =>
  (bnbReserve * RATE * 1_000_000n * bnb) / (tokenReserve * TOKEN);

const close = (got: bigint, want: bigint, message?: string) => {
  assert.ok(got >= want - 2n && got <= want + 2n, `${message ?? 'price'}: ${got} != ${want}`);
};

async function setup({ tokenFirst = true, start = 0n, cumulative = 0n } = {}) {
  const conn = await network.create();
  const { viem } = conn;
  const testClient = await viem.getTestClient();
  const publicClient = await viem.getPublicClient();
  if (start > 0n) {
    await testClient.setNextBlockTimestamp({ timestamp: start });
    await testClient.mine({ blocks: 1 });
  }
  const now = async () => (await publicClient.getBlock()).timestamp;
  const token = await viem.deployContract('MockERC20', ['Test Meme', 'TMEME', 18]);
  const wrapper = await viem.deployContract('MemeWrapper', [token.address, RATE, 'cTMEME', 'cTMEME']);
  const pair = await viem.deployContract('MockPancakePair', tokenFirst ? [token.address, WBNB] : [WBNB, token.address]);
  const reserves = (tokens: bigint, bnb: bigint) => (tokenFirst ? ([tokens, bnb] as const) : ([bnb, tokens] as const));
  const trade = (tokens: bigint, bnb: bigint) => pair.write.trade([...reserves(tokens, bnb)]);
  await trade(POOL_TOKENS, POOL_BNB);
  if (cumulative > 0n) await pair.write.setCumulative([cumulative, cumulative]);
  const bnbFeed = await viem.deployContract('MockPriceFeed', [BNB]);
  const feed = await viem.deployContract('MemePriceFeed', [wrapper.address, pair.address, bnbFeed.address]);

  /** Moves the clock on by `seconds`. The BNB/USD feed stays fresh unless `keepBnb` is false. */
  const wait = async (seconds: bigint, keepBnb = true) => {
    await testClient.setNextBlockTimestamp({ timestamp: (await now()) + seconds });
    await testClient.mine({ blocks: 1 });
    if (keepBnb) await bnbFeed.write.set([BNB]);
  };
  /** Like a keeper: `update()` every `every` seconds for `total` seconds. */
  const keep = async (total: bigint, every = 25n * MIN) => {
    for (let t = 0n; t < total; t += every) {
      await wait(every);
      await feed.write.update();
    }
  };
  const read = async () => {
    const [, answer, startedAt, updatedAt] = await feed.read.latestRoundData();
    return { answer, startedAt, updatedAt };
  };
  const window = async () => (await now()) - (await feed.read.twap())[1];
  return { conn, viem, now, token, wrapper, pair, reserves, trade, bnbFeed, feed, wait, keep, read, window };
}

void describe('MemePriceFeed (TWAP)', function () {
  for (const tokenFirst of [true, false])
    void it(`gives the pool price in dollars when the token is token${tokenFirst ? 0 : 1}`, async function () {
      const f = await setup({ tokenFirst });
      assert.equal(await f.feed.read.tokenIsToken0(), tokenFirst);
      assert.equal(await f.feed.read.decimals(), 8);
      await f.wait(30n * MIN);
      const { answer } = await f.read();
      close(answer, dollars(POOL_BNB, POOL_TOKENS));
      assert.equal(answer / 10n ** 8n, 4_533n); // about $4,533 for 1,000,000 units of 200,000 tokens
    });

  void it('needs 30 minutes of history, and reverts until then', async function () {
    const f = await setup();
    await assert.rejects(f.read(), /NotEnoughHistory/);
    const first = await f.feed.read.lastObservationAt();
    await f.wait(first + 30n * MIN - 2n - (await f.now()), false);
    await assert.rejects(f.read(), /NotEnoughHistory/);
    await f.wait(2n);
    await f.read();
  });

  void it('works in a pool with no trades for hours, and then follows one new trade', async function () {
    const f = await setup();
    const [, , lastTrade] = await f.pair.read.getReserves();
    await f.keep(6n * HOUR);
    assert.equal((await f.pair.read.getReserves())[2], lastTrade, 'nobody touched the pair');
    assert.equal(await f.pair.read.price0CumulativeLast(), 0n, "the pair's own counter never moved");
    close((await f.read()).answer, dollars(POOL_BNB, POOL_TOKENS));

    // One trade doubles the price, then the pool goes quiet again.
    await f.trade(POOL_TOKENS / 2n, POOL_BNB);
    await f.wait(15n * MIN);
    const partly = (await f.read()).answer;
    assert.ok(partly > dollars(POOL_BNB, POOL_TOKENS) && partly < dollars(POOL_BNB, POOL_TOKENS / 2n));
    await f.keep(3n * HOUR);
    close((await f.read()).answer, dollars(POOL_BNB, POOL_TOKENS / 2n));
  });

  void it('goes stale when nobody calls update(), and never returns the old average', async function () {
    const f = await setup();
    await f.keep(1n * HOUR);
    const last = await f.feed.read.lastObservationAt();
    await f.wait(last + 59n * MIN - (await f.now()));
    await f.read();
    await f.wait(2n * MIN);
    await assert.rejects(f.read(), /NotEnoughHistory/);
    await f.wait(24n * HOUR);
    await assert.rejects(f.read(), /NotEnoughHistory/);
  });

  void it('after a long gap, one update() gives no price, and the gap never enters the next average', async function () {
    const f = await setup();
    await f.keep(1n * HOUR);
    await f.wait(5n * HOUR);
    await f.trade(POOL_TOKENS / 3n, POOL_BNB); // the price triples near the end of the gap
    await f.wait(1n * HOUR);
    await f.feed.write.update();
    const restart = await f.feed.read.lastObservationAt();
    await assert.rejects(f.read(), /NotEnoughHistory/);
    await f.wait(restart + 29n * MIN - (await f.now()));
    await f.feed.write.update(); // a second call does not help either
    await assert.rejects(f.read(), /NotEnoughHistory/);
    await f.wait(2n * MIN);
    const { answer, startedAt } = await f.read();
    assert.equal(startedAt, restart, 'the window starts at the restart, not before the gap');
    close(answer, dollars(POOL_BNB, POOL_TOKENS / 3n));
  });

  void it('after a gap, the first caller does not keep the window start: later observations replace it', async function () {
    const f = await setup();
    await f.wait(5n * HOUR);
    await f.feed.write.update();
    const chosen = await f.feed.read.lastObservationAt();
    await f.wait(5n * MIN);
    await f.feed.write.update(); // anyone else
    const other = await f.feed.read.lastObservationAt();
    assert.ok(other > chosen);
    await f.wait(other + 30n * MIN - (await f.now()));
    assert.equal((await f.read()).startedAt, other);
  });

  void it('calling update() as often as possible never shortens the window below 30 minutes', async function () {
    const f = await setup();
    await f.wait(30n * MIN);
    const before = await f.feed.read.observationCount();
    await f.feed.write.update();
    for (let i = 0; i < 20; i++) await f.feed.write.update(); // the same few seconds: nothing is recorded
    assert.equal(await f.feed.read.observationCount(), before + 1n);
    // One observation every 5 minutes, the fastest allowed, for two hours: more than the 16 kept.
    for (let i = 0; i < 24; i++) {
      await f.wait(5n * MIN);
      await f.feed.write.update();
      const length = await f.window();
      assert.ok(length >= 30n * MIN && length <= 60n * MIN, `window ${length} s`);
      // Once there are 30 minutes of these observations, the window stays as short as it is allowed to be.
      if (i >= 7) assert.ok(length <= 36n * MIN, `window ${length} s`);
      close((await f.read()).answer, dollars(POOL_BNB, POOL_TOKENS));
    }
  });

  for (const tokenFirst of [true, false])
    void it(`is right when the cumulative price wraps past 2^256 (token${tokenFirst ? 0 : 1})`, async function () {
      const f = await setup({ tokenFirst, cumulative: 2n ** 256n - 1n });
      await f.wait(10n * MIN);
      await f.trade(POOL_TOKENS, POOL_BNB); // the pair's counters wrap here
      const wrapped = tokenFirst ? f.pair.read.price0CumulativeLast() : f.pair.read.price1CumulativeLast();
      assert.ok((await wrapped) < 2n ** 255n, 'the counter wrapped');
      await f.wait(25n * MIN);
      close((await f.read()).answer, dollars(POOL_BNB, POOL_TOKENS));
    });

  void it("is right when the pair's 32-bit clock wraps in 2106", async function () {
    const f = await setup({ start: 2n ** 32n - 1_000n });
    const [, , last] = await f.pair.read.getReserves();
    assert.ok(last > 2 ** 32 - 1_000);
    await f.wait(35n * MIN);
    assert.ok((await f.now()) > 2n ** 32n);
    close((await f.read()).answer, dollars(POOL_BNB, POOL_TOKENS));
    await f.trade(POOL_TOKENS, POOL_BNB);
    assert.ok((await f.pair.read.getReserves())[2] < 10_000, 'the clock wrapped');
    close((await f.read()).answer, dollars(POOL_BNB, POOL_TOKENS));
  });

  void it('reverts on an empty pool, for reading and for recording', async function () {
    const f = await setup();
    await f.wait(30n * MIN);
    await f.pair.write.trade([0n, 0n]);
    await assert.rejects(f.read(), /EmptyPool/);
    await assert.rejects(f.feed.write.update(), /EmptyPool/);
    await assert.rejects(
      f.viem.deployContract('MemePriceFeed', [f.wrapper.address, f.pair.address, f.bnbFeed.address]),
      /EmptyPool/,
    );
  });

  void it('reverts on a stale or unusable BNB price', async function () {
    const f = await setup();
    await f.wait(30n * MIN);
    await f.bnbFeed.write.setUpdatedAt([(await f.now()) - 2n * HOUR - 5n]);
    await assert.rejects(f.read(), /StaleBnbPrice/);
    for (const bad of [0n, -1n]) {
      await f.bnbFeed.write.set([bad]);
      await assert.rejects(f.read(), /StaleBnbPrice/);
    }
  });

  void it('reports the older of its two sources as updatedAt', async function () {
    const f = await setup();
    await f.wait(30n * MIN);
    await f.feed.write.update();
    const recorded = await f.feed.read.lastObservationAt();
    await f.wait(10n * MIN);
    assert.equal((await f.read()).updatedAt, recorded);
    const older = recorded - HOUR;
    await f.bnbFeed.write.setUpdatedAt([older]);
    assert.equal((await f.read()).updatedAt, older);
  });

  void it('refuses a pair that does not hold the token and WBNB', async function () {
    const f = await setup();
    const other = await f.viem.deployContract('MockERC20', ['Other', 'OTHER', 18]);
    for (const tokens of [
      [f.token.address, other.address],
      [other.address, WBNB],
    ] as const) {
      const pair = await f.viem.deployContract('MockPancakePair', [...tokens]);
      await pair.write.trade([1n, 1n]);
      await assert.rejects(
        f.viem.deployContract('MemePriceFeed', [f.wrapper.address, pair.address, f.bnbFeed.address]),
        /WrongPair/,
      );
    }
  });

  void it('ignores a flash loan: a push of 100x inside one transaction changes nothing', async function () {
    const f = await setup();
    await f.wait(35n * MIN);
    const pushed = f.reserves(POOL_TOKENS / 10n, POOL_BNB * 10n);
    const { result } = await f.pair.simulate.flash([f.feed.address, ...pushed]);
    const [before, during] = result;
    assert.ok(before > 0n);
    assert.equal(during, before);
  });

  void it('a price doubled for one block (1 second) moves the average by less than 0.1%', async function () {
    const f = await setup();
    await f.wait(35n * MIN);
    const honest = (await f.read()).answer;
    await f.trade((POOL_TOKENS * 707n) / 1000n, (POOL_BNB * 1000n) / 707n); // about 2x
    await f.wait(1n, false);
    const pushed = (await f.read()).answer;
    await f.trade(POOL_TOKENS, POOL_BNB);
    assert.ok(pushed > honest);
    const bps = Number(((pushed - honest) * 1_000_000n) / honest) / 100;
    assert.ok(bps < 10, `moved ${bps} basis points`);
    console.log(`meme feed: a 2x price for one second moved the average by ${bps} basis points`);
  });

  void it('the cost model holds: +5% needs 1.05x the price for the whole window, or about 91x for one second', async function () {
    // The formulas of evidence/fourmeme/twap-cost.ts, run through the adapter.
    const f = await setup();
    await f.wait(30n * MIN);
    const honest = (await f.read()).answer;
    const window = Number(await f.window());
    const root = Math.sqrt(1 + 0.05 * window);
    const scaled = (x: bigint, by: number) => (x * BigInt(Math.round(by * 1e9))) / 10n ** 9n;
    await f.trade(scaled(POOL_TOKENS, 1 / root), scaled(POOL_BNB, root));
    await f.wait(1n, false);
    const short = Number((await f.read()).answer) / Number(honest) - 1;
    assert.ok(Math.abs(short - 0.05) < 0.001, `one second: +${(short * 100).toFixed(3)}%`);

    // The other way: even a price of almost 0 for one second takes off less than 0.06%.
    const g = await setup();
    await g.wait(30n * MIN);
    const before = (await g.read()).answer;
    await g.trade(POOL_TOKENS * 1_000n, POOL_BNB / 1_000n);
    await g.wait(1n, false);
    const down = 1 - Number((await g.read()).answer) / Number(before);
    assert.ok(down > 0 && down < 0.0006, `one second down: -${(down * 100).toFixed(4)}%`);
  });
});
