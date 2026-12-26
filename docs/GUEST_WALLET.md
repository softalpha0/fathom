# Guest wallet: try Fathom without MetaMask

Status, 25 Dec 2026: **the service runs on Railway** ([status](https://fathom-guest-production.up.railway.app/status)), and Railway's visitor address passed our check. One new guest went from the first tap to a decrypted fill with it, from the page on our PC at phone size. Not tested: a real phone.

A visitor presses **Try as a guest, no wallet needed**. Their browser makes a wallet, our guest service sends it 0.001 tBNB for gas, and they trade as usual: test tokens, deposit, order, decrypt. There are no wallet pop-ups.

It changes no contract and gives no special right: a guest wallet is an ordinary wallet, and nobody else can decrypt its orders.

## The wallet

- The key is made in the browser and kept in its local storage. It is never sent anywhere, not to our service either.
- It signs for BSC testnet (chain 97) only.
- Every page shows: "Guest wallet. Testnet only. Never send real money here."
- **Forget this wallet** deletes the key. So does clearing the browser's data. Nobody can recover it.
- Anyone who can use that browser can use the wallet. It is made for a test, not for money.

## The service

Code: [services/guest](../services/guest). It has its own wallet and does one thing: a plain transfer of 0.001 tBNB to a new address. On 25 Dec 2026 a guest's first trade (free tokens, deposit and one order, six transactions) cost 0.0002178 tBNB at 0.1 gwei.

| Limit                | Value                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------- |
| Per wallet address   | Once, ever. Only a new address: no tBNB, no transaction, not a contract                |
| Per internet address | 3 in 24 hours. IPv6 visitors count by their /64 network                                |
| Everyone together    | `GUEST_DAILY_LIMIT` a day, 20 unless set. The day starts at 00:00 UTC                  |
| Scripts              | A puzzle the browser solves, about 65,000 hashes; and 40 requests a minute per visitor |
| Gas price            | Above 1 gwei nothing is sent                                                           |
| Off switch           | `GUEST_ON`. It is off unless it says `on`                                              |

**Nobody is paid twice.** A payment is signed, then written to disk, and only then sent. After that, only that same signed transaction is ever sent for that wallet, and the chain accepts it once. So a retry, a double tap, a restart or a lost reply can't pay again. Payments go one at a time.

**Internet addresses.** The service keeps only a keyed hash (HMAC-SHA256, with a secret that is only in Railway) and deletes it after a day. It logs no address, wallet or hash. Railway sees visitors' addresses, as any host does.

**The address comes from Railway's `X-Real-IP` header.** Railway's [documentation](https://docs.railway.com/networking/public-networking/specs-and-limits) names it as the visitor's address, and its staff [say](https://station.railway.com/questions/need-authoritative-client-ip-proxy-tru-090eac86) that Railway replaces a copy a visitor sends, but don't guarantee it for good. So the setup below tests it first: [check-address.ts](../services/guest/check-address.ts) passed all three tests on 25 Dec 2026, run by the owner from one computer. That shows how Railway behaved that day, not that it always will. Without a usable header nobody is paid.

**If it is off, empty or full,** the page says so and points to the recorded order, MetaMask and the faucet.

**What this doesn't stop:** someone with many internet addresses can use up a day's guests. They can take at most the daily total times 0.001 tBNB, which has no value.

`/status` shows guests today, guests left today and how many the balance can still pay for. It names no visitor and no wallet.

Tests, with no network and no key: `node --test services/guest/guests.test.ts`.

## The first guest, with the service on our PC

On 25 Dec 2026 the service ran on our PC, with its daily total set to 1. A new guest pressed the button twice, refreshed the page while the payment was on its way, and went on with the same wallet:

- Paid [once](https://testnet.bscscan.com/tx/0x7f1d60a517a9a36c57983dccae2393d52bfd79c141f04a6b333ca78d722ffd68). The wallet was ready about 9 seconds after the first press.
- Order 59 filled in batch 972. The guest decrypted it on the page: 0.1 cWBNBMock at $464 = 46.4 cUSDCMock. Only that wallet can read this, so it is recorded by us.
- "Forget this wallet" then deleted the key, and the next guest was refused because the day was full.

Railway's visitor address was not part of this test: a stand-in set it.

## The first guest, with the service on Railway

On 25 Dec 2026, 20:13 to 20:21 UTC, a new guest used the page on our PC at phone size (375 px), with the service on Railway:

- Paid [once](https://testnet.bscscan.com/tx/0xb09989bed75ec87d38b8ca1710c9749dddde8fb5e70d8ccef3cf564b80a7c72a). The wallet was ready about 9 seconds after the press, and `/status` went from 0 guests today to 1.
- The deposit took about 69 seconds.
- **The first order did not fill.** Order 61 arrived 19 seconds before its batch closed, too late for the demo bot to answer. The page said so, and the locked funds went back to the guest's encrypted balance.
- **The second one did.** Order 62 filled in batch 984. The guest decrypted it on the page: 0.1 cWBNBMock at $464 = 46.4 cUSDCMock. Only that wallet can read this, so it is recorded by us.
- Seven transactions cost the guest 0.000314279 tBNB.

## Setup

Done by the owner. Nobody else needs the key or the secret.

1. Create the wallet. This prints its address only; the key goes to `.env`:
   ```
   node services/guest/new-wallet.ts
   ```
2. Send that address tBNB. 0.05 pays for 49 guests at 0.1 gwei, 0.1 for 99. Done on 25 Dec 2026 with 0.1, for [0x1424…2B58](https://testnet.bscscan.com/address/0x1424A6AeA76672e8A494d785fB0D11377c252B58).
3. Make the secret, and keep it for step 6. It is not a wallet key; if it is lost, use a new one:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
4. On Railway: **New → Empty Service**, named `fathom-guest`. Don't connect the repository yet.
5. **Volume:** press Ctrl+K, add a volume, attach it to `fathom-guest`, mount path `/data`.
6. **Variables.** Then open the 3-dot menu next to the first two and choose **Seal**. Add no other key.

   | Name                                  | Value                          |
   | ------------------------------------- | ------------------------------ |
   | `GUEST_WALLET_PRIVATE_KEY`            | the new wallet's key, no other |
   | `GUEST_IP_SECRET`                     | the secret from step 3         |
   | `GUEST_WALLET_ADDRESS`                | the address from step 1        |
   | `GUEST_ON`                            | `off`                          |
   | `GUEST_ADDRESS_CHECK`                 | `on`                           |
   | `GUEST_DAILY_LIMIT`                   | `20`                           |
   | `PORT`                                | `8080`                         |
   | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `180`                          |
   | `RAILWAY_DOCKERFILE_PATH`             | `services/guest/Dockerfile`    |

7. **Settings → Networking → Generate Domain**, port `8080`. Don't put a proxy such as Cloudflare in front of it.
8. **Settings → Deploy:** health check path `/status`; restart **On Failure**; one replica; **Serverless** off; overlap empty or 0.
9. **Settings → Source → Connect Repo:** `softalpha0/fathom`, branch `feat/guest-wallet` until it is merged, then `main`.
10. **Watch paths:**
    ```
    /package.json
    /pnpm-lock.yaml
    /scripts/bots/**
    /services/guest/**
    /services/meme/config.ts
    /web/lib/rpc.ts
    /web/lib/bot-status.ts
    /web/lib/guest-status.ts
    ```
11. **Deploy.** The log should end with `guests are off: 20 left today, balance for 98`. A line that starts with `refusing to run:` says which setting is wrong; nothing was sent.
12. **Test the visitor's address,** from your own computer without a VPN. It must say PASS three times. If not, stop here:
    ```
    node services/guest/check-address.ts https://YOUR-DOMAIN.up.railway.app
    ```
13. Delete `GUEST_ADDRESS_CHECK`, set `GUEST_ON` to `on`, and deploy.
14. Put the domain in `GUEST_URL` in [web/lib/guest.ts](../web/lib/guest.ts). Done on 25 Dec 2026. With no address there, the site offers no guest wallet.

## Running it

Each of these is a Railway variable. Press **Deploy** after a change; no new code is needed.

- **Turn it off or on:** `GUEST_ON` = `off` or `on`.
- **Change the daily total:** `GUEST_DAILY_LIMIT`, 0 to 1000.
- **Start today's count again:** give `GUEST_RESET` any new value, such as `1`, then `2` the next time. It works once per new value. Wallets already paid stay paid, and the limit per internet address stays.
- **Add tBNB:** send it to the guest wallet's address. `/status` counts it within a minute.

## How many guest orders the Four.meme service can answer

Read from the chain on 25 Dec 2026, 18:45 UTC. The [service](MEME_SERVICE.md) had 3,000,000,000 FTMEME in its wallet, and between 880,000,000 and 980,000,000 in the vault. That second number is a range because one buyer's fill is encrypted.

- **Buys of the page's default size, 50,000,000 FTMEME: at least 73** before its stock runs low (nothing left in the wallet and under 200,000,000 in the vault).
- **Largest buys: at least 36.** One answer sells at most 100,000,000 FTMEME.
- **Sells add to the stock.** Buyers in the same batch share one answer.
- **Test dollars don't run low:** the service mints them itself.
- **Its 0.099 tBNB is enough for more than this.** One answer and its settlement cost about 0.0002 tBNB.

When the stock is short, an answer shrinks and the rest of the guest's money comes back.
