import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { zeroAddress } from 'viem';

import { deployFathom } from '../helpers/fathom.ts';

const UNIT = 1_000_000n;

// Attack 8: the vault owner registers a contract of their own as a market and uses it to read and take balances.
void describe('Attack 8: rogue market registered by the vault owner', function () {
  void it('before finalize: a rogue market can read and take a balance (the honest "before" case)', async function () {
    const f = await deployFathom({ finalize: false });
    const [owner, alice] = f.wallets;
    await f.deposit(alice, 'base', 5n * UNIT);
    const rogue = await f.viem.deployContract('RogueMarket', [f.vault.address]);
    await f.vault.write.setMarket([rogue.address, true]);
    await rogue.write.drain([alice.account.address, f.tokens.base.wrapper.address, 1_000n * UNIT]);
    assert.equal(await f.decrypt64(await rogue.read.lastTaken(), rogue.address, owner), 5n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
    assert.equal(await f.balanceOf(owner, 'base'), 5n * UNIT);
  });

  void it('after finalize: no market or token can be added or removed, and nobody owns the vault', async function () {
    const f = await deployFathom();
    const [owner, alice] = f.wallets;
    await f.deposit(alice, 'base', 5n * UNIT);
    assert.equal(await f.vault.read.finalized(), true);
    assert.equal(await f.vault.read.owner(), zeroAddress);
    const rogue = await f.viem.deployContract('RogueMarket', [f.vault.address]);
    // onlyOwner fails first: the owner is now the zero address.
    await assert.rejects(f.vault.write.setMarket([rogue.address, true]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.write.setMarket([f.market.address, false]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.write.addToken([rogue.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.write.finalize(), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.write.transferOwnership([owner.account.address]), /OwnableUnauthorizedAccount/);
    // The rogue contract is not a market, so the vault refuses it.
    await assert.rejects(rogue.write.drain([alice.account.address, f.tokens.base.wrapper.address, UNIT]), /NotMarket/);
    assert.equal(await f.balanceOf(alice, 'base'), 5n * UNIT);
  });

  void it('finalize is owner-only, and ownership can only end through finalize', async function () {
    const f = await deployFathom({ finalize: false });
    const [owner, mallory] = f.wallets;
    await assert.rejects(f.vault.write.finalize({ account: mallory.account }), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.read.renounceOwnership(), /UseFinalize/);
    await f.vault.write.finalize({ account: owner.account });
    assert.equal(await f.vault.read.owner(), zeroAddress);
  });

  void it('the registered market only locks for the order sender: no public path reaches a third party', async function () {
    const f = await deployFathom();
    const [, alice, eve] = f.wallets;
    await f.deposit(alice, 'quote', 5_000n * UNIT);
    await f.deposit(alice, 'base', 5n * UNIT);
    // Eve has no balance. Her orders lock from her own balance, so they become zero orders.
    const buy = await f.place(eve, true, UNIT, 9);
    const sell = await f.place(eve, false, UNIT, 0);
    for (const id of [buy.id, sell.id]) {
      const [size, , locked] = await f.market.read.orderHandles([id]);
      assert.equal(await f.decrypt64(size, f.market.address, eve), 0n);
      assert.equal(await f.decrypt64(locked, f.market.address, eve), 0n);
    }
    assert.equal(await f.balanceOf(alice, 'quote'), 5_000n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 5n * UNIT);
    // And nobody but a registered market can call the vault's lock or credit.
    const handle = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    const token = f.tokens.base.wrapper.address;
    await assert.rejects(
      f.vault.write.lock([alice.account.address, token, handle], { account: eve.account }),
      /NotMarket/,
    );
    await assert.rejects(
      f.vault.write.credit([eve.account.address, token, handle], { account: eve.account }),
      /NotMarket/,
    );
    await f.market.write.settle([await f.closeBatch()]);
    assert.equal(await f.balanceOf(alice, 'base'), 5n * UNIT);
    assert.equal(await f.balanceOf(eve, 'base'), 0n);
  });
});
