# Demo bots

The demo bot ([scripts/bots/run.ts](../scripts/bots/run.ts)) is an ordinary trader. It has its own testnet wallet, its own vault balance, and no special rights: it calls the same public functions as any visitor (`deposit`, `placeOrder`, `settle`).

What it does, on every poll (10 s):

- **Settles** every closed batch of the last 2 hours that has orders and is not settled yet. Anyone can settle; the bot just does it promptly.
- **Counter-orders.** When someone else has an order in the open batch, it places one order of 0.1 cWBNBMock on the other side, so that order has something to match. Its sell limit is the lowest tick and its buy limit is above the top tick, so it always takes the reference price. Its size is encrypted like everyone else's. It never places more than one order per side per batch (the contract refuses a second one too), and none in a batch's last 45 seconds.
- **Tops up** its own vault from the open-mint test tokens when it holds less than 1 cWBNBMock or 1,000 cUSDCMock.
- **Logs** each action with a timestamp and the transaction link.

```
pnpm bots            # loop for BOT_MINUTES (default 55)
pnpm bots --once     # one pass: settle what is closed, answer what is open, then exit
```

## Schedule and its delays

[.github/workflows/bots.yml](../.github/workflows/bots.yml) starts a run at :07 and :37 past each hour; each run loops for 55 minutes. GitHub says a scheduled run can be delayed when its runners are busy, and can be dropped ([docs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)); the delays we see are measured from the run history once the bot has run for a day. The concurrency group keeps one run going and one queued, so a late start is usually covered by the run before it. When no run is active, a visitor's order waits for its counter-order and its batch waits for someone to press "Settle batch".

Scheduled workflows run only from the repository's default branch (`main`).

The **Demo bot** card on the Trade page shows whether it is running: it asks GitHub's public API if the workflow's bot step is in progress, and reads the bot's tBNB from the chain. If GitHub doesn't answer, it says "status unknown", not "offline". An always-on host is proposed in [BOT_PROPOSAL.md](BOT_PROPOSAL.md).

## Setting up the bot wallet (owner only)

The bot needs its own funded testnet key. The owner creates it locally and adds it to GitHub; it is never committed.

1. Create the wallet locally. This adds `BOT_PRIVATE_KEY` to your `.env` (never committed) and prints only the address:
   ```
   pnpm wallet:bot
   ```
2. Send that address about 0.2 tBNB from the [BNB Chain testnet faucet](https://www.bnbchain.org/en/testnet-faucet) or from your deployer wallet. `pnpm health` turns red below 0.02 tBNB.
3. Add the same key as a GitHub Actions repository secret: **github.com/softalpha0/fathom → Settings → Secrets and variables → Actions → New repository secret**, name `BOT_PRIVATE_KEY`, value: the line's value from your `.env`.
4. Start the first run by hand: **Actions → Demo bots → Run workflow**. After that the schedule takes over.

`pnpm health` then checks the bot's tBNB, its vault balances (decrypted with `BOT_PRIVATE_KEY` from `.env`) and that the last bot run is recent.
