# The Four.meme market service

Status, 25 Dec 2026: **running on Railway** from its own wallet, [0x10D9…8A57](https://testnet.bscscan.com/address/0x10D97B7849DcEe3860ac668EcB0EcE7C434c8A57), funded to run until 22 Jan 2027. Live status: [/status](https://fathom-meme-production.up.railway.app/status). [Proposal and cost](MEME_SERVICE_PROPOSAL.md).

It is an ordinary caller with no special rights: `update()`, `placeOrder` and `settle` are open to anyone. The code is in [services/meme](../services/meme).

## What it does

Every 10 seconds, from its own wallet:

1. Calls the price feed's `update()` if the last observation is 12 minutes old or more.
2. Settles every closed batch of the last two hours that has orders.
3. If someone else has an order in the open batch, places one order of 500 units (100,000,000 FTMEME) on the other side. Never more than one per side per batch. Its size is encrypted like everyone's. It answers only while the batch has 20 seconds or more left, so the page offers to wait for the next batch when under 90 seconds are left ([why](BOTS.md)).

## When Zama's testnet is slow

On 24 Dec 2026 Zama's testnet stopped decrypting new values for hours. So those three steps never wait for Zama's relayer. Two jobs do, and they run beside them:

- **Encrypting the next answers,** ahead of time. If this stalls, the answers already encrypted still go out.
- **Reading its own balances,** to top them up. If this fails, it deposits nothing and `/status` says `"decryption": "failing"`. Answers go on: an order the balance doesn't cover shrinks by itself, on chain.

Each request to Zama is given up after 2 minutes, so a silent one can't block the next.

Each step also fails alone: a refused settlement doesn't stop `update()`. Below 0.01 tBNB the service only calls `update()`.

## Safety

- It refuses the token creator's wallet, the deployer's, the BNB bot's, and any wallet other than the one in [config.ts](../services/meme/config.ts).
- One copy at a time: the BNB bot's lock file, on the service's own volume.
- On a stop signal it finishes the transaction it is sending and starts no other.
- `/status` is read-only and never shows a key, a setting or an error text.

Tests, with no network and no key: `node --test services/meme/service.test.ts`.

## The trial

On 24 Dec 2026, on BSC testnet, while Zama could not decrypt new values. The service ran from a test wallet; a second one played a visitor. In batch 59 the visitor sold and in batch 60 bought. Both times the service placed the other side and settled, and it called `update()`. `pnpm verify` checks this against the chain ([record](../evidence/data/fourmeme/service-test.json)).

Not covered: the fill amounts, which were not decrypted; Railway; and the 2-minute time limits, which were added right after and are covered by the tests only.

## Live on Railway

On 25 Dec 2026 a throwaway test wallet traded on the `/meme` page, opened on our PC. All the wallets are ours. In each batch the service placed the other side and settled ([record](../evidence/data/fourmeme/service-live.json), which `pnpm verify` checks against the chain):

| Batch | The visitor              | Answer         | Settlement                                                                                                       |
| ----- | ------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| 325   | Bought 50,000,000 FTMEME | Order 16, sell | [transaction](https://testnet.bscscan.com/tx/0xa574852c8d9f90d21b810a93873c818f511e5d30f52f2b826015f1a80bbd9a97) |
| 326   | Sold 30,000,000 FTMEME   | Order 18, buy  | [transaction](https://testnet.bscscan.com/tx/0xaece64535df6b3f8b7b81c66566cc4be0d947bcec60d88b77dbff3528d386c27) |

The visitor decrypted both fills and its balance on the page. They were exact: 20,000,000 FTMEME and 99.5455 cUSDCMock left of 100. Those amounts are recorded by us, because only that wallet can read them.

**Known limit.** If the service is stopped halfway through a deposit, the wrapped tokens stay in its own wallet, unused. This happened once, during the first deploy, with 1,000,000,000 FTMEME.

## Setup

Done by the owner on 25 Dec 2026.

1. The owner created the wallet. This prints the address only; the key goes to `.env`:
   ```
   node services/meme/new-wallet.ts
   ```
2. Its address is `SERVICE_ADDRESS` in [config.ts](../services/meme/config.ts). The service refuses any other wallet.
3. Funded to run until 22 Jan 2027: 0.1 tBNB, and [5,000,000,000 FTMEME](https://testnet.bscscan.com/tx/0x7935e084db9f6f37d08a1b0f18b5897778348e8208e26b0450c17051a05cfcc6) from our second wallet, not the creator's. It mints its own USDCMock. At 0.1 gwei the updates need about 0.03 tBNB.
4. On Railway: **New → Empty Service**, named `fathom-meme`. Don't connect the repository yet.
5. **Volume:** press Ctrl+K, add a volume, attach it to `fathom-meme`, mount path `/data`.
6. **Variables.** Then open the 3-dot menu next to the key and choose **Seal**. Add no other key.

   | Name                                  | Value                          |
   | ------------------------------------- | ------------------------------ |
   | `MEME_BOT_PRIVATE_KEY`                | the new wallet's key, no other |
   | `PORT`                                | `8080`                         |
   | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `180`                          |
   | `RAILWAY_DOCKERFILE_PATH`             | `services/meme/Dockerfile`     |

7. **Settings → Networking → Generate Domain**, port `8080`.
8. **Settings → Deploy:** health check path `/status`, not `/health`; restart **On Failure**, 100 retries; one replica; **Serverless** off; overlap empty or 0.
9. **Settings → Source → Connect Repo:** `softalpha0/fathom`, branch `feat/fourmeme` until it is merged, then `main`.
10. **Watch paths:**
    ```
    /package.json
    /pnpm-lock.yaml
    /hardhat.config.ts
    /contracts/**
    /tasks/**
    /scripts/**
    /services/meme/**
    /web/lib/rpc.ts
    /web/lib/bot-status.ts
    /web/lib/meme-status.ts
    /evidence/data/fourmeme/deployment.json
    ```
11. **Deploy.** The log should show `service 0x10D9… always on`. A line that starts with `refusing to run:` says which setting is wrong; nothing was sent.
12. The service's public `/status` address is `MEME_STATUS_URL` in [web/lib/meme-status.ts](../web/lib/meme-status.ts). If it were empty, the `/meme` page would say that the service is offline.

If the market had no `update()` for 30 minutes, it takes orders again about 30 minutes after the service starts.
