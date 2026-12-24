import assert from 'node:assert/strict';
import { it } from 'node:test';

import { USD, deployMeme } from '../helpers/meme.ts';

// Zama's per-transaction limits on BSC testnet (docs/GAS.md), and the budget the BNB market keeps.
const LIMIT = { hcu: 20_000_000, depth: 5_000_000 };
const BUDGET = { hcu: 18_000_000, depth: 4_500_000 };

void it('meme market: a full 6 + 6 settlement with two public creator fills stays inside the HCU budget', async function () {
  const f = await deployMeme();
  // The creator is on both sides: the most public fills one batch can have.
  const buyers = [f.creator, ...f.wallets.slice(2, 7)];
  const sellers = [f.creator, ...f.wallets.slice(7, 12)];
  const lines: string[] = [];
  const measure = async (label: string, hash: `0x${string}`, budget = LIMIT) => {
    const { globalHCU, maxHCUDepth } = await f.fhevm.computeTransactionHCU(hash);
    const { gasUsed } = await f.publicClient.getTransactionReceipt({ hash });
    lines.push(`meme HCU: ${label}: ${globalHCU} HCU, depth ${maxHCUDepth}, gas ${gasUsed}`);
    assert.ok(globalHCU <= budget.hcu && maxHCUDepth <= budget.depth, `${label} over budget`);
  };
  for (const w of buyers) await f.deposit(w, 'quote', 100n * USD);
  for (const w of sellers) await f.deposit(w, 'base', 1_000n);
  await f.closeBatch();
  await measure('placeOrder (buy, opens the batch)', (await f.place(buyers[0], true, 900n, 40)).hash);
  for (const w of buyers.slice(1)) await f.place(w, true, 900n, 40);
  await measure('placeOrder (sell)', (await f.place(sellers[0], false, 800n, 0)).hash);
  for (const w of sellers.slice(1)) await f.place(w, false, 800n, 0);
  const batch = await f.closeBatch();
  const [, , buys, sells] = await f.market.read.batchInfo([batch]);
  assert.deepEqual([buys.length, sells.length], [6, 6]);
  const hash = await f.market.write.settle([batch]);
  assert.equal((await f.market.getEvents.CreatorFillPublic()).length, 2);
  await measure('settle 6 + 6', hash, BUDGET);
  // A call that records: six minutes after the last observation.
  await f.testClient.setNextBlockTimestamp({ timestamp: (await f.feed.read.lastObservationAt()) + 360n });
  const count = await f.feed.read.observationCount();
  const update = await f.feed.write.update();
  assert.equal(await f.feed.read.observationCount(), count + 1n);
  await measure('update() of the price feed', update);
  for (const l of lines) console.log(l);
});
