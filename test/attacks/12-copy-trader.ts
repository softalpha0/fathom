import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Hex } from 'viem';
import { isAddressEqual, parseEventLogs } from 'viem';

import { LADDER, deployFathom } from '../helpers/fathom.ts';
import { maxPrice } from '../reference/matcher.ts';
import { findPlain, type Haystack } from '../../scripts/lib/leaks.ts';

const TOP = maxPrice(LADDER);
const SIZE = 7_654_321n; // the whale's order, filled in full
const DEPOSIT = 9_876_543_210n; // the whale's quote deposit
const PRICE = 438n;

interface StructLog {
  storage?: Record<string, string>;
}

// PRD attack 12: an observer reads every public event, getter and storage slot of the vault and the market, and
// tries to recover a whale's fill and balance change.
void describe("Attack 12: copy-trader tracks a whale's fills", function () {
  void it('the fill and the balance change cannot be recovered; the address, its side and the price can', async function () {
    const f = await deployFathom();
    const [, whale, seller] = f.wallets;
    const hashes: Hex[] = [];
    await f.deposit(whale, 'quote', DEPOSIT);
    await f.deposit(seller, 'base', SIZE);
    hashes.push((await f.place(whale, true, SIZE, 9)).hash);
    hashes.push((await f.place(seller, false, SIZE, 0)).hash);
    const batch = await f.closeBatch();
    hashes.push(await f.market.write.settle([batch]));

    // Ground truth, decrypted by the whale itself.
    const cost = SIZE * PRICE;
    const locked = SIZE * TOP;
    assert.equal(await f.balanceOf(whale, 'base'), SIZE);
    assert.equal(await f.balanceOf(whale, 'quote'), DEPOSIT - cost);

    // 1. Every event either contract has emitted. (The local cleartext mock's own FHE executor events carry
    //    cleartext so it can compute; they are not Fathom's and do not exist in that form on BSC testnet, where
    //    scripts/attacks/run-testnet.ts reads every log of the transactions.)
    const logs = await f.publicClient.getLogs({ address: [f.vault.address, f.market.address], fromBlock: 0n });
    // 2. Every getter about the whale, its order and the batch.
    const ids = [0n, 1n];
    const getters = [
      ...(await Promise.all(ids.map((id) => f.market.read.orderHandles([id])))).flat(),
      ...(await Promise.all(ids.map(async (id) => JSON.stringify(await f.market.read.orderInfo([id]), big)))),
      JSON.stringify(await f.market.read.batchInfo([batch]), big),
      JSON.stringify(await f.market.read.batchLadder([batch]), big),
      ...(await Promise.all(
        (['base', 'quote'] as const).map((a) =>
          f.vault.read.balanceOf([whale.account.address, f.tokens[a].wrapper.address]),
        ),
      )),
    ];
    // 3. Every storage slot the transactions touched, read back from chain afterwards. A trace step does not name
    //    its contract, so each touched slot is read in both the vault and the market (a superset).
    const slots = new Map<Hex, Set<string>>();
    for (const hash of hashes) {
      const trace = (await f.conn.provider.request({
        method: 'debug_traceTransaction',
        params: [hash, { disableStorage: false }],
      })) as { structLogs: StructLog[] };
      for (const step of trace.structLogs)
        for (const k of Object.keys(step.storage ?? {})) {
          for (const a of [f.vault.address, f.market.address]) {
            if (!slots.has(a)) slots.set(a, new Set());
            slots.get(a)?.add(k);
          }
        }
    }
    const storage: Haystack[] = [];
    for (const [address, keys] of slots)
      for (const k of keys) {
        const slot: Hex = `0x${k.replace(/^0x/, '').padStart(64, '0')}`;
        const value = await f.publicClient.getStorageAt({ address, slot });
        if (value) storage.push({ where: `${address} slot ${slot}`, hex: value });
      }
    assert.ok(storage.length > 0, 'the trace exposed storage slots');

    const haystacks: Haystack[] = [
      ...logs.flatMap((l, i) => [{ where: `log ${i}`, hex: l.data + l.topics.join('') }]),
      ...getters.map((g, i) => ({ where: `getter ${i}`, hex: hexOf(g) })),
      ...storage,
    ];
    const hits = findPlain(haystacks, [
      { name: 'fill', value: SIZE, kind: 'uint64' },
      { name: 'quote paid', value: cost, kind: 'uint64' },
      { name: 'quote locked', value: locked, kind: 'uint64' },
      { name: 'quote refunded', value: locked - cost, kind: 'uint64' },
      { name: 'quote balance after', value: DEPOSIT - cost, kind: 'uint64' },
      { name: 'quote deposited', value: DEPOSIT, kind: 'uint64' },
    ]);
    assert.deepEqual(hits, []);

    // What the observer does learn. This list matches README "What still leaks".
    const events = parseEventLogs({ abi: [...f.market.abi, ...f.vault.abi], logs });
    const placed = events.filter((e) => e.eventName === 'OrderPlaced');
    const settled = events.find((e) => e.eventName === 'BatchSettled');
    const deposited = events.filter((e) => e.eventName === 'Deposited');
    const seen = {
      tookPart: placed.some((e) => isAddressEqual((e.args as { trader: Hex }).trader, whale.account.address)),
      side: placed.find((e) => isAddressEqual((e.args as { trader: Hex }).trader, whale.account.address))?.args,
      price: (settled?.args as { price: bigint } | undefined)?.price,
      depositedToken: deposited.map((e) => (e.args as { token: Hex }).token),
    };
    assert.equal(seen.tookPart, true);
    assert.equal((seen.side as { isBuy: boolean }).isBuy, true);
    assert.equal(seen.price, PRICE);
    assert.ok(seen.depositedToken.some((t) => isAddressEqual(t, f.tokens.quote.wrapper.address)));
  });
});

const big = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString(16).padStart(64, '0') : v);
// Getter results as text: handles as hex, numbers as 32-byte hex words (see big), so the same search applies.
const hexOf = (s: string) => s;
