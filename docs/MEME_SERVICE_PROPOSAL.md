# Proposal: a service for the Four.meme market

Status: **proposed on 24 Dec 2026. The code is written ([MEME_SERVICE.md](MEME_SERVICE.md)); the service is not created.** It needs the owner's yes.

## Why

The market needs a price observation 30 to 60 minutes old. If nobody calls `update()` for long enough, new orders and settlement stop until someone does and 30 minutes pass. And a visitor who places an order needs someone on the other side. A service would do both. It would be an ordinary caller: `update()`, `placeOrder` and `settle` are open to anyone.

## What it would do

- Call `update()` every 12 minutes. One missed call is harmless: the gap must stay under 30 minutes.
- When someone else has an order in the open batch, place one order on the other side.
- Settle closed batches that have orders.
- Serve a read-only `/status`, like the BNB bot.

It would reuse the BNB bot's lock, clean stop and own-wallet rules. It would be a second Railway service with its own code path, so the BNB bot is not changed.

## Wallet

A new testnet wallet, used for nothing else: not the deployer's, the creator's or the BNB bot's. The owner creates the key locally and puts it in Railway. It must not be the creator's wallet: its fills would become public, and it would be the creator trading with visitors.

It also needs FTMEME to sell. Our second wallet holds some it can send. USDCMock is an open mint.

## Monthly cost

About **$4.21 a month**, before network traffic and the volume. This is the BNB bot's measured use ([BOT_PROPOSAL.md](BOT_PROPOSAL.md)), taken as the estimate because this service would load the same encryption library. It is not a measurement of the new service. The Hobby plan's $5 of included usage would no longer cover both bots: together about $8.42, so about $3.42 above it, if nothing else on the account uses it.

## tBNB until 31 January

At 0.1 gwei, with gas from testnet receipts ([GAS.md](GAS.md#fourmeme-market-measured-gas)):

| Item                                              | Gas each  | tBNB                    |
| ------------------------------------------------- | --------- | ----------------------- |
| `update()`, 120 a day for 38 days (4,560 calls)   | 84,453    | 0.0385                  |
| Each batch it joins: one order and one settlement | 1,983,024 | 0.0002                  |
| **Proposed funding**                              |           | **0.15**, from a faucet |

0.15 tBNB covers the updates and about 560 batches. A higher gas price uses it up faster.

## Risks

- It depends on Zama's testnet relayer, the public RPCs and Chainlink's testnet feed.
- Someone could drain its gas by placing many orders. One order per side per batch bounds the rate, and it is test money.
- If it stops, `update()` stops. Anyone can call it, and the market works again 30 minutes later.
