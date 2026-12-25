import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { LADDER } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';
import { deployHidden } from './helper.ts';

// Per-transaction limits on BSC testnet (docs/GAS.md).
const MAX_TX = 20_000_000n;
const MAX_DEPTH = 5_000_000n;
const UNIT = 1_000_000n;
type Hash = `0x${string}`;

void describe('Hidden side: cost (mock)', function () {
  void it('one order, and settling 4, 6, 8, 10 and 12 orders in one transaction and in two', async function () {
    const f = await deployHidden();
    const traders = f.wallets.slice(1, 13);
    const rows: string[] = [];
    const measure = async (label: string, hash: Hash) => {
      const { globalHCU, maxHCUDepth } = await f.fhevm.computeTransactionHCU(hash);
      const { gasUsed, status } = await f.publicClient.getTransactionReceipt({ hash });
      assert.equal(status, 'success');
      assert.ok(BigInt(globalHCU) <= MAX_TX && BigInt(maxHCUDepth) <= MAX_DEPTH, `${label}: over the limit`);
      const share = ((globalHCU / Number(MAX_TX)) * 100).toFixed(1);
      const depth = ((maxHCUDepth / Number(MAX_DEPTH)) * 100).toFixed(1);
      rows.push(`${label} | ${gasUsed} | ${globalHCU} (${share}%) | ${maxHCUDepth} (${depth}%)`);
    };
    for (const t of traders) {
      await f.deposit(t, 'quote', 100n * UNIT * maxPrice(LADDER));
      await f.deposit(t, 'base', 100n * UNIT);
    }
    for (const n of [4, 6, 8, 10, 12]) {
      await f.closeHidden();
      for (let i = 0; i < n; i++) {
        const buy = i % 2 === 0;
        const { hash } = await f.placeHidden(traders[i], buy, buy ? 3n * UNIT : 2n * UNIT, buy ? 9 : 0);
        if (n === 4 && i >= 2) await measure(`place (${buy ? 'buy' : 'sell'})`, hash);
      }
      const batch = await f.closeHidden();
      // The same batch both ways, from the same chain state.
      const id = await f.testClient.snapshot();
      try {
        await measure(`settle ${n}, one transaction`, await f.hidden.write.settle([batch]));
      } catch (e) {
        const why = /HCU\w*Exceeded\w*|HCUTransaction\w*/.exec(String(e))?.[0] ?? String(e).slice(0, 300);
        rows.push(`settle ${n}, one transaction | reverts: ${why}`);
      }
      await f.testClient.revert({ id });
      await measure(`settle ${n}, step 1: fills`, await f.hidden.write.settleFills([batch]));
      await measure(`settle ${n}, step 2: balances`, await f.hidden.write.settleBalances([batch]));
    }
    console.log(['step | gas (local mock chain) | HCU | depth', ...rows].join('\n'));
  });
});
