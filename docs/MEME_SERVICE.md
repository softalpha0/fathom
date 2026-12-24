# The Four.meme market service

Status: **the code is written and was tried on BSC testnet from one of our test wallets. The service itself doesn't exist yet**: it has no wallet, and nothing runs on Railway. That needs the owner's yes ([proposal and cost](MEME_SERVICE_PROPOSAL.md)).

It is an ordinary caller with no special rights: `update()`, `placeOrder` and `settle` are open to anyone. The code is in [services/meme](../services/meme).

## What it does

Every 10 seconds, from its own wallet:

1. Calls the price feed's `update()` if the last observation is 12 minutes old or more.
2. Settles every closed batch of the last two hours that has orders.
3. If someone else has an order in the open batch, places one order of 500 units (100,000,000 FTMEME) on the other side. Never more than one per side per batch. Its size is encrypted like everyone's.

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

## Setup, once approved

Each step is the owner's.

1. Create the wallet. It prints the address only; the key goes to `.env`:
   ```
   node services/meme/new-wallet.ts
   ```
2. Put the address in `SERVICE_ADDRESS` in [config.ts](../services/meme/config.ts). Until then the service refuses to run.
3. Send the wallet 0.15 tBNB, and FTMEME to sell from our second wallet. It mints its own USDCMock.
4. On Railway, add a second service from the same repository, with a volume at `/data` and these variables. **Seal** the key.

   | Name                                  | Value                          |
   | ------------------------------------- | ------------------------------ |
   | `MEME_BOT_PRIVATE_KEY`                | the new wallet's key, no other |
   | `PORT`                                | `8080`                         |
   | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `180`                          |
   | `RAILWAY_DOCKERFILE_PATH`             | `services/meme/Dockerfile`     |

5. Deploy settings as for the BNB bot ([BOTS.md](BOTS.md)): health check `/status`, restart on failure, one replica, no overlap.
6. Put the service's public `/status` address in `MEME_STATUS_URL` in [web/lib/meme-status.ts](../web/lib/meme-status.ts). While it is empty, the `/meme` page says that the service is offline and that nobody may take the other side.
7. Watch paths: the BNB bot's list, with `/services/meme/**`, `/web/lib/meme-status.ts` and `/evidence/data/fourmeme/deployment.json` in place of `/Dockerfile` and `/evidence/data/deployments/**`.
