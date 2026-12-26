# Demo bots

The demo bot ([scripts/bots/run.ts](../scripts/bots/run.ts)) is an ordinary trader. It has its own testnet wallet, its own vault balance, and no special rights: it calls the same public functions as any visitor (`deposit`, `placeOrder`, `settle`).

What it does, on every poll (10 s):

- **Settles** every closed batch of the last 2 hours that has orders and is not settled yet. Anyone can settle; the bot just does it promptly.
- **Counter-orders.** When someone else has an order in the open batch, it places one order of 0.1 cWBNBMock on the other side, so that order has something to match. Its sell limit is the lowest tick and its buy limit is above the top tick, so it always takes the reference price. Its size is encrypted like everyone else's. It never places more than one order per side per batch (the contract refuses a second one too), and none in a batch's last 45 seconds.
  - **So the site says when an order may be too late.** On the Trade page that is under 120 seconds left: 60 to encrypt and send the order (seven orders on 25 Dec 2026 took 25 to 58 seconds from the button to the confirmed order, on our PC), 10 for the bot to look again, 45 for the bot, and 5 to spare. Confirming in a wallet such as MetaMask takes extra time that is not counted. "Wait for the next batch" is then the main button, and "Place it now anyway" stays, because another trader can still fill the order. The page never sends an order by itself.
- **Tops up** its own vault from the open-mint test tokens when it holds less than 1 cWBNBMock or 1,000 cUSDCMock. It checks every 15 minutes, beside its trading (next section).
- **Logs** each action with a timestamp and the transaction link.

```
pnpm bots            # loop for BOT_MINUTES (default 55)
pnpm bots --once     # one pass: settle what is closed, answer what is open, then exit
pnpm bots --forever  # no end, with /status: the always-on mode, for Railway
```

## When Zama's testnet is slow

On 24 Dec 2026 Zama's testnet stopped decrypting new values. The bot then checked its own balance inside its loop, so each failed check skipped a round, and it stopped trading. Now nothing in the loop waits for Zama ([trader.ts](../scripts/bots/trader.ts)):

- **The loop** settles, answers orders, and makes a deposit if one is ready. It is the only part that sends transactions, one at a time.
- **The balance check** runs beside it, one at a time, and only reads. It is cancelled after 4 minutes. If a balance can't be read, the bot logs it, deposits nothing, and looks again 15 minutes later. It never deposits on a guess: meanwhile its orders shrink, on chain, to what its balance covers.
- **Encrypting the next orders** runs beside it too, because that also needs the relayer. If it stalls, the bot still settles, and still sends an order it has ready.
- **When the bot stops,** both are cancelled. They send nothing, so nothing is left half done.

`/status` shows the last successful balance check as `balanceReadAt`. An old one doesn't make the bot offline: `lastPollAt` alone decides that.

## One bot per wallet

Two bots on one wallet would send transactions with clashing nonces, so only one may trade at a time:

- **Redeploys.** The Railway service has a volume, and Railway does not let two deployments with the same volume be active at once ([docs](https://docs.railway.com/reference/volumes)). The bot also keeps a lock file on that volume: a new copy trades only once the old one has released it, or has not touched it for 2 minutes.
- **Railway against GitHub.** The Railway bot makes `/status` public, then waits for any GitHub run in progress to end, and until no transaction of the wallet is pending. A GitHub or local run asks `/status` before it starts and on every poll, and leaves unless Railway says that nothing is deployed there. No answer counts as "may be running". This happened for real on 23 Dec 2026: a scheduled GitHub run found the Railway bot up and [refused](https://github.com/softalpha0/fathom/actions/runs/51399474803).
- **A time limit per pass.** One answer from `/status` is good for one pass only. A GitHub or local run sends nothing more 3 minutes after it asked, and exits 5 minutes after it asked, even if a transaction is still unconfirmed ([pass-limit.ts](../scripts/bots/pass-limit.ts)). So the Railway bot never has to wait longer than that, plus a margin of 2 minutes. (Don't use **Re-run** on a GitHub run from before 24 Dec 2026: it would run the old code, without this limit.)
- **A clean stop.** On SIGTERM the bot finishes the transaction it is waiting for, starts no other and releases the lock. If Railway kills it first, the lock expires.
- **The wallet.** The bot runs only with the key of its own wallet, [0xc704…80aC](https://testnet.bscscan.com/address/0xc70480a285035C5B630561e2945b8F57749c80aC). It refuses every other key, the deployer's included.

These rules are tested in [test/bots/bots.ts](../test/bots/bots.ts), and trading with a slow relayer in [test/bots/trader.ts](../test/bots/trader.ts) (`pnpm test:bots`).

## GitHub Actions: the manual backup

The bot runs on Railway ([a test order it filled](JUDGES.md#the-always-on-bot-fills-an-order)). [.github/workflows/bots.yml](../.github/workflows/bots.yml) is the backup: it starts only by hand, and loops for 55 minutes. It had a schedule until Railway took over; GitHub can delay or drop scheduled runs ([docs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)). When no bot is running, a visitor's order waits for its counter-order and its batch waits for someone to press "Settle batch".

The **Demo bot** card on the Trade page shows whether the bot is running, from its `/status`. If it gets no clear answer, it says "status unknown", not "offline".

To use the backup: in Railway, open the service's active deployment, choose **Remove**, then **Actions → Demo bots → Run workflow**. A run started while Railway is up refuses and fails.

## Setting up the bot wallet (owner only)

The bot needs its own funded testnet key. The owner creates it locally and adds it to GitHub; it is never committed.

1. Create the wallet locally. This adds `BOT_PRIVATE_KEY` to your `.env` (never committed) and prints only the address:
   ```
   pnpm wallet:bot
   ```
2. Send that address about 0.2 tBNB from the [BNB Chain testnet faucet](https://www.bnbchain.org/en/testnet-faucet) or from your deployer wallet. `pnpm health` turns red below 0.02 tBNB.
3. Add the same key as a GitHub Actions repository secret: **github.com/softalpha0/fathom → Settings → Secrets and variables → Actions → New repository secret**, name `BOT_PRIVATE_KEY`, value: the line's value from your `.env`.
4. Give the same key to Railway, as described below.

`pnpm health` then checks the bot's tBNB, its vault balances (decrypted with `BOT_PRIVATE_KEY` from `.env`) and that the bot is running.

## Always on: Railway

Railway's own docs do not name every button, so a label may differ slightly from the ones here.

**Part 1: get the address.**

1. In Railway: **New Project → Empty Project**. In it, **New → Empty Service**. Name it `fathom-bot`. Don't connect the repository yet.
2. **Settings → Networking → Public Networking → Generate Domain**. If it asks for a port: `8080`.
3. Put that address, followed by `/status`, in `BOT_STATUS_URL` in [web/lib/bot-status.ts](../web/lib/bot-status.ts) (done on 23 Dec 2026), and merge to `main`. From then on GitHub runs check it before they start.

**Part 2: settings, before the first deploy.**

4. **Volume:** press Ctrl+K, choose to add a volume, attach it to `fathom-bot`, mount path `/data`.
5. **Variables:**

   | Name                                  | Value                                                  |
   | ------------------------------------- | ------------------------------------------------------ |
   | `BOT_PRIVATE_KEY`                     | the bot wallet's key, from the owner's `.env`          |
   | `PORT`                                | `8080`                                                 |
   | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `180`: time to finish a transaction when it is stopped |

   Then open the 3-dot menu next to `BOT_PRIVATE_KEY` and choose **Seal**: nobody can read it back. Add no other key.

6. **Settings → Deploy:** health check path `/status`; restart policy **On Failure**, with 100 retries; one replica; **Serverless** off; overlap empty or 0.
7. **Settings → Source → Connect Repo:** `softalpha0/fathom`, branch `main`. Railway finds the `Dockerfile` by itself.
8. **Watch paths**, so that a change to the docs or the site doesn't restart the bot:
   ```
   /Dockerfile
   /package.json
   /pnpm-lock.yaml
   /hardhat.config.ts
   /contracts/**
   /tasks/**
   /scripts/**
   /web/lib/rpc.ts
   /web/lib/bot-status.ts
   /evidence/data/deployments/**
   ```
9. Press **Deploy**. The log should show `bot 0xc704… always on`. A line that starts with `refusing to run:` says which setting is wrong; nothing was sent.

**The first start.** The bot first waits for its own address to answer, then asks GitHub whether a run is in progress. If GitHub answers, it goes online within a few minutes. GitHub limits anonymous requests per address, and Railway's address may be shared, so GitHub can refuse. The log then says `NOT TRADING YET`, with the latest time trading will start: 7 minutes after that check began, by when any earlier GitHub run has exited. The site shows "starting" meanwhile. Don't restart the service: the wait would begin again. The same can happen after any redeploy.
