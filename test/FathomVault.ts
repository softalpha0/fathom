import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deployFathom } from './helpers/fathom.ts';

const UNIT = 1_000_000n; // 6 decimals

void describe('FathomVault', function () {
  void it('deposits through the operator transfer and only the trader can read the balance', async function () {
    const f = await deployFathom();
    const [owner, alice, bob] = f.wallets;
    await f.deposit(alice, 'quote', 5_000n * UNIT);
    assert.equal(await f.balanceOf(alice, 'quote'), 5_000n * UNIT);
    assert.equal(await f.tokenBalance(alice, 'quote'), 0n);
    const handle = await f.vault.read.balanceOf([alice.account.address, f.tokens.quote.wrapper.address]);
    await assert.rejects(f.decrypt64(handle, f.vault.address, bob));
    await assert.rejects(f.decrypt64(handle, f.vault.address, owner));
  });

  void it('credits what the token moved, not what was requested: a short deposit credits 0', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.deposit(alice, 'base', 2n * UNIT, 3n * UNIT); // holds 2, asks the vault to pull 3
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
    assert.equal(await f.tokenBalance(alice, 'base'), 2n * UNIT);
  });

  void it('a deposit without the operator approval reverts in the token (public check)', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const { handle, inputProof } = await f.encrypt64(f.vault.address, alice, UNIT);
    await assert.rejects(
      f.vault.write.deposit([f.tokens.base.wrapper.address, handle, inputProof], { account: alice.account }),
      /ERC7984UnauthorizedSpender/,
    );
  });

  void it('withdraws to the trader, and asking for more than the balance withdraws only the balance', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.deposit(alice, 'base', 3n * UNIT);
    await f.withdraw(alice, 'base', UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 2n * UNIT);
    assert.equal(await f.tokenBalance(alice, 'base'), UNIT);
    await f.withdraw(alice, 'base', 1_000n * UNIT);
    assert.equal(await f.balanceOf(alice, 'base'), 0n);
    assert.equal(await f.tokenBalance(alice, 'base'), 3n * UNIT);
  });

  void it('only a registered market can lock or credit, and only the owner lists tokens and markets', async function () {
    const f = await deployFathom();
    const [, alice, mallory] = f.wallets;
    await f.deposit(alice, 'quote', 10n * UNIT);
    const handle = await f.vault.read.balanceOf([alice.account.address, f.tokens.quote.wrapper.address]);
    const token = f.tokens.quote.wrapper.address;
    const as = { account: mallory.account };
    await assert.rejects(f.vault.write.lock([alice.account.address, token, handle], as), /NotMarket/);
    await assert.rejects(f.vault.write.credit([mallory.account.address, token, handle], as), /NotMarket/);
    await assert.rejects(f.vault.write.setMarket([mallory.account.address, true], as), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.write.addToken([mallory.account.address], as), /OwnableUnauthorizedAccount/);
    assert.equal(await f.balanceOf(alice, 'quote'), 10n * UNIT);
  });

  void it('rejects tokens that are not listed', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    const { handle, inputProof } = await f.encrypt64(f.vault.address, alice, UNIT);
    await assert.rejects(
      f.vault.write.deposit([alice.account.address, handle, inputProof], { account: alice.account }),
      /UnsupportedToken/,
    );
  });

  void it('an auditor reads balances while granted, and not values written after a revoke', async function () {
    const f = await deployFathom();
    const [, alice, auditor] = f.wallets;
    await f.vault.write.grantAuditor([auditor.account.address], { account: alice.account });
    await f.deposit(alice, 'base', UNIT);
    const before = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    assert.equal(await f.decrypt64(before, f.vault.address, auditor), UNIT);
    await f.vault.write.revokeAuditor([auditor.account.address], { account: alice.account });
    await f.deposit(alice, 'base', UNIT);
    const after = await f.vault.read.balanceOf([alice.account.address, f.tokens.base.wrapper.address]);
    await assert.rejects(f.decrypt64(after, f.vault.address, auditor));
  });
});
