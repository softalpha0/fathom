# The Four.meme market

**Holders trade privately. The creator's wallet can't.**

Ordinary traders' order sizes, limits and fills stay encrypted. When the wallet that created the token trades, its fills become public at settlement.

**Status, 24 Dec 2026:** live on BSC testnet, with its own finalized vault and two settled batches between our own wallets. Its page is `/meme` ([web/app/meme/page.tsx](../web/app/meme/page.tsx)), which reuses the Trade page's components. Nothing calls `update()` all the time yet, so the market is often paused, and the page then says so and why. The token is FTMEME, launched with OpenFour's official developer toolkit, on our own testnet fork. It has no value and is not a token on four.meme.

| Part                                                     | State                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| FTMEME, its OpenFour fork and its PancakeSwap V2 pool    | Live on BSC testnet ([launch.json](../evidence/data/fourmeme/launch.json), rechecked by `pnpm verify`)                   |
| Wrapper, price adapter, vault, meme market               | Live on BSC testnet ([deployment.json](../evidence/data/fourmeme/deployment.json)), rechecked by `pnpm verify`           |
| Two settled batches                                      | Live, between our own wallets ([trades.json](../evidence/data/fourmeme/trades.json))                                     |
| The same contracts against the real token, pool and feed | Checked on a local copy of testnet ([local-copy-check.json](../evidence/data/fourmeme/local-copy-check.json)); no orders |
| BNB price, pool and OpenFour contracts in the tests      | Mocks                                                                                                                    |

## What is private and what is public

| Data                                  | Ordinary trader                     | The token's creator wallet                  |
| ------------------------------------- | ----------------------------------- | ------------------------------------------- |
| Address, side and time of an order    | Public                              | Public                                      |
| Order size, limit, locked funds       | Trader only                         | Creator only, before and after settlement   |
| Fill                                  | Trader and the auditors they choose | **Public after settlement**, zero fills too |
| Vault balance                         | Trader and their auditors           | Creator and their auditors                  |
| Batch price, number of orders         | Public                              | Public                                      |
| Wrapping and unwrapping token amounts | Public, as ERC-20 transfers         | Public, as ERC-20 transfers                 |

### Limits, stated plainly

- **Another wallet.** The creator can move tokens to another wallet and trade from there. This rule doesn't stop that, and the fill is then private. What helps: that transfer is public, and so are the address and side of every Fathom order. A test shows this case.
- **Fathom does not prevent rug pulls.** It makes one known wallet's fills visible, and only for trades made on Fathom.
- **A public creator fill says something about the others.** Buys and sells in a batch add up to the same volume. If the creator is the only seller, the batch's total bought is public, and with one buyer that buyer's fill is too.
- **An insider can exit quietly.** Anyone who is not the creator wallet, a large early holder included, sells here without showing the amount. The side and the address still show.

## The link to OpenFour is enforced on chain

The market's constructor reverts unless all of these hold. Each has a test, in [test/meme/Market.ts](../test/meme/Market.ts):

| Check                                                                    | Error              |
| ------------------------------------------------------------------------ | ------------------ |
| `core.tokens(token).exists` is true and the token has a creator          | `NotOpenFourToken` |
| The token's OpenFour vault reports phase 3, Migrated                     | `NotGraduated`     |
| `token.migratedPools(pair)` is true for the pair the price adapter reads | `WrongPool`        |
| That pair is `getPair(token, WBNB)` on PancakeSwap's V2 factory          | `WrongPool`        |
| The price adapter prices this market's own wrapper                       | `WrongFeed`        |

The last pool check matters because `migratedPools` is true for several addresses and already before graduation. `creator` is read from OpenFour in the constructor and is immutable. The core's address is a constructor argument: anyone can check which core a deployed market uses with `core()`. Ours is our own fork.

## On BSC testnet

| Contract         | Address                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| MemeWrapper      | [`0x151Cfde71B489334CF23e8d8E0b82a40EFf31c89`](https://testnet.bscscan.com/address/0x151Cfde71B489334CF23e8d8E0b82a40EFf31c89) |
| MemePriceFeed    | [`0xEF480658023E2E4a9475Ed94465E361bd587EaA5`](https://testnet.bscscan.com/address/0xEF480658023E2E4a9475Ed94465E361bd587EaA5) |
| FathomVault      | [`0x300C98D37CAe5F2AC43db20bdE25dC9c30370c93`](https://testnet.bscscan.com/address/0x300C98D37CAe5F2AC43db20bdE25dC9c30370c93) |
| FathomMemeMarket | [`0x04360BD042C0aaaaD410A4d03b5953Ca303578D0`](https://testnet.bscscan.com/address/0x04360BD042C0aaaaD410A4d03b5953Ca303578D0) |

The vault is separate from the BNB market's and is finalized: it lists only the wrapper and cUSDCMock, only this market, and has no owner.

- **Batch 10, ordinary wallets.** One buy and one sell ([settlement](https://testnet.bscscan.com/tx/0xd86bbea5aa1342613748770c1c078a7e5e3d89cf41ea87f0f5d140197101bf20)). Neither fill is public.
- **Batch 11, the creator sells to two buyers** ([settlement](https://testnet.bscscan.com/tx/0xe92ed91ae1251b6642a239b3260c902fa8d7065970f2ef999a34dc02c9b9e717)). Zama's access list on chain marks the creator's fill as public. Each buyer's fill is readable by that buyer and by none of our other wallets.

**Not confirmed yet:** the fill amounts, and an actual decryption by anyone or refusal of a stranger. On 24 Dec, Zama's testnet relayer did not decrypt values created that day on BSC testnet, in Zama's own cUSDCMock token too. Older values still decrypted.

Both settled at $4,545 per 1,000,000 units, which is $0.000000022725 per token.

## What differs from FathomMarket.sol

`FathomVault.sol` is reused unchanged, as a new vault with its own `finalize()`. [`FathomMemeMarket.sol`](../contracts/meme/FathomMemeMarket.sol) is a copy of `FathomMarket.sol` with these changes, and nothing else:

1. The constructor checks above, and the immutable `creator`, `core` and `memecoin`.
2. In `_fill`, the creator's fill is passed to `FHE.makePubliclyDecryptable` and a `CreatorFillPublic` event is emitted. Size, limit and lock are not.
3. Each batch stores its own `tickSize` with its opening price. The tick is 1% of that price, rounded, at least 1. A later price move cannot change a ladder people have ordered on.
4. Every order needs a fresh price, not only the first of a batch.
5. `MIN_SIZE` = 10, `PRICE_CAP` = 1,000,000, 41 ticks (a constant).
6. The `base` and `feed` types are the meme wrapper and the price adapter.

## Units

FTMEME costs a tiny fraction of a cent, and encrypted amounts are 64-bit whole numbers. So one encrypted unit stands for 200,000 tokens (`rate()`), and the contract's price is in dollars per 1,000,000 units. These are internal: a page must show token amounts and token prices.

From [test/meme/Units.ts](../test/meme/Units.ts), with the launch pool and BNB at $462.59. Each case wraps 123,456,789.5 tokens, sells them and unwraps them on the buyer's side:

| Case              | Batch price per token | Tick   | Smallest order (2,000,000 tokens) |
| ----------------- | --------------------- | ------ | --------------------------------- |
| Launch price      | $2.2725e-8            | $45    | $0.045                            |
| After a 20x fall  | $1.1300e-9            | $2     | $0.0023                           |
| After a 100x rise | $2.2665e-6            | $4,533 | $4.53                             |

- **Rounding.** Wrapping takes whole units. The remainder, under 200,000 tokens, never leaves the wallet: 56,789.5 tokens in this test. The batch price is the feed rounded to a tick, at most half a tick away, which stayed under 0.6% in all three cases.
- **Range.** A ladder opens from $21 to $833,000 per 1,000,000 units. Outside that range orders are refused.
- **Overflow.** `MAX_SIZE` = 2^64 / `PRICE_CAP`, and no ladder goes above `PRICE_CAP`, so size × price always fits in 64 bits. A test fills an order of `MAX_SIZE` on the highest ladder.
- **A price that leaves its ladder** (about 20% either way before settlement) makes `settle` revert. Traders then cancel and get their funds back, as on the BNB market.

## The price

[`MemePriceFeed.sol`](../contracts/meme/MemePriceFeed.sol) has no owner and no setter. It gives the time-weighted average price (TWAP) of the token's PancakeSwap V2 pool in BNB, times Chainlink's BNB/USD price. The market treats cUSDCMock as one dollar.

- **`update()`** records the pool's cumulative price. Anyone can call it. A caller chooses only when, never a value, and a call within 5 minutes of the last one does nothing.
- **The window** runs from the newest observation at least 30 minutes old up to the current block. Calling more often cannot shorten it.
- **A quiet pool.** The pair adds to its cumulative price only when someone trades, so the adapter adds the time since the last trade itself. Tested with six hours without a trade.
- **Nobody calls `update()`.** Once the newest usable observation is over 60 minutes old, the feed reverts, so new orders and settlement stop. Cancelling still works. It never returns an old average.
- **After a gap,** one `update()` gives no price. It starts a new wait of 30 minutes, the gap never enters the average, and later calls by anyone move the start of the window on.
- **`updatedAt`** is the older of the last observation and the Chainlink update.
- **It reverts** on too little history, an empty pool, a zero price, or a BNB price that is not positive or is over 2 hours old.

Someone must call `update()` at least every 30 minutes for the market to work. A service for that is [written](MEME_SERVICE.md) but not running. Until then the market stops taking orders whenever we stop calling it.

### What moving the price costs

A flash loan has no effect: a trade in the current block has had no time yet. A price pushed to 2x for one second moved the average by 0.0475% in the test. But a longer push does move it. [twap-cost.ts](../evidence/fourmeme/twap-cost.ts) calculates the cost for a 30-minute window; a test checks its formula against the adapter.

| Dollar value of the pool's WBNB side | Push | Money needed, price held for 30 min | Lost if nobody trades back | Lost each time someone trades the pool back | Money needed to do it in one second |
| ------------------------------------ | ---- | ----------------------------------- | -------------------------- | ------------------------------------------- | ----------------------------------- |
| **$45.33 (our testnet pool)**        | +5%  | $1.12                               | $0.0056                    | $0.027                                      | $387                                |
|                                      | +10% | $2.21                               | $0.011                     | $0.10                                       | $565                                |
| $100,000                             | +5%  | $2,470                              | $12.35                     | $59.51                                      | $853,900                            |
|                                      | +10% | $4,881                              | $24.40                     | $227                                        | $1,245,000                          |
| $1,000,000                           | +5%  | $24,700                             | $123.50                    | $595                                        | $8,539,000                          |
|                                      | +10% | $48,810                             | $244                       | $2,271                                      | $12,450,000                         |

**On our testnet pool the price is cheap to move: about a dollar is enough for 5%.** Do not read anything into it as a market price.

Lowering the price quickly is harder: it cannot go below 0, so taking 5% off the average needs at least 90 seconds, and 10% needs 180.

For mainnet, pool size alone is not the whole answer. With nobody trading against the push, even a $1,000,000 side costs only the swap fees. What protects a large pool is that others trade the price back, and each time costs the attacker the amount in the table. Our judgement, not a measurement: we would not use this feed for a pool with less than about $1,000,000 on its WBNB side, nor for batches worth a large share of the pool. A trader's own limit is the other protection: an order never fills at a price worse than its limit.

We did not add a rule that stops settlement when the pool price is far from the average. It would let anyone block settlement by pushing the pool.

## Tests

`npx hardhat test test/meme/*.ts` (local, FHE mock).

| What                                                                                                   | File                                          |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Price adapter: both token orders, both overflows, quiet pool, gaps, spam calls, flash loan, cost model | [PriceFeed.ts](../test/meme/PriceFeed.ts)     |
| Constructor refusals, creator's public fill, stored ticks, stale price, extremes, overflow             | [Market.ts](../test/meme/Market.ts)           |
| Wrap to unwrap at three prices                                                                         | [Units.ts](../test/meme/Units.ts)             |
| A large holder sells: a mempool watcher and a copy-trader learn the side, not the size                 | [LargeHolder.ts](../test/meme/LargeHolder.ts) |
| Random batches against the plain-number reference matcher (`MEME_REF_BATCHES` sets how many)           | [Reference.ts](../test/meme/Reference.ts)     |
| The page: token amounts and prices, when it is paused, whether the service is running                  | [Page.ts](../test/meme/Page.ts)               |
| HCU of a full batch                                                                                    | [HCU.ts](../test/meme/HCU.ts)                 |

**Reference matcher.** 100 of 100 random batches gave exactly the fills and balances of the plain-number matcher: 553 fills, 166 above zero, 66 by the creator and publicly readable (`MEME_REF_BATCHES=100`, seed 20261220, run on 24 Dec 2026).

**Compute cost (mock).** A full 6 + 6 settlement with the creator on both sides uses 16,277,704 HCU of the 20,000,000 limit and a depth of 3,284,000 of 5,000,000. Real gas from testnet receipts is in [GAS.md](GAS.md#fourmeme-market-measured-gas).

## Credit

The token was launched with the scripts and contracts of [openfour-docs](https://github.com/four-meme-community/openfour-docs) (commit 079a45e). That repo has no licence file; its contract files carry MIT headers. We copied only the signatures in [IOpenFour.sol](../contracts/interfaces/IOpenFour.sol). Our own two-wallet script that bought the sale out is in [evidence/fourmeme/buy-ftmeme.js](../evidence/fourmeme/buy-ftmeme.js).
