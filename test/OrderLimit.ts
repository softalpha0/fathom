// The price ladder can move while an order is on its way. The Trade and Meme pages then send nothing, or show the limit
// the order really has. This runs the pages' own code (web/lib/limit.ts) against both markets' contracts.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { midTick } from '../web/lib/defaults.ts';
import { movedLimit, sendAtPrice } from '../web/lib/limit.ts';
import { deployFathom } from './helpers/fathom.ts';
import { BNB, deployMeme } from './helpers/meme.ts';

const show = (p: bigint) => `$${p}`;
const prices = (first: bigint, step = 2n) => Array.from({ length: 10 }, (_, i) => first + BigInt(i) * step);

async function bnbMarket() {
  const f = await deployFathom();
  const set = (dollars: number) => f.feed.write.set([BigInt(Math.round(dollars * 1e8))]);
  await set(456.64); // the feed's prices around order 83, on 28 Dec 2026
  const cancel = (id: bigint) => f.market.write.cancelOrder([id], { account: f.wallets[2].account });
  return { f, cancel, moveFeed: () => set(458.23), size: 1_000_000n, cash: 1_000_000_000n };
}
async function memeMarket() {
  const f = await deployMeme();
  const cancel = (id: bigint) => f.market.write.cancelOrder([id], { account: f.wallets[2].account });
  return { f, cancel, moveFeed: () => f.setBnb((BNB * 105n) / 100n), size: 1_000n, cash: 1_000_000_000n };
}

for (const [name, deploy] of [
  ['BNB', bnbMarket],
  ['Meme', memeMarket],
] as const) {
  void describe(`a limit on the ${name} market while the prices move`, () => {
    const start = async () => {
      const { f, cancel, moveFeed, size, cash } = await deploy();
      const buyer = f.wallets[2];
      await f.deposit(buyer, 'quote', cash);
      const ladderAt = async (batch: bigint, blockNumber?: bigint) => {
        const [first, step, n] = (await f.market.read.batchLadder([batch], { blockNumber })) as [
          bigint,
          bigint,
          number,
        ];
        return Array.from({ length: n }, (_, i) => first + BigInt(i) * step);
      };
      const read = async () => ({ ladder: { prices: await ladderAt(await f.market.read.currentBatch()) } });
      const seen = (await read()).ladder.prices;
      const place = (step: number) => f.place(buyer, true, size, step);
      return { f, buyer, cash, cancel, moveFeed, ladderAt, read, place, price: seen[midTick(seen.length) + 2] };
    };

    void it('sends nothing if they moved while the order was being encrypted', async () => {
      const { f, moveFeed, read, place, price } = await start();
      const batch = await f.market.read.currentBatch();
      await assert.rejects(
        sendAtPrice({
          price,
          read,
          show,
          encrypt: async (step) => {
            await moveFeed();
            return step;
          },
          send: place,
        }),
        /nothing was sent: your limit would have become \$\d+ instead of \$\d+/,
      );
      assert.equal(await f.market.read.currentBatch(), batch, 'the same batch: only its ladder moved');
      assert.equal(await f.market.read.orderCount(), 0n);
    });

    void it('finds the real limit if they moved after the last look, and the order can be cancelled', async () => {
      const { f, buyer, cash, cancel, moveFeed, ladderAt, read, place, price } = await start();
      const { step, sent } = await sendAtPrice({
        price,
        read,
        show,
        encrypt: (step) => Promise.resolve(step),
        send: async (step) => {
          await moveFeed();
          return place(step);
        },
      });
      const { blockNumber } = await f.publicClient.getTransactionReceipt({ hash: sent.hash });
      const [, batch] = await f.market.read.orderInfo([sent.id]);
      const landed = await ladderAt(batch, blockNumber);
      const real = movedLimit({ step, price, prices: landed });
      assert.ok(real !== undefined && real > price, `chose ${price}, landed at ${real}`);
      if (name === 'BNB') assert.deepEqual([price, real], [460n, 462n]); // exactly order 83
      // It is the limit that its owner decrypts, too.
      const [, limit] = await f.market.read.orderHandles([sent.id]);
      assert.equal(landed[await f.decrypt8(limit, f.market.address, buyer)], real);

      await cancel(sent.id);
      assert.equal(await f.balanceOf(buyer, 'quote'), cash);
    });

    void it('sends the order and reports nothing if they did not move', async () => {
      const { f, ladderAt, read, place, price } = await start();
      const { step, sent } = await sendAtPrice({ price, read, show, encrypt: (s) => Promise.resolve(s), send: place });
      const [, batch] = await f.market.read.orderInfo([sent.id]);
      assert.equal(movedLimit({ step, price, prices: await ladderAt(batch) }), undefined);
    });
  });
}

void describe('the check before an order is sent', () => {
  /** Runs it over these ladders, one per look. Returns the steps that were encrypted and sent. */
  const run = async (price: bigint, ...looks: (bigint[] | string)[]) => {
    const did: string[] = [];
    const error = await sendAtPrice({
      price,
      show,
      read: () => {
        const look = looks.shift() ?? 'asked too often';
        return Promise.resolve(typeof look === 'string' ? { ladderError: look } : { ladder: { prices: look } });
      },
      encrypt: (step) => {
        did.push(`encrypt ${step}`);
        return Promise.resolve(step);
      },
      send: (step) => {
        did.push(`send ${step}`);
        return Promise.resolve();
      },
    }).then(
      () => '',
      (e: unknown) => (e as Error).message,
    );
    return { did, error };
  };

  void it('finds the chosen price on the newest ladder, whatever the page showed', async () => {
    assert.deepEqual(await run(460n, prices(448n), prices(448n)), { did: ['encrypt 6', 'send 6'], error: '' });
  });
  void it('encrypts nothing if the price is not on the ladder any more', async () => {
    const { did, error } = await run(460n, prices(470n));
    assert.deepEqual(did, []);
    assert.match(error, /\$460 is not on the price ladder now, so nothing was sent/);
  });
  void it('sends nothing if the step size changed or the price is gone', async () => {
    for (const second of [prices(446n, 3n), prices(448n), 'The price feed is stale.']) {
      const { did, error } = await run(460n, prices(446n), second);
      assert.deepEqual(did, ['encrypt 7']);
      assert.match(error, /nothing was sent/i);
    }
  });
});

void describe('the limit of an order that landed', () => {
  void it('is reported only when it is known and differs', () => {
    assert.equal(movedLimit({ step: 7, price: 460n, prices: prices(448n) }), 462n);
    assert.equal(movedLimit({ step: 7, price: 460n, prices: prices(444n) }), 458n);
    assert.equal(movedLimit({ step: 7, price: 460n, prices: prices(446n) }), undefined);
    assert.equal(movedLimit({ step: 7, price: 460n }), undefined);
    assert.equal(movedLimit(undefined), undefined);
  });
});
