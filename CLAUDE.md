# CLAUDE.md: Fathom

You are building **Fathom**, a private execution venue for BNB Chain that uses Zama FHE, for the **Zama track** of the BNB Privacy Hackathon. Read `PRD.md` first. It is the source of truth for scope.

Deadline: **15 Jan 2027, 23:59 UTC**. Internal freeze: **13 Jan**. Network: **BSC testnet (chain ID 97)**.

## Hard rules (never break these)

1. **Commits are the owner's alone.** No `Co-Authored-By` lines, no "Generated with" footers, and no AI attribution in commit messages, PR text, code comments or docs. Only softalpha0 shows as author and contributor.
2. **No secrets in the repo.** Never commit `.env` or `.env.*` (only `.env.example`, with placeholder values), private keys, mnemonics or API keys. Add these to `.gitignore` on day one. Never print a key in logs or output.
3. **Never ask the owner to paste a key into chat.** Read keys from `.env` locally.
4. **Testnet only.** No mainnet deployments and no real funds.
5. **Check the docs before using any Zama API.** fhEVM changes quickly. Check function names, imports and config against https://docs.zama.org/protocol and the official templates. Never guess an address; take it from the docs and record the source.
6. **Be honest in docs.** Anything mocked, replayed or simulated, such as the price feed, goes in the README table of what is live and what is simulated, and is labelled where it is shown (site, video, proof table).
7. **No invented numbers.** Every figure in the README, site, video or commit message comes from chain data, a test run or a cited source, and a script in `evidence/` can reproduce it. If you can't source a number, leave it out.
8. Keep the repo **public** at submission time.

## Stack

- **Contracts:** Solidity with Zama fhEVM (`@fhevm/solidity`) and OpenZeppelin Confidential Contracts (ERC-7984 and its ERC-20 wrapper).
- **Toolchain:** Hardhat, starting from `github.com/zama-ai/fhevm-hardhat-template`. It has an FHE mock mode for fast local tests. Switch to Foundry only if there's a clear reason.
- **Frontend:** Next.js (App Router) + TypeScript, wagmi/viem, and the Zama relayer SDK for browser encryption and user decryption.
- **Package manager:** pnpm.

Useful references:
- Zama protocol docs: https://docs.zama.org/protocol
- Solidity guide, conditions (`FHE.select`, comparisons): https://docs.zama.org/protocol/solidity-guides/confidential-smart-contracts/logics/conditions
- Confidential tokens and wrapper: https://docs.zama.org/protocol/tokens/readme and https://docs.zama.org/protocol/tokens/confidential-wrapper
- BSC testnet app addresses: https://docs.zama.org/protocol/addresses/testnet/apps. At the time of writing these listed a wrappers registry `0x84c5B9669b1BA109D31096c64AFEF1473Ac4Db43`, cUSDCMock `0xbD875FBC6048461f703691793049Da082CeF9e78` and USDCMock `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`. **Re-check these before use.**
- Zama Skills for coding agents: linked from the hackathon page. Load them if available.
- Technical help: developer@zama.org

## FHE rules (where most bugs come from)

- **Never branch on an encrypted value.** No `if`/`require` on `ebool`. Use `FHE.select(cond, a, b)`. Both branches are always computed.
- **Never revert on an encrypted condition.** A revert leaks the result. Clamp instead, for example `effective = FHE.select(ok, size, FHE.asEuint64(0))`.
- **ACL after every write:** call `FHE.allowThis(handle)` so the contract can reuse it, and `FHE.allow(handle, user)` for every party that should decrypt it. Missing ACL calls are the most common bug. Test for them.
- **Inputs from users:** take `externalEuint64` + `inputProof` and convert with `FHE.fromExternal`. Never accept raw handles from users without the proof.
- **Division and multiplication:** dividing an encrypted value by an encrypted value is not allowed. Dividing or multiplying by a plaintext is fine (for example a quote amount = size × public price).
- **Overflow:** confidential tokens use **at most 6 decimals** on the encrypted side, and `euint64` overflows silently. Bound sizes and prices and test the limits.
- **Public results** (the mode-B clearing tick): `FHE.makePubliclyDecryptable`, then decrypt off-chain, then a second transaction verified with `FHE.checkSignatures`. It's a two-step flow; design for it.
- **Compute limits:** every FHE operation costs HCU, and each transaction has a cap. Keep loops bounded (`MAX_ORDERS_PER_SIDE` = 6, `K` ticks) and measure. Day 1 limits on chain 97: 20M HCU per transaction, 5M depth.

## Architecture (MVP)

```
contracts/
  FathomVault.sol        encrypted balances per trader per token; deposit / withdraw via ERC-7984
  FathomMarket.sol       one market (base, quote): orders, batches, mode A matching, settlement, cancel
  FathomAuction.sol      (stretch) mode B price-ladder batch auction
  PriceFeed.sol          adapter: real feed if one exists on chain 97, else MockPriceFeed (simulated)
  mocks/                 MockWBNB, MockCAKE (ERC-20) + their ERC-7984 wrappers
test/                    unit tests + attacks/ (one file per attack in PRD section 5)
                         + reference/ (plain-text matcher; encrypted fills must equal it)
scripts/                 deploy, seed demo orders, settle batch, measure-gas,
                         demo-bots (counter-orders + scheduled settle), health
evidence/
  fixtures/              real BSC mainnet sandwich cases (JSON) + the script that pulled them
  data/                  recorded deployments, testnet runs, attack runs, gas/HCU receipts
  verify.ts              no-key checker against public BSC testnet RPC
  proof.ts               writes the README "Measured" table from evidence/data
app/                     Next.js frontend
docs/                    USER_INTERVIEWS.md, ARCHITECTURE.md, GAS.md, JUDGES.md, VERIFY.md
.github/workflows/ci.yml
```

Key behaviours, with details in PRD section 3:
- Orders lock funds from the vault balance and are capped by what the balance covers, both on encrypted values.
- Effective size is 0 below `MIN_SIZE`, as an anti-probing measure.
- Mode A fills at the public reference price, eligible volume `min(B, S)`, allocated in time priority.
- Batch settlement can be called by anyone and runs **once** per batch, guarded by public batch state.
- `grantAuditor` / `revokeAuditor` give view rights only and never spend rights.

## Day 1 checks (do these first, write results in `docs/GAS.md`)

1. Deploy a hello-FHE counter to **BSC testnet**: encrypt in a script, add on-chain, user-decrypt the result. Confirms fhEVM works on chain 97.
2. Wrap USDCMock into cUSDCMock. Deploy MockWBNB plus its ERC-7984 wrapper and wrap some.
3. Measure gas and HCU for: one encrypted comparison + select; one 1-vs-1 match; batches of 4, 8 and 16 orders.
4. Look for a BNB/USD price feed on chain 97. Record what you find.
5. Check whether the Zama relayer SDK can encrypt inputs **server-side** (Node), for a no-wallet "Place a demo order for me" button. Record the answer; if not, drop that stretch item.
6. Set up the CI skeleton (build + tests) so every later push is checked.

If check 1 fails, **stop** and tell the owner. The track requires BSC testnet.

## Commands (fill in once the template is set up)

```
pnpm install
pnpm test                 # local tests, FHE mock mode
pnpm test:attacks         # attack suite only
pnpm test:reference       # encrypted fills vs plain reference matcher
pnpm deploy:bsctestnet
pnpm verify               # re-checks every recorded address, tx and attack run on BSC testnet; no keys
pnpm proof                # regenerates the README "Measured" table from evidence/data
pnpm health               # pre-demo check; exits non-zero if anything is unfunded or stale
pnpm bots                 # demo bots: counter-orders + scheduled batch settle
pnpm app:dev
pnpm lint && pnpm format
```

Keep a single `pnpm check` that runs lint, format check, typecheck and tests. Run it before every commit.

## Definition of done (per feature)

- Unit tests pass in mock mode, including ACL tests (who can and can't decrypt).
- Works on BSC testnet; tx hash recorded in `evidence/data/` and linked from `docs/JUDGES.md`.
- `pnpm verify` covers it (new addresses, txs or attack runs are checked on chain).
- `pnpm proof` re-run if a measured number changed; never edit the proof table by hand.
- README updated if behaviour or a limitation changed.

## Evidence layer (PRD section 12)

Judges should be able to check every claim themselves. Build these alongside the features, not at the end:

- **Real fixtures:** real BSC mainnet sandwich cases (victim tx, front-run, back-run, loss) in `evidence/fixtures/`, pulled by a script anyone can re-run. At least 3 cases plus one sourced total.
- **"Two traders":** the same order as a public swap vs on Fathom: what an observer reads and what a bot could take in each case. Label replay or testnet honestly.
- **Reference matcher:** a plain-text matcher in `test/reference/`. Fathom's decrypted fills must equal it over N random batches (100+ mock, 20+ testnet). Report "N of N batches matched".
- **Attacks on testnet:** each attack in PRD section 5 also runs on BSC testnet with its tx hash recorded. The scoreboard counts testnet runs only.
- **`pnpm verify`:** reads public RPC only, no keys. Checks every recorded address has code, every recorded tx succeeded as recorded, every attack run is on chain, and order sizes and limits appear on chain only as ciphertext handles, never plain numbers. Ends with "N checks passed, 0 failed" and exit code 0 (1 on any failure). Document it in `docs/VERIFY.md`.
- **Generated proof table:** `pnpm proof` writes the README table between `<!-- proof:start -->` and `<!-- proof:end -->`.
- **Measured cost:** gas and HCU per deposit, per order and per batch of 4, 8 and 12 orders (6 per side is the cap; 16 does not fit one settlement), from real testnet receipts, in `docs/GAS.md` and the proof table.
- **Health check + demo bots:** `pnpm health` must be green before the video and before submitting. The bots are an ordinary trader with no special rights; say so in the README.
- **CI** (`.github/workflows/ci.yml`), on every push: build, unit tests, attack suite, reference-matcher check, Slither (fail on high; triage the rest in `docs/`), and a check that the proof table is in sync with `evidence/data`.

## README must have (judges read this first)

1. One-line pitch, badges (CI, tests, attacks held), and the generated **"Measured"** table at the top: tests passing, attacks held "X of X" on testnet, "N of N batches matched the reference", `verify` checks passed, gas/HCU per batch, markets live.
2. Demo video link (3 min), live app link, and **"Try it in 90 seconds"** (three steps).
3. **"For the judges"** table: each Zama criterion (use case, confidentiality design, end-to-end, UX, mainnet readiness), with direct links to the proof (tx, test file, page, section). Mainnet readiness says "built on TFHE, the scheme standardised as ISO/IEC 28033-4", **never "ISO-certified"**.
4. One real BSC sandwich case and the "Two traders" comparison.
5. **What stays encrypted and who can decrypt it** (PRD section 3.7 table).
6. **What still leaks** (PRD section 6), stated plainly.
7. Table of what is live and what is simulated.
8. Deployed contract addresses on BSC testnet, with explorer links.
9. Judges' walkthrough: the fastest path to try it, including faucet, wrap, deposit, order, settle and decrypt.
10. Design choice: batch auctions rather than a continuous book (compute limits + no intra-batch MEV).
11. A real user quote, if we have one (from `docs/USER_INTERVIEWS.md`).
12. Roadmap: hide side, "dark first, lit fallback" to PancakeSwap, more markets, mainnet once Zama supports BSC mainnet.

## Working style

- Small commits with clear messages, authored by the owner's git identity only. Where possible the message states a result, e.g. "Mode A live on BSC testnet: 1-vs-1 match settled, both fills decrypt correctly".
- Get to a live testnet deployment early (target **Sun 27 Dec**: one deposit, one 1-vs-1 match, one withdraw), then build on it. Don't polish before the core runs on chain.
- When a doc and the code disagree, the code wins. Fix the doc in the same change.
- When unsure about a Zama API, read the docs or ask the owner. Don't invent it.
- Report progress against the PRD timeline. Flag anything that threatens the **13 Jan** freeze early.
