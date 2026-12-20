import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LADDER, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';

const TOP = maxPrice(LADDER);
const UNIT = 1_000_000n;

// PRD attack 7: someone other than the trader tries to decrypt the trader's handles.
void describe("Attack 7: decrypting another trader's handles", function () {
  void it('the counterparty, the vault owner and a stranger are all denied', async function () {
    const f = await deployFathom();
    const [owner, alice, bob, stranger] = f.wallets;
    await f.deposit(alice, 'quote', 3n * UNIT * TOP);
    await f.deposit(bob, 'base', 3n * UNIT);
    const buy = await f.place(alice, true, 3n * UNIT, 9);
    await f.place(bob, false, 3n * UNIT, 0);
    await f.market.write.settle([await f.closeBatch()]);

    const [size, limit, locked, fill] = await f.market.read.orderHandles([buy.id]);
    const balances = await Promise.all(
      (['base', 'quote'] as const).map((a) =>
        f.vault.read.balanceOf([alice.account.address, f.tokens[a].wrapper.address]),
      ),
    );
    // Positive control: the trader can read them.
    assert.equal(await f.decrypt64(fill, f.market.address, alice), 3n * UNIT);
    assert.equal(await f.decrypt64(balances[0], f.vault.address, alice), 3n * UNIT);

    let denied = 0;
    for (const w of [bob, owner, stranger]) {
      for (const h of [size, locked, fill]) {
        await assert.rejects(f.decrypt64(h, f.market.address, w));
        denied++;
      }
      await assert.rejects(f.decrypt8(limit, f.market.address, w));
      for (const h of balances) await assert.rejects(f.decrypt64(h, f.vault.address, w));
      denied += 3;
    }
    assert.equal(denied, 18);
  });
});
