import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deployFathom } from '../helpers/fathom.ts';

const UNIT = 1_000_000n;

// Attack 9: fill all 6 slots on one side with empty orders, so real traders get SideFull.
void describe('Attack 9: filling a side with empty orders', function () {
  void it('one address gets one order per side per batch, so it cannot fill a side', async function () {
    const f = await deployFathom();
    const [, spammer, alice] = f.wallets;
    await f.place(spammer, true, 0n, 0);
    await assert.rejects(f.place(spammer, true, 0n, 0), /OneOrderPerSide/);
    const batch = await f.market.read.currentBatch();
    assert.equal(await f.market.read.hasOrdered([batch, spammer.account.address, true]), true);
    // The other side and the other traders are unaffected.
    await f.place(spammer, false, 0n, 0);
    await f.deposit(alice, 'quote', 500n * UNIT);
    await f.place(alice, true, UNIT, 9);
    const [, , buys] = await f.market.read.batchInfo([batch]);
    assert.equal(buys.length, 2);
  });

  void it('remaining risk: six different addresses can still fill a side, at one transaction each', async function () {
    const f = await deployFathom();
    const spammers = f.wallets.slice(1, 7);
    const [alice] = f.wallets.slice(7, 8);
    for (const s of spammers) await f.place(s, true, 0n, 0);
    await assert.rejects(f.place(alice, true, UNIT, 9), /SideFull/);
  });
});
