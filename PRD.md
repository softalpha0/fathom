# Fathom: product requirements

**Private execution for BNB Chain.** Traders place orders whose size and limit price are encrypted with Zama FHE. Fathom matches them on encrypted data, so no bot, copy-trader or front-runner can read an order's size or price limit.

- Hackathon: BNB Privacy Hackathon (HackQuest), **Zama track: Confidential Onchain Finance**
- Deadline: **Fri 15 Jan 2027, 23:59 UTC** (00:59 Sat 16 Jan, Lagos). Internal freeze: **Wed 13 Jan**.
- Network: **BSC testnet (chain ID 97)**
- Builder: softalpha0, solo

---

## 1. Problem

Every order on BNB Chain is public before it settles. A large trader shows size, direction, limit and timing to everyone. That information gets used against them:

- **Front-running and sandwiching:** bots see the order and trade ahead of it.
- **Copy-trading:** anyone can follow a known wallet and mirror its positions.
- **Signalling:** a big order moves the price before it fills.

BNB Chain names this problem in its own Privacy Whitepaper (Dec 2026). Table 1 lists Trading, with sensitive information "intent, route, size, timing, positions", to "protect strategy from front-running, copy-trading and adverse selection". Section 14.3, "Trading with shielded funding", says shielded swaps still leave "target, calldata, principal and result" public. A venue that **matches orders without seeing them** is the missing piece.

**Open with real numbers, not a story.** Before the video, pull real cases from BSC mainnet: sandwiched swaps on PancakeSwap, with the victim tx, the bot's front-run and back-run, and what the victim lost. Save them as fixtures in `evidence/fixtures/` and lead the pitch with one real example and one total. Every number must come from chain data or a cited source, never estimated. See section 12.

## 2. Users

| User | What they want |
|---|---|
| **Large trader / OTC desk** | Fill a big BNB order without moving the market or being front-run |
| **Fund / treasury** | Rebalance without revealing strategy to competitors |
| **Active trader** | Stop being copy-traded and sandwiched |
| **Auditor / compliance** | See a trader's fills when the trader allows it, and nothing else |

Get **at least one real quote** from a trader or OTC person before the video. Log it in `docs/USER_INTERVIEWS.md`.

## 3. What Fathom does

### 3.1 Markets
- A **market** is a pair of confidential tokens (ERC-7984): a **base** (e.g. cWBNB) and a **quote** (e.g. cUSDC).
- Any BEP-20 can get a market by wrapping it into ERC-7984 with a confidential wrapper.
- Demo markets:
  - **cWBNB / cUSDC** (required)
  - **cCAKE / cUSDC** (stretch)
- Testnet tokens:
  - Quote: Zama's **cUSDCMock** on BSC testnet.
  - Base: deploy mock WBNB and mock CAKE as ERC-20s, then wrap them ourselves.

### 3.2 Vault
- A trader deposits confidential tokens into Fathom. Fathom keeps an **encrypted balance per trader per token**.
- Orders lock funds from that balance.
- The trader can withdraw at any time, except for funds locked in an open order.

### 3.3 Orders
An order has:
- **Side** (buy or sell). Public in the MVP; see section 6.
- **Size** (`euint64`, encrypted).
- **Limit price**: an encrypted tick index on the market's price ladder.
- **Mode**: midpoint cross or batch auction.
- **Batch ID**: the order goes into the next batch.

Rules, enforced on encrypted values:
- **Minimum size:** if `size < MIN_SIZE`, the effective size becomes 0. This blocks probing with tiny orders. The order is never rejected with a revert, because a revert would leak the result.
- **Funds check:** the effective size is capped by what the trader's locked balance can pay for.
- The trader can **cancel** an order before its batch settles. A cancel and a fill can never both succeed.
- **Per-side cap:** at most 6 orders per side per batch (`MAX_ORDERS_PER_SIDE`), enforced when the order is placed. On Day 1 a full settlement of 6 + 6 orders used 16.3M HCU and 8 + 8 exceeded the 20M per-transaction limit (`docs/GAS.md`).

### 3.4 Matching mode A: midpoint cross (block trades)
For each batch:
1. Read the public **reference price** `p` (see section 3.6).
2. Work out each order's encrypted eligibility:
   - buy: `limit >= p`
   - sell: `limit <= p`
3. Compute eligible buy volume `B` and eligible sell volume `S`, both encrypted. The fill volume is `Q = min(B, S)`.
4. Fill each side in **time priority**: `f_i = min(eligible_i, remaining)`, then `remaining -= f_i`.
5. Settle every fill at `p`.

Only the fact that a batch settled is public. `Q` stays encrypted.

### 3.5 Matching mode B: sealed batch auction (price discovery)
- The market has a price ladder of **K ticks** (MVP: K = 10 in $2 steps), centred on the Chainlink reference price when the market is deployed. The feed read $438.43 on 18 Dec 2026 (`docs/GAS.md`), so a fixed range such as $590 to $608 would not contain the price.
- For each tick `k`, compute:
  - encrypted demand `D_k = Σ buy sizes with limit >= k`
  - encrypted supply `S_k = Σ sell sizes with limit <= k`
- The clearing tick `k*` is the tick that maximizes `min(D_k, S_k)`. Find it with an encrypted running max over the ticks (`FHE.gt` plus `FHE.select` on the value and the index).
- **Publish only `k*`**, the clearing price, by public decryption. Fill at `k*` in time priority, as in mode A.
- This is the uniform-price clearing used in Hivebuy, done on encrypted data.
- Mode B needs its own transactions. Publishing `k*` is a two-step public decryption (`FHE.makePubliclyDecryptable`, decrypt off-chain, then a second transaction checked with `FHE.checkSignatures`), and the K-tick sums have not been measured yet. Plan for one transaction that computes `k*` and one that verifies it and fills, split further if the HCU cost requires it.

### 3.6 Reference price
- First choice: a real BNB/USD feed on BSC testnet, such as Chainlink, if one exists. **Check this on Day 1.**
- Fallback: a `MockPriceFeed` the owner can set, **labelled "simulated" in the README** table of what is live and what is simulated.

### 3.7 Who can see what (the judges ask for this)

| Party | Sees | Cannot see |
|---|---|---|
| **Trader** | Own balances, orders, fills (user decryption) | Anyone else's sizes, limits and fills |
| **Counterparty** | Own fill, and everything the public sees. Addresses and sides are public, so in a small batch traders can work out who they traded with | Other orders' sizes, limits and fills |
| **Public / bots** | The trader's address; that a deposit, order or batch happened; side (MVP); mode-B clearing price | Sizes, limits, fills, balances, the order book |
| **Auditor** | Fills and balances the trader shares with `grantAuditor` | Anything not shared, and no right to spend |
| **Fathom operator** | Same as the public | No master key, and no decryption of user data |

Implementation: `FHE.allow(handle, trader)` on every handle written for a trader. `grantAuditor(addr)` calls `FHE.allow` for that auditor on the trader's existing handles and on later ones.

## 4. Web app (Next.js)

1. **Connect wallet** (BSC testnet), then the faucet link and **Wrap** (USDCMock to cUSDC, mock WBNB to cWBNB).
2. **Deposit / Withdraw** into the Fathom vault.
3. **Place order:** side, size, limit and mode. Encrypted in the browser with the Zama relayer SDK.
4. **My orders and fills:** decrypted locally through user decryption (EIP-712 signature).
5. **Batch view:** countdown, plus a "Settle batch" button anyone can press (keeper).
6. **"What the public sees" vs "what you see":** a split screen showing the same order. The left side shows handles only; the right side shows decrypted values. This is the hero shot in the video.
7. **Auditor:** grant or revoke access to an address.

8. **"Try it in 90 seconds"** on the landing page: three steps a judge can do without reading the README.
9. **Demo bots** keep the book live: a small script places counter-orders and settles batches on a schedule, so a visitor's order always has something to match against. It is an ordinary trader with no special rights; say so in the README.
10. **"Place a demo order for me"** (stretch): a no-wallet button that sends a fixed-size demo order through a relay, if the Zama relayer allows encrypting server-side. Check this on Day 1. If it doesn't, keep the wallet flow and make it as short as possible.

Mobile-friendly, clean, no jargon in the main flow.

## 5. Attack suite (shown as "X of X held")

Each attack is an automated test, **a run on BSC testnet with its tx hash recorded**, and a short clip in the video. The scoreboard counts only attacks that held on testnet, not only in mock mode.

| # | Attack | Expected result |
|---|---|---|
| 3 | Prober places tiny orders to find liquidity | Effective size 0 below `MIN_SIZE`, and nothing learned |
| 4 | Trader orders more than their balance | Effective size capped, no overdraft |
| 5 | Replay or double-settle of a batch | Second settle reverts (batch state is public) |
| 6 | Cancel and fill race | Exactly one succeeds |
| 7 | Non-owner tries to decrypt another trader's handle | ACL denies it |
| 8 | Vault owner registers a rogue market to read and take balances | Possible only before `finalize()`; after it the lists are frozen and the owner is the zero address |
| 9 | One address fills a side with empty orders | One order per address per side per batch; many addresses can still fill a side (a known limit) |
| 10 | Auditor tries to withdraw | No spend rights, reverts |
| 11 | Mempool watcher reads a pending order (was 1) | Sees only ciphertext handles |
| 12 | Copy-trader tracks a whale's fills (was 2) | Can't read fill amounts |

**Correctness, not only defence.** Attacks prove Fathom doesn't leak. Judges also need to see it fills *honest* orders correctly. Run N random batches (target: 100+ in mock mode, 20+ on testnet) through Fathom and through a plain, unencrypted reference matcher in the test suite, and check every fill matches to the unit. Report it as "N of N batches matched the reference".

## 6. What still leaks (put this in the README; honesty scores points)

- **Side** is public in the MVP, because the escrowed token reveals it. Roadmap: two-sided escrow to hide side.
- That an address took part, and when (deposits, orders, batch settlement).
- Mode B publishes the clearing price.
- Deposits and withdrawals of the underlying ERC-20 at the wrapper are public amounts.
- Zama's wrapper has a protocol observer that can decrypt amounts. Say so and link the docs.
- Small batches reduce anonymity. A batch with one buyer and one seller tells each of them roughly what the other did.

## 7. Scope

**MVP (must ship):** vault, mode A on cWBNB/cUSDC, cancel, ACL, web app with the split-screen view, attack tests 1–8, testnet deployment, README.

**Stretch:** mode B batch auction, second market, auditor UI polish, an indexer for history.

**Out of scope:** a continuous (order-by-order) encrypted order book, because it needs encrypted sorting on every order and Zama's per-transaction compute limits rule it out. Also out: mainnet, routing leftovers to PancakeSwap ("dark first, lit fallback" goes in the roadmap), and hiding side.

**Design choice to explain to judges:** batching every few minutes fits Zama's per-transaction compute limits **and** removes order-sequence MEV inside a batch.

## 8. Risks and Day 1 checks

| Risk | Day 1 check | If it fails |
|---|---|---|
| fhEVM not usable on BSC testnet | Deploy a hello-FHE counter to chain 97, encrypt, add, decrypt | Ask in Zama office hours / developer@zama.org; Sepolia only as last resort (track requires BSC testnet) |
| Wrapper or token setup | Wrap USDCMock to cUSDC; deploy mock WBNB and its ERC-7984 wrapper | Deploy our own ERC-7984 tokens with mint for the demo |
| Compute per batch too high | Measure gas and HCU for one match, then N = 4 / 8 / 16 orders | Smaller batches, or split settlement across several transactions |
| No testnet price feed | Look for Chainlink BNB/USD on chain 97 | `MockPriceFeed`, labelled simulated |

## 9. Timeline

| When | Goal |
|---|---|
| **Sun 20 – Mon 21 Dec** | Day 1 checks, repo, toolchain, CI skeleton (section 12) |
| **Mon 21 – Sun 27 Dec** | Smallest working vault + mode A with unit tests, **live on BSC testnet by Sun 27 Dec** (one deposit, one 1-vs-1 match, one withdraw, tx hashes recorded). Then cancel + ACL. **Tue 22 Dec 11:00 Lagos: Zama office hours.** Ask: "Is a confidential order book / batch auction a good fit for this track?", "What are the HCU limits on BSC testnet?" (Day 1 read 20M per transaction and 5M depth from the chain; ask whether they will change) and "Can the relayer SDK encrypt inputs server-side for a no-wallet demo?" |
| **Mon 28 Dec – Sun 3 Jan** | Batching at N orders, attack tests on testnet, reference-matcher check, real BSC sandwich fixtures, start web app |
| **Mon 4 – Sun 10 Jan** | Web app incl. split-screen view and "Two traders", demo bots, `verify` script, measured cost, mode B (stretch), user interview(s) |
| **Mon 11 – Wed 13 Jan** | Health check green, generated proof table, attack clips, 3-min video, X thread, README with judges' table, freeze |
| **Thu 14 – Fri 15 Jan** | Buffer. Submit **Thursday** |

## 10. Submission checklist

- [ ] Codebase URL (public GitHub)
- [ ] App website URL (live web demo, testnet)
- [ ] X post / thread introducing Fathom
- [ ] Video pitch, **3 minutes**
- [ ] Zama track selected on the submission form
- [ ] README: what stays encrypted and who can decrypt (section 3.7), what still leaks (section 6), deployed contract addresses, judge walkthrough
- [ ] Testnet transaction hashes for deposit, order, settle and withdraw
- [ ] `pnpm verify` passes against BSC testnet: "N checks passed, 0 failed"
- [ ] CI green on the final commit (tests, attack suite, Slither, proof table in sync)
- [ ] README opens with the generated "Measured" table and the "For the judges" table
- [ ] Health check green right before recording the video and before submitting

## 11. Judging map (Zama track)

| Criterion | Where we prove it |
|---|---|
| Use case | Section 1: real BSC sandwich cases from chain data, whitepaper quote, real trader quote. "Two traders" comparison (section 12) |
| Confidentiality design | Section 3.7 table, section 6 leakage list, ACL tests, `verify` check that no order size or limit appears in plain text on chain |
| End-to-end functionality | Live testnet demo, tx hashes, attack suite held on testnet, "N of N batches matched the reference" |
| User experience | Split-screen view, one-page order flow, "Try it in 90 seconds", demo bots so the book is never empty |
| Mainnet readiness | Built on TFHE, the FHE scheme now standardised as **ISO/IEC 28033-4** (say "built on an ISO-standardised scheme", never "ISO-certified"). ERC-7984 standard tokens, any-BEP-20 markets, batching fits compute limits, **measured gas and HCU per order and per batch**, roadmap |

The README carries this as a **"For the judges"** table: each criterion, then direct links to the proof (tx, test file, page, section).

## 12. Evidence: prove every claim

Ideas taken from a first-place entry (Jennycruzy's "elsewhere"): the build wins on proof, and judges can check that proof themselves.

| Piece | What it is | Done when |
|---|---|---|
| **Real-world fixtures** | Real BSC mainnet sandwich cases (victim tx, front-run, back-run, loss), saved as JSON in `evidence/fixtures/` with the script that pulled them | At least 3 real cases plus one sourced total; every number reproducible from the script |
| **"Two traders"** | The same order placed (a) as a public swap and (b) on Fathom. Show what an observer could read, and what a bot could take, in each case. Hero comparison in the video and on the site | One side-by-side with real or replayed numbers, labelled honestly as testnet or replay |
| **Reference matcher** | Plain-text matcher in the tests; Fathom's encrypted fills must equal it | "N of N batches matched" in the scoreboard |
| **`pnpm verify`** | Script with no keys and nothing private: reads public BSC testnet RPC, checks every recorded address has code, every recorded tx succeeded as recorded, every attack run is on chain, and order sizes and limits in calldata and storage are ciphertext handles, never plain numbers | Prints "N checks passed, 0 failed", exit code 0 |
| **Generated proof table** | `evidence/proof.ts` writes the README "Measured" table between `<!-- proof:start -->` and `<!-- proof:end -->` from data files. Never typed by hand | CI fails if the table is out of date |
| **Measured cost** | Gas and HCU per deposit, per order and per batch of 4, 8 and 12 orders (12 is the 6-per-side cap; 16 does not fit one settlement), from real testnet receipts | Table in `docs/GAS.md` and the proof table |
| **Health check** | Script that checks the price feed, vault, market, demo bots and balances before a demo; refuses to run if anything is unfunded or stale | Green before the video and before submitting |
| **CI** | On every push: build, unit tests, attack suite, reference-matcher check, Slither (fail on high), proof table in sync | Badge green on the final commit |
| **Honest labels** | Anything replayed, mocked or simulated says so where it is shown, not only in the README | Reviewed at freeze |

Commit messages should state results where possible, for example "Mode A live on BSC testnet: 1-vs-1 match settled, both fills decrypt correctly".
