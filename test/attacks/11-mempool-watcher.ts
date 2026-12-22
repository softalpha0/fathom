import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isAddressEqual } from 'viem';

import { LADDER, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';
import { decodePlaceOrder, findPlain, looksLikeHandle, type Haystack } from '../../scripts/lib/leaks.ts';

const TOP = maxPrice(LADDER);
// A size no other value in the test shares, so a match could only be a leak.
const SIZE = 7_654_321n;
const LIMIT = 7;

// PRD attack 11: a watcher reads a pending placeOrder transaction (calldata and logs) and the market's getters.
void describe('Attack 11: mempool watcher reads a pending order', function () {
  void it('size and limit appear only as ciphertext handles and an input proof, never as plain numbers', async function () {
    const f = await deployFathom();
    const [, alice] = f.wallets;
    await f.deposit(alice, 'quote', SIZE * TOP);
    const order = await f.place(alice, true, SIZE, LIMIT);

    // What a mempool watcher holds: the transaction as broadcast.
    const tx = await f.publicClient.getTransaction({ hash: order.hash });
    const decoded = decodePlaceOrder(tx.input);
    const chainId = await f.publicClient.getChainId();
    assert.equal(decoded.isBuy, true); // the side is public (README: What still leaks)
    assert.ok(looksLikeHandle(decoded.size, chainId), 'size is a ciphertext handle');
    assert.ok(looksLikeHandle(decoded.limit, chainId), 'limit is a ciphertext handle');
    assert.ok(decoded.inputProof.length > 2, 'an input proof is attached');

    // Then everything the transaction left in public: logs, and every getter for the order.
    const receipt = await f.publicClient.getTransactionReceipt({ hash: order.hash });
    const [trader, batch, isBuy, cancelled] = await f.market.read.orderInfo([order.id]);
    const handles = await f.market.read.orderHandles([order.id]);
    // Size, limit and lock are handles; the fill handle is empty until the batch settles.
    for (const h of handles.slice(0, 3))
      assert.ok(looksLikeHandle(h, chainId), `getter returns a handle, not a value: ${h}`);
    assert.equal(BigInt(handles[3]), 0n);
    assert.ok(isAddressEqual(trader, alice.account.address));
    assert.deepEqual([isBuy, cancelled], [true, false]);

    // On this local mock only, the input proof and the mock FHE executor's own events carry the cleartext (the
    // cleartext mock needs it to compute without real FHE). So here we search Fathom's calldata fields and Fathom's
    // logs. On BSC testnet the proof is a real ciphertext and ZK proof: scripts/attacks/run-testnet.ts searches
    // the whole raw calldata and every log of the transaction, with nothing left out.
    const fathom = [f.market.address, f.vault.address];
    const haystacks: Haystack[] = [
      { where: 'calldata: isBuy, size and limit fields', hex: tx.input.slice(0, 2 + 8 + 3 * 64) },
      ...receipt.logs
        .filter((l) => fathom.some((a) => isAddressEqual(a, l.address)))
        .flatMap((l, i) => [
          { where: `log ${i} data`, hex: l.data },
          ...l.topics.map((t, j) => ({ where: `log ${i} topic ${j}`, hex: t })),
        ]),
      { where: 'orderHandles', hex: handles.join('') },
      { where: 'orderInfo batch', hex: batch.toString(16) },
    ];
    const hits = findPlain(haystacks, [
      { name: 'size', value: SIZE, kind: 'uint64' },
      { name: 'limit', value: BigInt(LIMIT), kind: 'uint8' },
    ]);
    assert.deepEqual(hits, []);

    // Positive control: the same search does find a value that is in plain text (the trader address).
    const control = findPlain(haystacks, [{ name: 'trader', value: BigInt(alice.account.address), kind: 'uint64' }]);
    assert.ok(control.length > 0);
  });
});
