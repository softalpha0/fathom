# Cost test: hiding the side of an order

**A test, not a feature.** Local FHE mock only, 25 Dec 2026. Nothing here is deployed, and the live market still shows whether an order is a buy or a sell.

[HiddenSideMarket.sol](../contracts/experiments/HiddenSideMarket.sol) keeps Fathom's vault, price rule and time priority, and encrypts the side. Every order locks an encrypted amount of both tokens, one of which is zero. Settlement treats every order as a possible buy and a possible sell.

## Cost

Limits per transaction: 20,000,000 HCU and 5,000,000 depth. Gas is from the local mock, which also stores plain values, so real gas would be lower. The mock enforces the HCU limits.

| Step                             | Gas (mock) | HCU        | % of limit | Depth     | % of limit |
| -------------------------------- | ---------- | ---------- | ---------- | --------- | ---------- |
| Place a buy                      | 2,474,884  | 2,438,064  | 12.2%      | 1,684,000 | 33.7%      |
| Place a sell                     | 2,395,248  | 2,438,064  | 12.2%      | 1,684,000 | 33.7%      |
| Settle 4                         | 5,175,898  | 8,801,032  | 44.0%      | 2,684,000 | 53.7%      |
| Settle 6                         | 7,551,203  | 13,115,032 | 65.6%      | 3,446,000 | 68.9%      |
| **Settle 8**                     | 10,045,894 | 17,429,032 | **87.1%**  | 4,208,000 | **84.2%**  |
| Settle 10                        |            | reverts    | over       |           |            |
| Settle 12                        |            | reverts    | over       |           |            |
| Settle 10 in two steps: fills    | 6,938,034  | 9,993,032  | 50.0%      | 4,119,000 | 82.4%      |
| Settle 10 in two steps: balances | 5,875,961  | 11,750,000 | 58.8%      | 851,000   | 17.0%      |
| Settle 12 in two steps: fills    | 8,244,044  | 12,111,032 | 60.6%      | 4,958,000 | **99.2%**  |
| Settle 12 in two steps: balances | 6,982,664  | 14,100,000 | 70.5%      | 851,000   | 17.0%      |

For comparison, in the same mock the live design uses 1,791,064 HCU to place a buy, 711,064 to place a sell, and 16,277,576 to settle 12 orders (6 + 6).

**The largest batch inside our budget of 18,000,000 HCU and 4,500,000 depth is 8 orders in one transaction, or 10 in two.** The live design settles 12 in one.

## Correctness

- 16 random batches (seeds 20261225 and 7, 8 each) equal the [plain-number matcher](../test/reference/matcher.ts): 101 orders compared, 59 of them with a fill. They include cancelled orders, sizes below the minimum, sizes above the limit and traders holding only one token.
- After each batch, all vault balances add up to all deposits.

## What an observer sees

A buy and a sell have the same events, calldata length, HCU and depth when placed and when cancelled. So do two settlements with opposite mixes of sides. The stored side, locks and sizes are handles that only the trader can decrypt. An order with nothing to lock is accepted and locks zero, so a revert never shows the side.

The gas differs in the mock: a trace shows that it comes from the mock's own `CleartextDB`, which the real network does not have, apart from a few gas for zero bytes in the calldata. This is not measured on the real network.

## What still gives the side away

1. **Depositing one token.** `Deposited` names the token. Someone who has only ever deposited cUSDCMock can only be buying. A token never held also has an empty balance, which anyone can read.
2. **Withdrawing afterwards.** `Withdrawn` names the token too. Deposit one, trade, withdraw the other: the side is clear.
3. **The wrapping.** Turning ERC-20 tokens into confidential ones is public, with the amount.
4. **Your own fill.** A trader alone in a batch with one other order learns that the other order was on the opposite side if their own order fills.
5. **Auditors.** They see the fills, so they see the side.
6. **A bot that answers the other side.** Ours reads the public side to choose its order. It could no longer do that. It would have to place both a buy and a sell every time.

To close 1 and 2, traders must hold both tokens before they trade, or a deposit must also hide which token it moves.

## What a real version would need

- A new market and a new vault, because the live vault is finalised and accepts no new market. Traders would have to deposit again.
- The bot placing both sides, which uses 2 of the 8 places and leaves 6 for traders. The test allows one order per address in each batch, so the bot would need two wallets or a second order.
- A limit on the whole batch, because a limit per side would show the side. Then 8 cheap orders could fill a batch.
- Changes to the site, `pnpm verify`, the attack suite, the testnet matcher run and every page that says the side is public.

## Reproduce

```
npx hardhat test test/hidden-side/Cost.ts
npx hardhat test test/hidden-side/Leaks.ts
npx hardhat test test/hidden-side/Reference.ts                     # HIDDEN_SEED=7 for the second run
```
