# Slither

CI runs [Slither](https://github.com/crytic/slither) 0.11.3 (pinned) on `contracts/FathomMarket.sol`, which compiles the vault with it. Settings are in [`slither.config.json`](../slither.config.json); dependencies in `node_modules` are not analysed. The step fails on any **high** finding that is not in the triage database [`slither.db.json`](../slither.db.json).

```
pnpm slither        # slither contracts/FathomMarket.sol --fail-high
```

The triage database holds one finding, by its Slither id. Every other finding stays live: a new high finding fails CI.

## Result (Slither 0.11.3, solc 0.8.27, 2026-12-22)

| Impact | Findings | Status                               |
| ------ | -------- | ------------------------------------ |
| High   | 1        | False positive, triaged below        |
| Medium | 25       | Explained below; none needs a change |
| Low    | 10       | Explained below                      |

### High: `uninitialized-state` on `FathomVault._auditors` (false positive)

Slither reports that the mapping `_auditors` is never written. It is written, through a storage pointer:

```solidity
address[] storage list = _auditors[msg.sender];
...
list.push(auditor);          // grantAuditor
list[i] = list[list.length - 1]; list.pop();   // revokeAuditor
```

Slither does not follow writes made through a `storage` reference. The writes are tested: `test/FathomVault.ts` ("an auditor reads balances while granted, and not values written after a revoke"), [`test/attacks/10-auditor-withdraw.ts`](../test/attacks/10-auditor-withdraw.ts) on the mock, and attack 10 on BSC testnet, where a granted auditor decrypts a balance and, after `revokeAuditor`, is refused the next one (`evidence/data/testnet/attacks-*.json`).

Rewriting the lines only to quiet the tool would change the source of the live, finalised vault without changing its behaviour, so the finding is triaged instead.

### Medium

- **`unused-return` (22): `FHE.allow`, `FHE.allowThis`, `FHE.allowTransient`.** These return the handle they were given, so calls can be chained. The ACL grant is the side effect; the return value carries nothing new.
- **`unused-return`: `IERC7984.confidentialTransfer` in `withdraw`.** The vault sends at most the trader's own balance, which it holds in full, so the transfer moves the whole amount. Attack 4 on testnet checks that a withdraw of locked funds moves nothing.
- **`unused-return`: `feed.latestRoundData()`.** Only `answer` and `updatedAt` are used; the round ids are not needed.
- **`divide-before-multiply` in `_centredBase`.** Intended: the feed is rounded to the nearest tick (`(answer + step/2) / step`) and then scaled back. Tested in `test/FathomMarket.ts` ("rounds the feed to the nearest tick of the batch ladder").
- **`incorrect-equality` in `batchLadder`.** `basePrice == 0` is the public marker for "this batch has no ladder yet"; it is a plain value, not a balance.

### Low

- **`timestamp` (5).** Batches are 5-minute windows and the feed must be under 2 hours old. A validator can move a block's time by seconds, which can shift an order to the next batch, not change a fill.
- **`calls-loop` (2).** Settlement calls the vault once per order. The loop is bounded by `MAX_ORDERS_PER_SIDE` = 6; a 6 + 6 settlement measured 4,813,805 gas on testnet (`docs/GAS.md`).
- **`missing-zero-check` (2).** The market's `base` and `quote` are set once in the constructor of the deployed market; the vault only accepts tokens it lists.
- **`reentrancy-events` (1) in `grantAuditor`.** The only external call is to the FHE ACL contract; the event comes after it and nothing reads it on chain.

## Meme market (Slither 0.11.3, solc 0.8.27, 2026-12-24)

CI runs a second step on `contracts/meme/FathomMemeMarket.sol`, which compiles the price adapter and the wrapper with it. It reports **no high finding**. The kinds not covered above:

- **`divide-before-multiply` in `MemePriceFeed._cumulativeNow`.** Intended: PancakeSwap's pair divides the reserves first and then multiplies by the seconds, and the adapter must add exactly what the pair would.
- **`calls-loop` in `MemePriceFeed.twap`.** The calls to the pair come right before `return`, so they run once. The loop itself covers at most 16 observations.
- **`timestamp` in the adapter.** The window is 30 to 60 minutes; a block time that is off by seconds changes the average by a matching fraction.
- **`low-level-calls` in `_openFour`.** OpenFour's `tokens` returns 20 values, more than the compiler can unpack. The call is a `staticcall`, runs only in the constructor, and its success and length are checked.
