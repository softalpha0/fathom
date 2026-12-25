import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseAbi } from 'viem';

import { LADDER } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';
import { deployHidden } from './helper.ts';

const UNIT = 1_000_000n;
type Hash = `0x${string}`;
type Setup = Awaited<ReturnType<typeof deployHidden>>;

/** What an observer can compare between two transactions: who logged what, how much, and the FHE work done. */
async function shape(f: Setup, hash: Hash) {
  const r = await f.publicClient.getTransactionReceipt({ hash });
  const tx = await f.publicClient.getTransaction({ hash });
  const { globalHCU, maxHCUDepth } = await f.fhevm.computeTransactionHCU(hash);
  return {
    gas: r.gasUsed,
    same: {
      status: r.status,
      logs: r.logs.map((l) => `${l.address} ${l.topics[0]} ${l.topics.length} ${l.data.length}`),
      calldataLength: tx.input.length,
      hcu: `${globalHCU} ${maxHCUDepth}`,
    },
  };
}

interface Step {
  op: string;
  gas: number;
  gasCost: number;
  depth: number;
  stack: string[];
}
/** Gas spent on storage, per contract: the only gas that can depend on a stored value. */
async function storageGas(f: Setup, hash: Hash) {
  const { to } = await f.publicClient.getTransaction({ hash });
  assert.ok(to);
  const trace = (await f.publicClient.request({
    method: 'debug_traceTransaction',
    params: [hash, { disableMemory: true, disableStorage: true }],
  } as never)) as unknown as { structLogs: Step[] };
  const owner: Hash[] = []; // whose storage is in use, by call depth
  owner[trace.structLogs[0].depth] = to.toLowerCase() as Hash;
  const out = new Map<Hash, number>();
  for (const [i, s] of trace.structLogs.entries()) {
    const next = trace.structLogs.at(i + 1);
    if (next && next.depth > s.depth) {
      const target = `0x${s.stack[s.stack.length - 2].replace('0x', '').padStart(64, '0').slice(24)}`;
      owner[next.depth] = s.op === 'DELEGATECALL' ? owner[s.depth] : (target.toLowerCase() as Hash);
    }
    if (s.op === 'SSTORE') out.set(owner[s.depth], (out.get(owner[s.depth]) ?? 0) + s.gasCost);
  }
  return out;
}

/**
 * The local mock also stores each plain value on chain, in its own CleartextDB contract, and storing a zero costs
 * less gas. The real network has no such contract. So every other contract must spend the same on storage, and the
 * whole gas difference must come from that one, give or take the zero bytes in the calldata.
 */
async function sameOutsideMock(f: Setup, one: Hash, two: Hash) {
  const [a, b] = [await storageGas(f, one), await storageGas(f, two)];
  assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort(), 'the same contracts write');
  let mock = 0;
  for (const [address, gas] of a) {
    const difference = gas - (b.get(address) ?? 0);
    if (difference === 0) continue;
    const name = await f.publicClient.readContract({
      address,
      abi: parseAbi(['function getVersion() view returns (string)']),
      functionName: 'getVersion',
    });
    assert.match(name, /^CleartextDB /, `${name} spends ${difference} more gas on one side`);
    mock += difference;
  }
  const gas = async (hash: Hash) => Number((await f.publicClient.getTransactionReceipt({ hash })).gasUsed);
  const rest = (await gas(one)) - (await gas(two)) - mock;
  assert.ok(Math.abs(rest) < 1_000, `${rest} gas is not explained`);
  console.log(`gas difference: ${mock} in the mock's CleartextDB, ${rest} elsewhere`);
}

void describe('Hidden side: what an observer sees (mock)', function () {
  void it('a buy and a sell look the same when placed, cancelled and settled', async function () {
    const f = await deployHidden();
    const [, a, b, c, d, outsider] = f.wallets;
    for (const t of [a, b, c, d]) {
      await f.deposit(t, 'quote', 20n * UNIT * maxPrice(LADDER));
      await f.deposit(t, 'base', 20n * UNIT);
    }
    await f.closeHidden();
    await f.placeHidden(c, true, UNIT, 9); // the first order of a batch also sets its ladder
    const buy = await f.placeHidden(a, true, 2n * UNIT, 9);
    const sell = await f.placeHidden(b, false, UNIT, 0);
    const [x, y] = [await shape(f, buy.hash), await shape(f, sell.hash)];
    assert.deepEqual(x.same, y.same);
    console.log(`place: gas ${x.gas} (buy), ${y.gas} (sell)`);
    await sameOutsideMock(f, buy.hash, sell.hash);

    const orders = [await f.hidden.read.order([buy.id]), await f.hidden.read.order([sell.id])];
    for (const [i, o] of orders.entries()) {
      const { isBuy, limit, lockedQuote, lockedBase, buySize, sellSize } = o;
      const handles = [isBuy, limit, lockedQuote, lockedBase, buySize, sellSize];
      assert.equal(new Set(handles).size, handles.length, 'every stored value has its own handle');
      assert.ok(
        handles.every((h) => BigInt(h) !== 0n),
        'none is left empty',
      );
      const owner = [a, b][i];
      const locked = [lockedQuote, lockedBase];
      const values = [];
      for (const h of locked) values.push(await f.decrypt64(h, f.hidden.address, owner));
      assert.deepEqual(values, i === 0 ? [2n * UNIT * maxPrice(LADDER), 0n] : [0n, UNIT]);
      for (const h of [lockedQuote, lockedBase, buySize, sellSize])
        for (const who of [outsider, [b, a][i]]) await assert.rejects(f.decrypt64(h, f.hidden.address, who));
      for (const who of [outsider, [b, a][i]])
        await assert.rejects(
          f.fhevm.helpers.decryptBool({
            ebool: isBuy,
            contractAddress: f.hidden.address,
            userAddress: who.account.address,
          }),
        );
    }

    const snap = await f.testClient.snapshot();
    const cancels = [];
    for (const [w, o] of [
      [a, buy],
      [b, sell],
    ] as const)
      cancels.push((await shape(f, await f.hidden.write.cancelOrder([o.id], { account: w.account }))).same);
    assert.deepEqual(cancels[0], cancels[1]);
    await f.testClient.revert({ id: snap });

    // Two batches of the same size with opposite mixes of sides must settle with the same trace.
    const settled = [];
    const hashes: Hash[] = [];
    for (const sides of [
      [true, true, true],
      [false, false, true],
    ]) {
      await f.closeHidden();
      for (const [i, s] of sides.entries()) await f.placeHidden([a, b, d][i], s, UNIT, s ? 9 : 0);
      hashes.push(await f.hidden.write.settle([await f.closeHidden()]));
      settled.push(await shape(f, hashes[hashes.length - 1]));
    }
    assert.deepEqual(settled[0].same, settled[1].same);
    await sameOutsideMock(f, hashes[0], hashes[1]);
    console.log(`settle 3: gas ${settled[0].gas} (3 buys), ${settled[1].gas} (1 buy, 2 sells)`);
  });

  void it('no order reverts because of its side: with nothing to lock it is accepted and locks zero', async function () {
    const f = await deployHidden();
    const [, onlyQuote, onlyBase] = f.wallets;
    await f.deposit(onlyQuote, 'quote', 5n * UNIT * maxPrice(LADDER));
    await f.deposit(onlyBase, 'base', 5n * UNIT);
    await f.closeHidden();
    for (const [w, isBuy] of [
      [onlyQuote, false],
      [onlyBase, true],
    ] as const) {
      const { id } = await f.placeHidden(w, isBuy, UNIT, 5);
      const o = await f.hidden.read.order([id]);
      assert.equal(await f.decrypt64(o.lockedQuote, f.hidden.address, w), 0n);
      assert.equal(await f.decrypt64(o.lockedBase, f.hidden.address, w), 0n);
    }
    await f.hidden.write.settle([await f.closeHidden()]);
  });

  void it('STILL LEAKS: the deposits name the token, and an unused token has an empty balance', async function () {
    const f = await deployHidden();
    const [, t] = f.wallets;
    const hash = await f.deposit(t, 'quote', 5n * UNIT * maxPrice(LADDER));
    const logs = await f.vault.getEvents.Deposited({ trader: t.account.address }, { fromBlock: 0n });
    assert.deepEqual(
      logs.map((l) => [l.transactionHash, l.args.token?.toLowerCase()]),
      [[hash, f.tokens.quote.wrapper.address.toLowerCase()]],
    );
    const handle = await f.vault.read.balanceOf([t.account.address, f.tokens.base.wrapper.address]);
    assert.equal(BigInt(handle), 0n, 'anyone can see that this trader has never held the base token');
  });
});
