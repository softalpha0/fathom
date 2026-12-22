# Verify the evidence yourself

You need Node 22 or later and pnpm. No wallet, no key and no tBNB.

```sh
pnpm install
pnpm verify
```

`pnpm verify` (`evidence/verify.ts`) reads every record in `evidence/data/` and, for each one, asks BSC testnet:

- that every listed contract has code at its address,
- that every listed transaction exists, succeeded, used exactly the recorded gas, and sits in the recorded block, and
- for a deployment recorded as finalised, that the vault's `finalized()` is true, its `owner()` is the zero address and `isMarket(market)` is true. Nobody can add a market or token after that: with the owner at the zero address, `setMarket` and `addToken` revert permanently with `OwnableUnauthorizedAccount`.

It prints one line per failure and ends with `N checks passed, 0 failed` (exit code 0, or 1 on any failure).

### Which RPC it uses

No setting is needed. `pnpm verify` tries these public BSC testnet RPCs in order and uses the first whose `eth_chainId` answers `0x61` (97) and that still returns the oldest recorded receipt (some public RPCs drop old receipts, and every older transaction would then fail):

1. `https://bsc-testnet-rpc.publicnode.com`
2. `https://data-seed-prebsc-1-s1.bnbchain.org:8545`
3. `https://bsc-testnet.public.blastapi.io`

The first line of the output names the RPC it picked. Some networks cannot reach one or another of these, which is why there is a list. On 22 Dec, publicnode answered but no longer had the 18 Dec receipts, so verify moved on to the BNB Chain endpoint. To use your own, set `VERIFY_RPC_URL`; it replaces the list and must keep old receipts.

## Tests

```sh
pnpm test            # everything on the local FHE mock, reference check on 10 random batches
pnpm test:attacks    # the attack suite on its own
pnpm test:reference  # the reference check on 100 random batches
pnpm test:hcu        # HCU and gas per step at the side cap
```

The reference check (`test/reference/`) runs the same random batches through the encrypted market and through a plain-text matcher, and fails on the first fill or balance that differs. A failing seed is printed and can be replayed with `REF_SEED`.

## What is real and what is simulated

| Item                   | Status                                                                  |
| ---------------------- | ----------------------------------------------------------------------- |
| FHE on BSC testnet     | Real: Zama's coprocessor, ACL and relayer on chain 97                   |
| BNB / USD price        | Real: Chainlink's testnet feed. Local tests use `MockPriceFeed`         |
| cUSDCMock and USDCMock | Zama's testnet tokens. They have an open mint and no value              |
| cWBNBMock and MockWBNB | Our testnet mocks, deployed 18 Dec 2026. Open mint, no value            |
| HCU figures            | From the local FHE mock (`fhevm.computeTransactionHCU`), not from chain |
