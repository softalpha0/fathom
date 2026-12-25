# The Four.meme market

**Holders trade privately. The creator's wallet can't.**

Ordinary traders' order sizes, limits and fills stay encrypted. When the wallet that created the token trades, its fills become public at settlement.

**All 131 victims in our 24-hour scan of sandwich attacks were trading a token other than BNB, a stablecoin, ETH or BTCB.** The scan covers PancakeSwap V2 only, from 21 Dec 2026 14:19 to 22 Dec 2026 14:19 UTC, blocks 140655652 to 140847572. [What that number does and doesn't show](#the-number-at-the-top).

**Status, 24 Dec 2026:** live on BSC testnet, with its own finalized vault and two settled batches between our own wallets. Its page is `/meme` ([web/app/meme/page.tsx](../web/app/meme/page.tsx)), which reuses the Trade page's components. Nothing calls `update()` all the time yet, so the market is often paused, and the page then says so and why. The token is FTMEME, launched with OpenFour's official developer toolkit, on our own testnet fork. It has no value and is not a token on four.meme.

| Part                                                     | State                                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| FTMEME, its OpenFour fork and its PancakeSwap V2 pool    | Live on BSC testnet ([launch.json](../evidence/data/fourmeme/launch.json), rechecked by `pnpm verify`)                   |
| Wrapper, price adapter, vault, meme market               | Live on BSC testnet ([deployment.json](../evidence/data/fourmeme/deployment.json)), rechecked by `pnpm verify`           |
| Two settled batches                                      | Live, between our own wallets ([trades.json](../evidence/data/fourmeme/trades.json))                                     |
| The same contracts against the real token, pool and feed | Checked on a local copy of testnet ([local-copy-check.json](../evidence/data/fourmeme/local-copy-check.json)); no orders |
| BNB price, pool and OpenFour contracts in the tests      | Mocks                                                                                                                    |

## Who it is for

**Someone holding a large amount of a token that trades in one small pool.** On a public exchange, their swap shows the token, the direction, the amount and the worst price they accept, before it is final. A bot can trade just ahead of it, and anyone can follow a known wallet. On Fathom the size and the price limit are encrypted, and stay so after the trade.

**Everyone else who holds that token** has the opposite worry: the wallet that created it selling without anyone noticing. So this market treats that one wallet differently, and publishes its fills.

- **For Four.meme:** OpenFour records who created each token and where it trades after graduation. The market reads both on chain instead of asking us. On testnet, the OpenFour contracts it reads are our own fork.
- **For BNB Chain:** its own Privacy Whitepaper lists order intent, size and timing as sensitive in trading. The quotes and links are in the [README](../README.md#why-bnb-chain). Neither BNB Chain nor Four.meme endorses Fathom.

### The number at the top

[sandwich-tokens.ts](../evidence/fourmeme/sandwich-tokens.ts) counts it from the [recorded scan](../evidence/fixtures/sandwiches.json), and `pnpm verify` recomputes it. The result, with every token, is in [sandwich-tokens.json](../evidence/data/fourmeme/sandwich-tokens.json).

| Question                                                          | Answer                                                                  |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Victims trading a token other than BNB, a stablecoin, ETH or BTCB | **131 of 131**, in 46 different tokens                                  |
| Victims who were buying that token                                | 130 of 131                                                              |
| Excluded tokens, by address                                       | WBNB, ETH, BTCB, USDT, USDC, BUSD, DAI, FDUSD, USD1, USDe, TUSD, lisUSD |
| A second test, by price: tokens between $0.90 and $1.10           | None. The highest price was $4.03, so none is BNB, ETH or BTCB either   |
| Does it agree with the README's number?                           | Yes: the same 131 are the ones outside PancakeSwap's default list       |
| Zero-loss cases, kept apart                                       | 11, all in such tokens too                                              |

The two numbers are not independent. PancakeSwap's default list already contains WBNB, ETH, BTCB, USDT, USDC, BUSD and DAI, so a token outside it cannot be one of those.

What it doesn't show:

- **It is one day on one exchange.** Trades on PancakeSwap V3 and elsewhere are not in it, nor are pools without a WBNB or stablecoin side.
- **It says nothing about where those tokens were launched.** We did not check, and don't claim they came from Four.meme.
- **It is not a rate.** We did not count how many trades in these tokens were left alone.
- **The losses were small:** $4.29 on average, $562.31 in total. Four tokens account for 48 of the 131 cases.

## How it works

1. A token graduates from OpenFour's bonding curve to its PancakeSwap V2 pool.
2. A holder wraps tokens ([MemeWrapper](../contracts/meme/MemeWrapper.sol)) and deposits them in the vault ([FathomVault](../contracts/FathomVault.sol)). The amount wrapped is public; the balance after that is encrypted.
3. They place an order. The browser encrypts the size and the limit first.
4. After 5 minutes the batch closes, and anyone can settle it, once. The market ([FathomMemeMarket](../contracts/meme/FathomMemeMarket.sol)) matches the encrypted orders at one price from [MemePriceFeed](../contracts/meme/MemePriceFeed.sol).
5. Each trader can decrypt their own fill. If the trader is the creator's wallet, the settlement also marks that fill as readable by anyone. The amount itself then comes from Zama's public decryption.

The price comes from the pool and Chainlink, never from the orders. So total demand and supply are not published ([why](../README.md#how-it-works)).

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

### Ways to misuse it

- **The creator sells through a second wallet, or through friends.** Not stopped. Holders should watch transfers out of the creator's wallet, which are public.
- **An early holder leaves quietly.** Not stopped, and Fathom makes it easier than a public pool does: others see a sell order from that address, not its size.
- **Someone pushes the price before a settlement.** Possible, and cheap in a small pool. [The costs are below](#what-moving-the-price-costs).
- **Someone fills a batch with tiny orders.** A batch takes 6 orders per side. A wallet can place one per side, but one person can use several wallets. The others wait 5 minutes for the next batch.
- **Someone probes for other people's limits with small orders.** An order below 2,000,000 tokens counts as zero, so each probe needs at least that much and a fill at the batch price.

### Check it yourself

`pnpm verify` needs no key and checks all of this on BSC testnet. By hand, through any BSC testnet RPC:

- `creator()`, `core()` and `memecoin()` on the market say whose fills become public, and where that was read from.
- `finalized()` on the vault is true and `owner()` is the zero address, so nobody can add another market or token.
- For a fill's handle, from `orderHandles(orderId)`, Zama's access contract answers `isAllowedForDecryption(handle)`: true for the creator's fill, false for everyone else's.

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

**The fills, decrypted on 25 Dec 2026.** All five, and every vault balance after them, equal the plain-number reference matcher:

| Batch | Order | Trader           | Side | Fill (FTMEME) | Who can read it  |
| ----- | ----- | ---------------- | ---- | ------------- | ---------------- |
| 10    | 0     | Our wallet (Bob) | Buy  | 1,000,000,000 | That trader only |
| 10    | 1     | Our wallet       | Sell | 1,000,000,000 | That trader only |
| 11    | 2     | **The creator**  | Sell | 600,000,000   | **Anyone**       |
| 11    | 3     | Our wallet (Bob) | Buy  | 400,000,000   | That trader only |
| 11    | 4     | Our wallet       | Buy  | 200,000,000   | That trader only |

- **The creator's fill** was decrypted with no wallet at all, and Zama's contract on chain accepts the signatures on that value. `pnpm verify` checks them again. The creator's size, limit and locked amount are not public.
- **The other four** were refused to a wallet that took no part, and the two buyers' fills were refused to the creator too. Their amounts are recorded by us: only those wallets can read them.
- **It took a day.** On 24 Dec, Zama's testnet did not decrypt values created that day. On 25 Dec it did.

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

Someone must call `update()` at least every 30 minutes for the market to work. A service for that is [written and has its own funded wallet](MEME_SERVICE.md), but it is not running yet. Until then the market stops taking orders whenever we stop calling it.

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

## Prior work, and what is different here

- **Commit-reveal launches** hide a bid until a reveal step, and then everyone can read it. Here an ordinary trader's size, limit and fill are not revealed after the trade either.
- **Private transaction relays** keep a swap out of public view until it is in a block. The amount is public from then on.
- **Batch auctions** give everyone in a batch one price, so being first in the batch gets nobody a better one. Fathom does that too, on encrypted orders.
- **What this market adds** is one rule for one wallet: the token's creator, read on chain from OpenFour, trades with public fills while everyone else's stay encrypted.

## Known limitations

- **Testnet only.** The token has no value. Zama is on BSC testnet and [plans mainnet for Q1 2027](https://www.zama.org/post/zama-is-now-multichain-bringing-confidentiality-to-the-bnb-chain-ecosystem).
- **Only tokens that graduated to a PancakeSwap V2 pool,** through an OpenFour core. Not a token still on the bonding curve: that price can be moved inside one transaction.
- **It needs regular `update()` calls** and someone on the other side. Nothing runs all the time yet, so it is often paused.
- **Our pool is tiny,** about $45 on its BNB side, so its price is easy to move.
- **The creator rule covers one address.** It is fixed when the market is deployed, and does not follow a later change of creator.
- **Decryption depends on Zama's testnet.** On 24 Dec it did not decrypt that day's values for hours; on 25 Dec they decrypted. Orders and settlement carried on.
- **No outside audit.**

## Next milestone, not built: a market at graduation

Today we deploy each market by hand. The next step is a factory contract that anyone can call once a token has graduated. It would deploy the wrapper, the price adapter, a vault and the market, and finalize the vault. OpenFour's core address would be fixed in the factory. The constructor checks above already refuse a token that isn't from OpenFour, hasn't graduated or has the wrong pool, so the caller would not need to be trusted.

Still to solve: choosing `rate()` for each token's supply and price; how many transactions the deployment needs; a minimum pool size, because a small pool's price is cheap to move; and who pays for `update()`. The first price needs at least 30 minutes of history. If OpenFour called the factory itself at graduation, the market would open without anyone asking. That needs Four.meme's agreement, and we have not asked for it.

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

## Licences and credit

The repo's [LICENSE](../LICENSE) is BSD 3-Clause Clear and comes with Zama's Hardhat template. Fathom's own contract files carry MIT headers.

The token was launched with the scripts and contracts of [openfour-docs](https://github.com/four-meme-community/openfour-docs) (commit 079a45e). That repo has no licence file; its contract files carry MIT headers. We copied only the signatures in [IOpenFour.sol](../contracts/interfaces/IOpenFour.sol). Our own two-wallet script that bought the sale out is in [evidence/fourmeme/buy-ftmeme.js](../evidence/fourmeme/buy-ftmeme.js).
