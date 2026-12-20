# Verify the evidence yourself

You need Node 22 or later and pnpm. No wallet, no key and no tBNB.

```sh
pnpm install
pnpm verify
```

`pnpm verify` (`evidence/verify.ts`) reads every record in `evidence/data/` and, for each one, asks BSC testnet:

- that every listed contract has code at its address, and
- that every listed transaction exists, succeeded, used exactly the recorded gas, and sits in the recorded block.

It prints one line per failure and a total. Set `VERIFY_RPC_URL` to use your own RPC; it must keep old receipts.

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
