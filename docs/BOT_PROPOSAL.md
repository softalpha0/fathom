# Proposal: an always-on demo bot

Status: **Railway chosen by the owner on 23 Dec 2026** (they already pay for it). It has run there since 23 Dec 2026. Setup steps are in [BOTS.md](BOTS.md#always-on-railway). Prices and terms below were read from the linked pages that day.

## The problem

The bot ran on a GitHub Actions schedule. In the first hours after it reached `main` on 23 Dec, no scheduled run had started; the only run was started by hand. While it is off, a visitor's order finds nobody on the other side, and its batch waits for someone to press "Settle batch". That matters beyond the wait: a batch settles only while the BNB price is still inside that batch's ladder, so settling promptly is part of the product working.

GitHub's documentation says scheduled runs can be delayed or dropped under load ([schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)), so tuning the schedule cannot make it reliable. Making each run start the next one would keep it going, but GitHub's terms say not to use Actions as part of a serverless application ([terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features)). We should not build the demo on that.

## Choice: one Railway service

Fly.io was the first recommendation because it was the cheapest option for someone with neither account. The owner already has a Railway plan, so Railway adds no new subscription.

**Measured cost: about $4.21 a month**, before network traffic and the volume. Over 60 minutes on 23 Dec 2026 the bot held 405 MB of memory on average (406 MB at most) and used 0.0083 of a vCPU ([railway-2026-12-23.json](../evidence/data/bot/railway-2026-12-23.json), from `node scripts/bots/measure.ts`). No orders arrived in that hour, so a busy hour will use more processor time. Railway bills $10 per GB of memory a month, $20 per vCPU a month and $0.15 per GB of volume a month ([pricing](https://docs.railway.com/pricing/plans)). The Hobby plan's $5 a month includes $5 of usage, shared with everything else on the account.

| Option                           | Cost per month                                                                                                                                | Always on                                   | Notes                                                                                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fly.io, shared CPU, 512 MB       | $3.69 of usage; the Free plan includes $5 a month once a card is added. Use above $5 is billed ([pricing](https://docs.fly.io/about/pricing)) | Yes, restarts by itself                     | Not used                                                                                                                                                                                             |
| **Railway Hobby**                | $5, with $5 of usage included ([plans](https://docs.railway.com/pricing/plans))                                                               | Yes                                         | **Chosen**: the owner already pays for it                                                                                                                                                            |
| Render background worker, 512 MB | $7 ([pricing](https://render.com/pricing))                                                                                                    | Yes                                         | No free tier for workers                                                                                                                                                                             |
| Oracle Cloud Always Free         | $0                                                                                                                                            | Not certain: idle machines can be reclaimed | Our bot is mostly idle, which is what Oracle reclaims ([docs](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)). It is also a full server to look after |
| GitHub Actions, started by hand  | $0                                                                                                                                            | No, 55 minutes a run                        | Kept as the backup                                                                                                                                                                                   |

## What was built

1. **Bot.** `pnpm bots --forever`: the same loop with no end. The trading logic did not change.
2. **Status.** `GET /status` is read-only, takes no input and answers only public fields: state, last poll, last batch settled, whether it has gas, memory and processor use. The site and `pnpm health` read it once its address is in [bot-status.ts](../web/lib/bot-status.ts).
3. **One bot per wallet.** See [BOTS.md](BOTS.md#one-bot-per-wallet).
4. **Clean stop.** On SIGTERM the bot finishes its current transaction and starts no other.
5. **Own wallet only.** It refuses the deployer's key, and any key but the bot wallet's.
6. **Packaging.** A `Dockerfile`. CI builds it and checks that it refuses to run without the right key and settings.

**No Railway config file.** Railway has deprecated `railway.json` and new services can't use it ([docs](https://docs.railway.com/reference/config-as-code)). Its replacement has no documented field for the restart policy, sleeping or shutdown time ([reference](https://docs.railway.com/infrastructure-as-code/reference)). Those are set in the dashboard, and the bot refuses to start if the ones that keep it safe are wrong.

## Risks

- **It still depends on others:** Zama's testnet relayer, the public RPCs (with the fallback already in place) and Chainlink's testnet feed. If one is down, the bot waits and logs it.
- **Someone could drain its gas** by placing many orders. Each batch allows it one order per side and one settlement, which bounds the rate; the wallet holds only test money.
- **Each redeploy takes it offline for a few minutes.** That is the price of never running two copies.
- **GitHub Actions stays as a manual backup.** Its schedule was removed when Railway took over.
