# Fathom

Private execution for BNB Chain: order sizes and limit prices are encrypted with Zama FHE and matched in sealed batches, so nobody can see an order before it fills.

**Status: work in progress** for the BNB Privacy Hackathon (Zama track), on BSC testnet (chain 97). The vault and the first market have run there end to end: deposit, encrypted orders, batch settlement, cancel and withdraw. The full README comes later.

- [docs/GAS.md](docs/GAS.md): Day 1 checks, gas and HCU measurements
- [docs/JUDGES.md](docs/JUDGES.md): testnet contracts and transaction hashes
- [docs/VERIFY.md](docs/VERIFY.md): check the recorded evidence yourself with `pnpm verify`
