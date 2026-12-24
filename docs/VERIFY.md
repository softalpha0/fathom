# Verify the evidence yourself

You need Node 22 or later and pnpm. No wallet, no key and no tBNB.

```sh
pnpm install
pnpm verify
```

`pnpm verify` (`evidence/verify.ts`) reads every record in `evidence/data/` and, for each one, asks BSC testnet:

- that every listed contract has code at its address,
- that every listed transaction exists, succeeded, used exactly the recorded gas, and sits in the recorded block, and
- for a transaction recorded as reverted (an attack that must fail), that it reverted on chain,
- for every recorded attack run, that each attack is marked held, and that each recorded `eth_call` (for example the former owner calling `setMarket` on the finalised vault) still reverts with the recorded error,
- for every `placeOrder` transaction sent to a recorded market, that the calldata decodes and that `size` and `limit` are 32-byte ciphertext handles carrying chain id 97, never plain numbers (these are counted in the total and listed as `placeOrder calldata checked: N orders`),
- for a deployment recorded as finalised, that the vault's `finalized()` is true, its `owner()` is the zero address and `isMarket(market)` is true. Nobody can add a market or token after that: with the owner at the zero address, `setMarket` and `addToken` revert permanently with `OwnableUnauthorizedAccount`.

It checks the recorded batch shown on the site (`evidence/data/recorded-order.json`): the calldata, stored handles, events, blocks and times of its two orders and its settlement are what the chain says. The decrypted values next to them can only be read by the two wallets, so they come from the recorded run and are not re-checked here.

It checks the Four.meme market ([FOURMEME.md](FOURMEME.md)): every address, setting and list of its four contracts, and for its two recorded batches the events, the stored handles and Zama's on-chain access list, which says who may decrypt each fill. Once the creator's fill has been opened, it also checks Zama's signatures on that value on chain. Values the ordinary traders decrypted are marked "recorded" in the file: only their wallets can read them, so they are not re-checked.

It also re-checks the real BSC mainnet sandwich cases in `evidence/fixtures/sandwiches.json` against BSC mainnet (chain 56): each front-run, victim and back-run transaction exists, succeeded and sits in the recorded block, zero-loss cases included. The scan's summary (case count, total, per-day figures, cases outside the default list) is recomputed from the listed cases. So is the count of victims trading a token other than BNB, a stablecoin, ETH or BTCB (`evidence/data/fourmeme/sandwich-tokens.json`), which must agree with the default-list number. The two tokens of every pool, and the names of the excluded tokens, are read from BSC mainnet. For the mainnet case shown on the site (`evidence/data/two-traders.json`), it decodes the trader's calldata again, reads what they paid and received from the pool's `Swap` event, recomputes the loss, and checks that no other case whose victim called the PancakeSwap router lost more. This is read-only.

It prints one line per failure and ends with `N checks passed, 0 failed` (exit code 0, or 1 on any failure).

### Which RPC it uses

No setting is needed. `pnpm verify` tries these public BSC testnet RPCs in order and uses the first whose `eth_chainId` answers `0x61` (97) and that still returns the oldest recorded receipt (some public RPCs drop old receipts, and every older transaction would then fail):

1. `https://bsc-testnet-rpc.publicnode.com`
2. `https://data-seed-prebsc-1-s1.bnbchain.org:8545`

The first line of the output names the RPC it picked. Some networks cannot reach one or another of these, which is why there is a list. On 22 Dec, publicnode answered but no longer had the 18 Dec receipts, so verify moved on to the BNB Chain endpoint. To use your own, set `VERIFY_RPC_URL`; it replaces the list and must keep old receipts.

For the mainnet fixtures it tries `https://bsc-rpc.publicnode.com`, `https://bsc-dataseed.bnbchain.org`, `https://bsc-dataseed1.defibit.io` and `https://bsc-dataseed1.ninicoin.io`, and uses the first that answers chain 56 and still returns the oldest fixture receipt. `VERIFY_MAINNET_RPC_URL` replaces that list.

`pnpm verify --record` also writes the totals to `evidence/data/verify-summary.json`, which `pnpm proof` puts in the README.

## Re-run the evidence

These send transactions or read mainnet history, so they are not part of `pnpm verify`:

```sh
pnpm attacks:testnet       # attacks 3 to 12 on the live market; needs funded keys in .env
pnpm fixtures:sandwiches   # scans recent BSC mainnet blocks for PancakeSwap V2 sandwiches (read-only); the recorded
                           # scan used HOURS=24, and RESUME=1 continues a scan that was interrupted
pnpm two-traders           # evidence/data/two-traders.json from the fixtures and the latest attack run
pnpm recorded-order        # evidence/data/recorded-order.json, the batch the site steps through (reads testnet only)
pnpm web:data              # copies the public records the site shows into web/generated/
pnpm proof:record          # runs the mock tests and records the counts for the README
pnpm proof                 # rewrites the README "Measured" table; pnpm proof --check fails if it is stale
```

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
