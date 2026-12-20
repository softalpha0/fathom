import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deployFathom } from '../helpers/fathom.ts';

const UNIT = 1_000_000n;

// PRD attack 6: race a cancel against the fill. Exactly one may succeed.
void describe('Attack 6: cancel and fill race', function () {
  async function setup() {
    const f = await deployFathom();
    const [, alice, bob] = f.wallets;
    await f.deposit(alice, 'base', 2n * UNIT);
    await f.deposit(bob, 'quote', 2n * UNIT * 500n);
    const sell = await f.place(alice, false, 2n * UNIT, 0);
    const buy = await f.place(bob, true, 2n * UNIT, 255);
    return { f, alice, bob, sell, buy, batch: await f.closeBatch() };
  }

  void it('cancel first: the order is skipped at settlement and the funds come back once', async function () {
    const { f, alice, bob, sell, buy, batch } = await setup();
    await f.market.write.cancelOrder([sell.id], { account: alice.account });
    await f.market.write.settle([batch]);
    assert.equal(await f.fillOf(buy.id, bob), 0n);
    assert.equal(await f.balanceOf(alice, 'base'), 2n * UNIT);
    // Alice never received quote: her quote balance was never written.
    const quote = await f.vault.read.balanceOf([alice.account.address, f.tokens.quote.wrapper.address]);
    assert.equal(BigInt(quote), 0n);
    const [, , , fill] = await f.market.read.orderHandles([sell.id]);
    assert.equal(BigInt(fill), 0n, 'a cancelled order never gets a fill handle');
  });

  void it('settle first: the cancel reverts and the fill stands', async function () {
    const { f, alice, sell, batch } = await setup();
    await f.market.write.settle([batch]);
    await assert.rejects(f.market.write.cancelOrder([sell.id], { account: alice.account }), /BatchAlreadySettled/);
    assert.equal(await f.fillOf(sell.id, alice), 2n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
  });
});
