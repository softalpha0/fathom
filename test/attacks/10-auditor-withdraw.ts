import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LADDER, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';

const TOP = maxPrice(LADDER);
const UNIT = 1_000_000n;

// PRD attack 10: an auditor the trader granted tries to move the trader's funds.
void describe('Attack 10: auditor tries to withdraw', function () {
  void it('the auditor reads what it was granted, and every attempt to move funds fails', async function () {
    const f = await deployFathom();
    const [, alice, auditor, bob] = f.wallets;
    const asAuditor = { account: auditor.account };
    const quote = f.tokens.quote.wrapper.address;
    await f.deposit(alice, 'quote', 3n * UNIT * TOP);
    await f.deposit(bob, 'base', 3n * UNIT);
    await f.vault.write.grantAuditor([auditor.account.address], { account: alice.account });

    // Reads: the balance it was granted, and the fill of a settled order.
    const buy = await f.place(alice, true, 2n * UNIT, 9);
    await f.place(bob, false, 2n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);
    const balance = await f.vault.read.balanceOf([alice.account.address, quote]);
    const aliceQuote = await f.decrypt64(balance, f.vault.address, alice);
    assert.equal(await f.decrypt64(balance, f.vault.address, auditor), aliceQuote);
    const [, limit, locked, fill] = await f.market.read.orderHandles([buy.id]);
    assert.equal(await f.decrypt64(fill, f.market.address, auditor), 2n * UNIT);
    // Not the order's limit or lock: those stay with the trader.
    await assert.rejects(f.decrypt8(limit, f.market.address, auditor));
    await assert.rejects(f.decrypt64(locked, f.market.address, auditor));

    // 1. withdraw only ever acts on msg.sender's own balance: the auditor's, which is empty.
    const { handle, inputProof } = await f.encrypt64(f.vault.address, auditor, aliceQuote);
    await f.vault.write.withdraw([quote, handle, inputProof], asAuditor);
    assert.equal(await f.tokenBalance(auditor, 'quote'), 0n);

    // 2. placeOrder locks from msg.sender's balance: the auditor's order is a zero order.
    const own = await f.place(auditor, true, UNIT, 9);
    const [, , ownLocked] = await f.market.read.orderHandles([own.id]);
    assert.equal(await f.decrypt64(ownLocked, f.market.address, auditor), 0n);

    // 3. cancelOrder on the trader's order reverts.
    const open = await f.place(alice, false, 0n, 0);
    await assert.rejects(f.market.write.cancelOrder([open.id], asAuditor), /NotTrader/);

    // 4. lock and credit are for registered markets only.
    await assert.rejects(f.vault.write.lock([alice.account.address, quote, balance], asAuditor), /NotMarket/);
    await assert.rejects(f.vault.write.credit([auditor.account.address, quote, balance], asAuditor), /NotMarket/);

    // 5. The token itself: the vault is the trader's operator, the auditor is not.
    await assert.rejects(
      f.tokens.quote.wrapper.write.confidentialTransferFrom(
        [alice.account.address, auditor.account.address, balance],
        asAuditor,
      ),
    );

    assert.equal(await f.balanceOf(alice, 'quote'), aliceQuote);
    assert.equal(await f.tokenBalance(alice, 'quote'), 0n);
  });

  void it('after revokeAuditor: no access to new values, and old values stay readable (the ACL cannot take back a grant)', async function () {
    const f = await deployFathom();
    const [, alice, auditor] = f.wallets;
    const quote = f.tokens.quote.wrapper.address;
    await f.deposit(alice, 'quote', 5n * UNIT);
    await f.vault.write.grantAuditor([auditor.account.address], { account: alice.account });
    const before = await f.vault.read.balanceOf([alice.account.address, quote]);
    assert.equal(await f.decrypt64(before, f.vault.address, auditor), 5n * UNIT);

    await f.vault.write.revokeAuditor([auditor.account.address], { account: alice.account });
    assert.deepEqual(await f.vault.read.auditorsOf([alice.account.address]), []);
    await f.deposit(alice, 'quote', 2n * UNIT);
    const after = await f.vault.read.balanceOf([alice.account.address, quote]);
    assert.notEqual(after, before);
    await assert.rejects(f.decrypt64(after, f.vault.address, auditor));
    assert.equal(await f.decrypt64(after, f.vault.address, alice), 7n * UNIT);

    // The handle it was allowed before the revoke still decrypts: it shows the old balance, not the new one.
    assert.equal(await f.decrypt64(before, f.vault.address, auditor), 5n * UNIT);
  });
});
