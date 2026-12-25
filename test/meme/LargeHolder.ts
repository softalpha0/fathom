import assert from 'node:assert/strict';
import { it } from 'node:test';

import { getAddress, parseEventLogs, type Hex } from 'viem';

import { USD, deployMeme } from '../helpers/meme.ts';
import { maxPrice, memeLadderAt } from '../reference/matcher.ts';
import { decodePlaceOrder, findPlain, looksLikeHandle, type Haystack } from '../../scripts/lib/leaks.ts';

// A holder sells a large position: 7,777 units = 1,555,400,000 tokens, 15.6% of a supply of 10 billion. No other
// value in the test equals these numbers, so a match could only be a leak.
const HELD = 8_765n;
const SIZE = 7_777n;
const LIMIT = 13;

interface StructLog {
  storage?: Record<string, string>;
}
const hex = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString(16).padStart(64, '0') : v);

void it('Meme market attack: a mempool watcher and a copy-trader learn that a large holder sells, not how much', async function () {
  const f = await deployMeme();
  const [, , holder, buyer, other] = f.wallets;
  const chainId = await f.publicClient.getChainId();
  await f.deposit(holder, 'base', HELD);
  await f.deposit(buyer, 'quote', 100n * USD);
  await f.deposit(other, 'quote', 100n * USD);
  const ladder = memeLadderAt(await f.answer());
  assert.ok(ladder);

  // 1. The mempool watcher holds the transaction as broadcast.
  const sell = await f.place(holder, false, SIZE, LIMIT);
  const tx = await f.publicClient.getTransaction({ hash: sell.hash });
  const decoded = decodePlaceOrder(tx.input);
  assert.equal(decoded.isBuy, false, 'the side is public');
  assert.ok(looksLikeHandle(decoded.size, chainId) && looksLikeHandle(decoded.limit, chainId));
  // On this mock the input proof carries the cleartext, so only the calldata's own fields are searched here. On
  // BSC testnet the proof is a ciphertext with a zero-knowledge proof (test/attacks/11-mempool-watcher.ts).
  const pending: Haystack[] = [{ where: 'calldata: isBuy, size and limit', hex: tx.input.slice(0, 2 + 8 + 3 * 64) }];

  // 2. The copy-trader waits for the settlement, then reads every event, getter and touched storage slot.
  const buys = [await f.place(buyer, true, 5_000n, 40), await f.place(other, true, 6_000n, 40)];
  const batch = await f.closeBatch();
  const settled = await f.market.write.settle([batch]);
  const [, price] = await f.market.read.batchInfo([batch]);
  assert.equal(await f.fillOf(sell.id, holder), SIZE);
  assert.equal(await f.balanceOf(holder, 'base'), HELD - SIZE);

  const watched = [f.market.address, f.vault.address] as const;
  const logs = await f.publicClient.getLogs({ address: [...watched], fromBlock: 0n });
  const getters = [
    ...(await f.market.read.orderHandles([sell.id])),
    JSON.stringify(await f.market.read.orderInfo([sell.id]), hex),
    JSON.stringify(await f.market.read.batchInfo([batch]), hex),
    JSON.stringify(await f.market.read.batchLadder([batch]), hex),
    await f.vault.read.balanceOf([holder.account.address, f.tokens.base.wrapper.address]),
    await f.vault.read.balanceOf([holder.account.address, f.tokens.quote.wrapper.address]),
  ];
  const slots = new Set<string>();
  for (const hash of [sell.hash, settled]) {
    const trace = (await f.conn.provider.request({
      method: 'debug_traceTransaction',
      params: [hash, { disableStorage: false }],
    })) as { structLogs: StructLog[] };
    for (const step of trace.structLogs) for (const k of Object.keys(step.storage ?? {})) slots.add(k);
  }
  const storage: Haystack[] = [];
  // A trace step does not name its contract, so each slot is read in both.
  for (const address of watched)
    for (const k of slots) {
      const slot: Hex = `0x${k.replace(/^0x/, '').padStart(64, '0')}`;
      const value = await f.publicClient.getStorageAt({ address, slot });
      if (value) storage.push({ where: `${address} slot ${slot}`, hex: value });
    }
  assert.ok(storage.length > 0);
  const haystacks: Haystack[] = [
    ...pending,
    ...logs.map((l, i) => ({ where: `log ${i}`, hex: l.data + l.topics.map((t) => t.slice(2)).join('') })),
    ...getters.map((g, i) => ({ where: `getter ${i}`, hex: g })),
    ...storage,
  ];
  const top = maxPrice(ladder);
  const secrets = [
    { name: 'size and fill', value: SIZE },
    { name: 'units deposited', value: HELD },
    { name: 'units left', value: HELD - SIZE },
    { name: 'dollars received', value: SIZE * price },
    { name: 'second buyer fill', value: SIZE - 5_000n },
    { name: 'buy lock', value: 5_000n * top },
  ].map((s) => ({ ...s, kind: 'uint64' as const }));
  assert.deepEqual(findPlain(haystacks, secrets), []);
  assert.deepEqual(findPlain(pending, [{ name: 'limit', value: BigInt(LIMIT), kind: 'uint8' }]), []);
  // Positive control: the same search finds the settlement price, which is public.
  assert.ok(findPlain(haystacks, [{ name: 'price', value: price, kind: 'uint64' }]).length > 0);
  // The holder did not create the token, so no fill can be decrypted without a wallet, and no event says so.
  for (const { id } of [sell, ...buys]) await assert.rejects(f.decryptPublic(await f.fillHandle(id)));
  const events = parseEventLogs({ abi: f.market.abi, logs });
  assert.ok(!events.some((e) => e.eventName === 'CreatorFillPublic'));

  // What both of them do learn: the address, its side and the batch price.
  const placed = events.find((e) => e.eventName === 'OrderPlaced');
  assert.ok(placed);
  assert.equal(placed.args.trader, getAddress(holder.account.address));
  assert.equal(placed.args.isBuy, false);
  console.log(
    `meme attack: ${haystacks.length} public items searched; the sale of ${SIZE} units is in none of them. Public: the seller's address, its side, the price $${price}`,
  );
});
