# Day 1 checks: gas and HCU

Run on 18 Dec 2026 against BSC testnet (chain 97).

All six checks are done. Checks 5 and 6 were added on 20 Dec 2026. "Receipt" means a real transaction, linked in [JUDGES.md](JUDGES.md). "Simulated" means `eth_estimateGas` or `eth_simulateV1` against live chain 97 state. HCU figures come from the local FHE mock.

| #   | Check                         | Result                                                    |
| --- | ----------------------------- | --------------------------------------------------------- |
| 1   | Hello-FHE counter on chain 97 | **Pass.** Encrypted 40 + 2, user-decrypted 42             |
| 2   | Wrap USDCMock and MockWBNB    | **Pass.** Both wrapped balances decrypt correctly         |
| 3   | Gas and HCU                   | **Measured.** 16 orders do not fit in one full settlement |
| 4   | BNB/USD feed on chain 97      | **Found.** A live Chainlink feed                          |
| 5   | Encrypt inputs server-side    | **Pass.** Node encrypts with no wallet; proof accepted    |
| 6   | CI skeleton                   | **Added.** Build, lint, typecheck and tests on every push |

Reproduce with a funded testnet wallet in `.env`: `pnpm day1:counter`, `pnpm day1:wrap`, `pnpm day1:measure`.

## Fathom market: measured cost

Measured with the live vault and market (per-batch ladders, one order per address per side). Gas is from BSC testnet receipts, linked in [JUDGES.md](JUDGES.md): the end-to-end run of 2026-12-22 10:22 UTC and the larger batches of 2026-12-22 10:24 UTC and 2026-12-22 10:37 UTC. HCU is from the local FHE mock, because receipts do not report it (`pnpm test:hcu`).

| Step                                                   | Gas (testnet receipt) | HCU (mock) | Depth (mock) |
| ------------------------------------------------------ | --------------------- | ---------- | ------------ |
| deposit                                                | 691,733               | 748,032    | 369,000      |
| placeOrder (buy, first of the batch: fixes the ladder) | 961,666               | 1,791,064  | 1,629,000    |
| placeOrder (sell)                                      | 891,090               | 711,064    | 549,000      |
| cancelOrder                                            | 181,186               | 162,000    | 162,000      |
| settle 1 + 1                                           | 965,229               | 2,857,128  | 1,379,000    |
| settle 3 + 3                                           | 2,466,267             | 8,225,320  | 2,141,000    |
| settle 6 + 6                                           | 4,813,805             | 16,277,576 | 3,284,000    |
| withdraw                                               | 751,401               | 952,064    | 573,000      |

A full batch of 6 + 6 uses 81% of the 20M HCU transaction limit and 66% of the 5M depth limit, and it settled in one transaction on testnet. The cap stays at 6 orders per side.

### Limits of this version

- **Whole-dollar ticks.** The settlement price is a tick, in whole dollars, so cost = fill × price needs no encrypted division. The feed is rounded to the nearest $2 tick, so a fill can be up to $1 away from the feed.
- **Ladder per batch.** Ten $2 ticks span $18, centred on the feed when the batch's first order arrives. If the feed moves out of that range before settlement, `settle` reverts with `PriceOutsideLadder` and the batch's traders cancel to unlock their funds. The next batch gets a new ladder.
- **Price cap.** Prices go up to `PRICE_CAP` = $100,000, so one order is at most `MAX_SIZE` = 2^64 / 100,000, about 184 million base tokens at 6 decimals. No size × price product can overflow `euint64`.
- **Stale prices.** Opening a ladder and settling both reject a price older than 2 hours. Over 60 rounds read on 20 Dec, the feed's updates were 30 to 3,631 seconds apart (median 2,130), so a 1-hour limit would sometimes reject a working feed.

## Four.meme market: measured gas

From BSC testnet receipts of 24 Dec 2026 ([deployment.json](../evidence/data/fourmeme/deployment.json), [deposits.json](../evidence/data/fourmeme/deposits.json), [trades.json](../evidence/data/fourmeme/trades.json), [updates.json](../evidence/data/fourmeme/updates.json)). `pnpm verify` compares each with the chain.

| Step                                                | Gas              |
| --------------------------------------------------- | ---------------- |
| Deploy MemeWrapper                                  | 2,481,170        |
| Deploy MemePriceFeed                                | 857,450          |
| Deploy FathomVault                                  | 1,632,825        |
| Deploy FathomMemeMarket                             | 2,827,014        |
| List two tokens and the market, finalize            | 276,954          |
| Wrap FTMEME                                         | 374,222, 386,471 |
| Deposit                                             | 688,232–698,108  |
| `placeOrder`                                        | 939,036–991,017  |
| `settle`, 1 buy + 1 sell                            | 992,007          |
| `settle`, 2 buys + 1 sell, creator's fill is public | 1,422,686        |
| `update()` of the price feed                        | 84,453           |

## 1. fhEVM on chain 97

- `ZamaBscConfig` covers chain 97, and its addresses match the docs and have code on-chain.
- Zama's testnet relayer encrypted values for chain 97 with no API key.
- The on-chain verifier accepted a valid input proof and rejected a forged handle (revert data `0xb9688461`).

| Step (simulated)                    | Gas     |
| ----------------------------------- | ------- |
| Deploy FHECounter                   | 606,401 |
| `increment` with an encrypted input | 347,793 |

## 2. Tokens and wrappers

The registry, cUSDCMock and USDCMock addresses match the Zama docs. cUSDCMock wraps USDCMock 1:1 with 6 decimals, and `USDCMock.mint` is open to anyone.

| Step (simulated)         | Gas             |
| ------------------------ | --------------- |
| Mint / approve USDCMock  | 52,371 / 46,904 |
| Wrap to cUSDCMock        | 349,352         |
| Deploy MockWBNB          | 508,134         |
| Deploy cWBNBMock wrapper | 2,477,310       |
| Mint / approve MockWBNB  | 68,211 / 46,378 |
| Wrap to cWBNBMock        | 358,354         |

## 3. Matching cost

Limits read from `HCULimit` on chain 97: **20,000,000 HCU per transaction, 5,000,000 HCU depth**.

One encrypted comparison plus select: **107,032 HCU**, depth 107,000.

"Fills only" computes and stores each fill. "Full" also updates both encrypted balances. Gas is the settlement part only, on chain 97 (simulated). HCU is from the mock.

| Buys + sells | Fills only: gas          | HCU       | Depth     | Full: gas                      | HCU         | Depth     |
| ------------ | ------------------------ | --------- | --------- | ------------------------------ | ----------- | --------- |
| 1 + 1        | 332,187                  | 1,155,064 | 690,000   | 821,119                        | 2,857,192   | 1,379,000 |
| 2 + 2        | 654,384                  | 2,137,128 | 1,071,000 | 1,632,248                      | 5,541,384   | 1,760,000 |
| 4 + 4        | 1,298,782                | 4,101,256 | 1,833,000 | 3,254,614                      | 10,909,768  | 2,522,000 |
| 6 + 6        | 1,943,321                | 6,065,384 | 2,595,000 | 4,877,197                      | 16,278,152  | 3,284,000 |
| 7 + 7        | not probed               | 7,047,448 | 2,976,000 | not probed                     | 18,962,344  | 3,665,000 |
| 8 + 8        | 2,587,948                | 8,029,512 | 3,357,000 | **reverts, transaction limit** |             |           |
| 10 + 2       | 1,943,115                | 6,041,384 | 4,119,000 | 4,876,999                      | 16,254,152  | 4,808,000 |
| 11 + 4       | not probed               | 7,594,480 | 4,571,000 | not probed                     | **reverts** |           |
| 12 + 4       | 2,587,756                | 8,082,512 | 4,952,000 | **reverts, transaction limit** |             |           |
| 15 + 1       | **reverts, depth limit** |           |           | **reverts, transaction limit** |             |           |

Reproduce with `pnpm day1:probe` (chain 97) and `pnpm test` (HCU).

### Real receipts

| Transaction                                   | Gas                                                        |
| --------------------------------------------- | ---------------------------------------------------------- |
| Place a buy / sell with real encrypted inputs | 489,988 / 436,598                                          |
| One comparison + select                       | 165,646                                                    |
| 1 + 1 full settlement                         | 848,505                                                    |
| 2 + 2 fills only / full                       | 760,055 / 1,675,420                                        |
| 4 + 4 fills only / full                       | 1,442,961 / 3,273,686                                      |
| 8 + 8 fills only                              | 2,808,782                                                  |
| 8 + 8 full                                    | **reverts** in the pre-send simulation, so it was not sent |

These are whole-transaction figures, so they run higher than the settlement-only table above. Each batch's full settlement ran after its fills-only run on the same orders, so it overwrote existing fill slots; a first-time settlement would cost somewhat more.

### What this means for the design

1. **16 orders do not fit in one full settlement.** Either cap a batch at 12 orders, or split settlement: one transaction for fills, then one or more for balances. The split is not built or measured yet.
2. **Cap each side, not just the batch.** Time priority is a dependent chain that costs 381,000 depth per order. Without a cap, someone could place 13 or more small orders on one side and block the batch from ever settling. Enforce the cap when an order is placed. For fills only, 10 per side leaves headroom and 12 is within 1% of the depth limit. A full settlement is tighter: 6 + 6 uses 16,278,152 HCU and 7 + 7 uses 18,962,344, within about 5% of the transaction limit. **The MVP caps each side at 6.**
3. The benchmark uses a whole-dollar price. A price with cents needs an encrypted division by a plaintext (715,000 HCU each in Zama's table), or amounts scaled to avoid it.

## 4. Price feed

Chainlink BNB / USD, 8 decimals: [`0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526`](https://testnet.bscscan.com/address/0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526), listed on Chainlink's BNB Chain Testnet page.

It read **$438.43**, updated 18 Dec 15:22 UTC. The five rounds before that were 2 to 12 minutes apart. BNB does not need a mock feed, but the contract should reject stale prices.

The example ladder in PRD section 3.5 ($590 to $608) does not contain the current price. Centre the ladder on the feed.

## 5. Server-side encryption

The Zama SDK encrypts from Node with no browser and no wallet. `scripts/day1/probe.ts` builds the SDK with the `node()` relayer from `@zama-fhe/sdk/node` and a wallet client that has no account (`readOnlySdk()` in `scripts/lib/chain.ts`). It encrypted an input for a contract address and the testnet input verifier accepted the proof (simulated, 470,902 gas), while a forged handle was rejected. Every testnet script since then encrypts the same way.

So the "Place a demo order for me" button can stay. The proof is bound to one user address and one contract, so the server must place the order from its own wallet: the order belongs to the server, not the visitor.

## 6. CI

`.github/workflows/ci.yml` runs on every push and pull request: install with the locked versions, compile, lint, typecheck and `hardhat test` (unit, attack, reference and HCU tests on the FHE mock). Slither and the proof-table check are still to come.

## Versions and known issues

- `@fhevm/solidity` 0.14.9, `@fhevm/hardhat-plugin-v3` 0.14.2, `@zama-fhe/sdk` 3.9.2, Hardhat 3.25.0, solc 0.8.27.
- `@openzeppelin/confidential-contracts` 0.5.3 declares `@fhevm/solidity` 0.11.1 exactly as its peer. It compiles with 0.14.9 and wrapping passes in simulation, but OpenZeppelin does not declare support for that pair.
- Local decryption tests can fail with `CleartextErrorStartTimestampInFuture`: the plugin checks a decryption's start time against the latest local block, which only moves when a block is mined. The Fathom test helper moves the chain clock ahead and mines a block before each decryption, which fixes it.
- Some public RPCs drop old receipts (`bsc-testnet-rpc.publicnode.com` no longer returns the 18 Dec ones). `pnpm verify` uses BNB Chain's own endpoint for that reason.

## Sources

- Addresses: https://docs.zama.org/protocol/addresses/testnet/apps and https://docs.zama.org/protocol/addresses/testnet/core
- HCU limits and costs: https://docs.zama.org/protocol/solidity-guides/fhe-computation-costs/hcu and https://docs.zama.org/protocol/solidity-guides/fhe-computation-costs/costs
- Price feed: https://docs.chain.link/data-feeds/price-feeds/addresses?network=bnb-chain&networkType=testnet
