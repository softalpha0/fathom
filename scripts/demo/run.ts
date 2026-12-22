// pnpm demo:run: the 27 Dec milestone on BSC testnet, end to end, with real encrypted inputs.
// Deploy, register and finalise; Alice deposits cUSDCMock and Bob deposits cWBNBMock; a crossing buy and sell;
// settle; both traders decrypt their fills and balances, checked against the plain reference matcher; Alice places
// a buy in the next batch and cancels it; both withdraw. Every transaction is recorded in evidence/data/testnet/.
import type { Hex } from 'viem';

import { CUSDC_MOCK, CWBNB_MOCK, publicClient } from '../lib/chain.ts';
import { matchBatch, maxPrice, type RefOrder } from '../../test/reference/matcher.ts';
import {
  decrypt,
  deployFathom,
  ladderOf,
  deposit,
  freshBatch,
  NUM_TICKS,
  parties,
  placeOrder,
  read,
  settleWhenClosed,
  withdraw,
  writeJson,
  type Party,
} from './lib.ts';

const BUY = 10_000n; // 0.01 cWBNBMock (6 decimals)
const SELL = 4_000n; // 0.004 cWBNBMock
const CANCELLED = 5_000n;
const TOP_TICK = NUM_TICKS - 1;

const { alice, bob } = await parties();
const { vault, market } = await deployFathom(alice);

// Buys lock at the top tick of their batch's ladder, which the first order fixes. Deposit for the ladder the
// feed shows now, with $20 of room in case it moves before the orders go in.
const preview = maxPrice(await ladderOf(market, await read<bigint>(market, 'currentBatch')));
const aliceQuote = (BUY + CANCELLED) * (preview + 20n);
await deposit(alice, 'Alice', vault, 'quote', aliceQuote);
await deposit(bob, 'Bob', vault, 'base', SELL);

// Both orders must land in one batch.
const batch = await freshBatch(market, 120n);
const buy = await placeOrder(alice, 'Alice: place buy (size, limit encrypted)', market, true, BUY, TOP_TICK);
const sell = await placeOrder(bob, 'Bob: place sell (size, limit encrypted)', market, false, SELL, 0);
for (const o of [buy, sell]) {
  if (o.batch !== batch) throw new Error(`order ${o.id} landed in batch ${o.batch}, not ${batch}; run again`);
}

const { price } = await settleWhenClosed(alice, market, batch, `settle batch ${batch}`);
const ladder = await ladderOf(market, batch);

const fillOf = async (p: Party, id: bigint) =>
  decrypt(p, (await read<Hex[]>(market, 'orderHandles', [id]))[3], market.address);
const vaultBalance = async (p: Party, token: Hex) =>
  decrypt(p, await read<Hex>(vault, 'balanceOf', [p.account.address, token]), vault.address);

const got = {
  aliceFill: await fillOf(alice, buy.id),
  bobFill: await fillOf(bob, sell.id),
  aliceBase: await vaultBalance(alice, CWBNB_MOCK),
  aliceQuote: await vaultBalance(alice, CUSDC_MOCK),
  bobBase: await vaultBalance(bob, CWBNB_MOCK),
  bobQuote: await vaultBalance(bob, CUSDC_MOCK),
};

// The same batch through the plain reference matcher, at the price the market settled at.
const balances = new Map<string, bigint>([
  [`${alice.account.address}:quote`, aliceQuote],
  [`${bob.account.address}:base`, SELL],
]);
const orders: RefOrder[] = [
  { trader: alice.account.address, isBuy: true, size: BUY, tick: TOP_TICK },
  { trader: bob.account.address, isBuy: false, size: SELL, tick: 0 },
];
const ref = matchBatch(ladder, orders, price * 10n ** 8n, balances);
const want = {
  aliceFill: ref[0].fill,
  bobFill: ref[1].fill,
  aliceBase: balances.get(`${alice.account.address}:base`) ?? 0n,
  aliceQuote: balances.get(`${alice.account.address}:quote`) ?? 0n,
  bobBase: balances.get(`${bob.account.address}:base`) ?? 0n,
  bobQuote: balances.get(`${bob.account.address}:quote`) ?? 0n,
};
const matchesReference = (Object.keys(want) as (keyof typeof want)[]).every((k) => got[k] === want[k]);
console.log({ price, got, want, matchesReference });

// Alice places a buy in the next batch, which locks part of her quote balance, then cancels it.
const extra = await placeOrder(alice, 'Alice: place a buy in the next batch', market, true, CANCELLED, TOP_TICK);
const lockedForExtra = await decrypt(alice, (await read<Hex[]>(market, 'orderHandles', [extra.id]))[2], market.address);
const quoteWhileOpen = await vaultBalance(alice, CUSDC_MOCK);
await alice.send(market.address, market.abi, 'cancelOrder', [extra.id], 'Alice: cancel that buy');
const cancel = {
  batch: extra.batch,
  locked: lockedForExtra,
  quoteWhileOpen,
  quoteAfterCancel: await vaultBalance(alice, CUSDC_MOCK),
};

// Both take their proceeds out to their own confidential token balances.
const tokenBalance = async (p: Party, token: Hex) => {
  const h = await publicClient.readContract({
    address: token,
    abi: [
      {
        name: 'confidentialBalanceOf',
        type: 'function',
        stateMutability: 'view',
        inputs: [{ type: 'address' }],
        outputs: [{ type: 'bytes32' }],
      },
    ] as const,
    functionName: 'confidentialBalanceOf',
    args: [p.account.address],
  });
  return decrypt(p, h, token);
};
const bobTokenBefore = await tokenBalance(bob, CUSDC_MOCK);
const aliceTokenBefore = await tokenBalance(alice, CWBNB_MOCK);
await withdraw(bob, 'Bob', vault, 'quote', got.bobQuote);
await withdraw(alice, 'Alice', vault, 'base', got.aliceBase);
const withdrawn = {
  bobQuote: (await tokenBalance(bob, CUSDC_MOCK)) - bobTokenBefore,
  aliceBase: (await tokenBalance(alice, CWBNB_MOCK)) - aliceTokenBefore,
  bobVaultQuoteAfter: await vaultBalance(bob, CUSDC_MOCK),
  aliceVaultBaseAfter: await vaultBalance(alice, CWBNB_MOCK),
};
const checks = {
  matchesReference,
  cancelUnlocked:
    cancel.locked > 0n &&
    cancel.quoteWhileOpen === got.aliceQuote - cancel.locked &&
    cancel.quoteAfterCancel === got.aliceQuote,
  bobWithdrewProceeds: withdrawn.bobQuote === got.bobQuote && withdrawn.bobVaultQuoteAfter === 0n,
  aliceWithdrewFill: withdrawn.aliceBase === got.aliceBase && withdrawn.aliceVaultBaseAfter === 0n,
};
console.log({ cancel, withdrawn, checks });

const runAt = new Date().toISOString();
writeJson(`evidence/data/testnet/demo-run-${runAt.slice(0, 10)}.json`, {
  chainId: 97,
  runAt,
  script: 'scripts/demo/run.ts',
  contracts: { FathomVault: vault.address, FathomMarket: market.address },
  ladder,
  alice: alice.account.address,
  bob: bob.account.address,
  batch,
  settledPrice: price,
  orders: {
    aliceBuy: { id: buy.id, size: BUY, limitTick: TOP_TICK },
    bobSell: { id: sell.id, size: SELL, limitTick: 0 },
    aliceCancelled: { id: extra.id, batch: extra.batch, size: CANCELLED, limitTick: TOP_TICK },
  },
  decrypted: got,
  reference: want,
  cancel,
  withdrawn,
  checks,
  txs: [...alice.log, ...bob.log].sort((a, b) => Number(BigInt(a.block) - BigInt(b.block))),
});
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
