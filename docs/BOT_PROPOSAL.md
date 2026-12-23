# Proposal: an always-on demo bot

Status: proposed on 23 Dec 2026, not built. Prices and terms below were read from the linked pages that day.

## The problem

The bot runs on a GitHub Actions schedule ([docs/BOTS.md](BOTS.md)). In the first hours after it reached `main` on 23 Dec, no scheduled run had started; the only run was started by hand. While it is off, a visitor's order finds nobody on the other side, and its batch waits for someone to press "Settle batch". That matters beyond the wait: a batch settles only while the BNB price is still inside that batch's ladder, so settling promptly is part of the product working.

GitHub's documentation says scheduled runs can be delayed or dropped under load ([schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)), so tuning the schedule cannot make it reliable. Making each run start the next one would keep it going, but GitHub's terms say not to use Actions as part of a serverless application ([terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features)). We should not build the demo on that.

## Recommendation: one small Fly.io machine

| Option                           | Cost per month                                                                                                                                | Always on                                   | Notes                                                                                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fly.io**, shared CPU, 512 MB   | $3.69 of usage; the Free plan includes $5 a month once a card is added. Use above $5 is billed ([pricing](https://docs.fly.io/about/pricing)) | Yes, restarts by itself                     | Recommended                                                                                                                                                                                          |
| Railway Hobby                    | $5, with $5 of usage included ([plans](https://docs.railway.com/pricing/plans))                                                               | Yes                                         | Simple, but always costs $5                                                                                                                                                                          |
| Render background worker, 512 MB | $7 ([pricing](https://render.com/pricing))                                                                                                    | Yes                                         | No free tier for workers                                                                                                                                                                             |
| Oracle Cloud Always Free         | $0                                                                                                                                            | Not certain: idle machines can be reclaimed | Our bot is mostly idle, which is what Oracle reclaims ([docs](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)). It is also a full server to look after |
| GitHub Actions, started by hand  | $0                                                                                                                                            | No, 55 minutes a run                        | Works today; good enough as a backup                                                                                                                                                                 |

512 MB is enough: the bot's own code peaked at about 310 MB while encrypting three orders in a row (measured on Windows on 23 Dec, nothing sent). It is to be measured again on the machine itself.

## What would change

1. **Bot.** `pnpm bots --forever`: the same loop with no 55-minute end. The trading logic does not change.
2. **Status.** The bot answers one read-only address, `/status`, with the time of its last completed poll and the last batch it settled. It holds no secret and accepts no commands. The site's "Demo bot" card reads that instead of GitHub's API, which also makes it more accurate: it shows a bot that is stuck, not only one that is off.
3. **Packaging.** A `Dockerfile` and `fly.toml` in the repo, with one machine and automatic restart.
4. **GitHub schedule.** Removed on the day the machine takes over. Two bots on one wallet would send transactions with clashing nonces. The manual "Run workflow" button stays as a backup, to be used only when the machine is stopped.
5. **`pnpm health`** checks `/status` instead of the last GitHub run.

## What the owner would do

1. Create a Fly.io account and add a card. Set a spending alert if Fly offers one.
2. Set the bot key as a Fly secret, from their own terminal. It is the same testnet-only key as today's `BOT_PRIVATE_KEY`; it is never put in the repo, the image or a chat.
3. Run the first deploy. Exact commands would come with the change.
4. Keep the bot's wallet above 0.02 tBNB. It spends gas only when it settles, trades or tops up, not while it waits.

## Risks

- **It still depends on others:** Zama's testnet relayer, the public RPCs (with the fallback already in place) and Chainlink's testnet feed. If one is down, the bot waits and logs it.
- **Someone could drain its gas** by placing many orders. Each batch allows it one order per side and one settlement, which bounds the rate; the wallet holds only test money.
- **Not checked yet:** Fly's separate Free plan page, for limits the pricing page doesn't mention.

## If the answer is no

Keep GitHub Actions, start a run by hand before the video, the judging window and any demo, and rely on the site saying honestly when the bot is offline.
