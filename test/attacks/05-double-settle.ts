import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deployFathom } from '../helpers/fathom.ts';

const UNIT = 1_000_000n;

// PRD attack 5: replay or double-settle a batch.
void describe('Attack 5: settling a batch twice or early', function () {
  void it('a second settle reverts on the public batch state, and balances move once', async function () {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', UNIT);
    await f.deposit(bob, 'quote', 500n * UNIT);
    await f.place(alice, false, UNIT, 0);
    await f.place(bob, true, UNIT, 255);
    const batch = await f.closeBatch();
    await f.market.write.settle([batch]);
    const after = await f.balanceOf(alice, 'quote');
    await assert.rejects(f.market.write.settle([batch]), /BatchAlreadySettled/);
    await assert.rejects(f.market.write.settle([batch], { account: bob.account }), /BatchAlreadySettled/);
    assert.equal(await f.balanceOf(alice, 'quote'), after);
  });

  void it('a batch cannot be settled while its window is open, or before it exists', async function () {
    const f = await deployFathom();
    const batch = await f.market.read.currentBatch();
    await assert.rejects(f.market.write.settle([batch]), /BatchStillOpen/);
    await assert.rejects(f.market.write.settle([batch + 5n]), /BatchStillOpen/);
  });
});
